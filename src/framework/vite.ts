import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import { buildCloudflareProxyOptions, type CloudflareDevProxyOptions } from './adapters/index.ts';
import {
  mergeConfig,
  isRunnableDevEnvironment,
  searchForWorkspaceRoot,
  type ConfigEnv,
  type EnvironmentModuleNode,
  type Plugin,
  type UserConfig,
  type ViteDevServer,
} from 'vite';
import { loadLithonoConfig, type ExternalElementConfig, type LithonoConfig } from './config.ts';
import {
  findDuplicateComponentTags,
  isHtmlCssFragment,
  isHtmlOnlyElement,
  setExternalElements,
} from './compiler/fragments.ts';
import { beginBuildCache, clearBuildCache, endBuildCache } from './compiler/build-cache.ts';
import { discoverUsedUiSdkEntries, resolveUiSdkTagEntry, uiSdkElements } from './ui-sdk.ts';
import { isElementSourceFile, writeEditorMetadata } from './editor/manifest.ts';
import { ELEMENT_GLOBS, ELEMENT_WATCH_DIRS, tagFromModuleId } from './element-id.ts';
import { compileComponentRender, compileHtmlModule, isTrioHtml } from './compiler/html.ts';
import { analyzeModule } from './compiler/parser.ts';
import {
  analyzeComponentForHmr,
  canPatchComponentUpdate,
  type ComponentHmrSignature,
} from './compiler/hmr-check.ts';
import { resolveCssScopeTarget, scopeCssForTarget } from './compiler/css-scope.ts';
import {
  ICON_VIRTUAL_PREFIX,
  RESOLVED_ICON_PREFIX,
  compileIconModule,
  resolveIconPath,
} from './compiler/icons.ts';
import { injectComponentTrioResult } from './compiler/inject.ts';
import { listPageHtml, listPageTs, validatePagesDir } from './compiler/files.ts';
import { clientAssetStem } from './compiler/tags.ts';
import { writeInspectOutput } from './compiler/inspect.ts';
import { addManifestAliases } from './compiler/manifest-aliases.ts';
import { applyAdapter } from './adapters/index.ts';
import { loadAppHtml, readCssFileEntries, readCssFileWithDeps } from './server/document.ts';

const PAGES_ID = 'virtual:lithono-pages';
const ELEMENTS_ID = 'virtual:lithono-elements';
const BOOTSTRAP_ID = 'virtual:lithono-bootstrap';
const RESOLVED_PAGES = `\0${PAGES_ID}`;
const RESOLVED_ELEMENTS = `\0${ELEMENTS_ID}`;
const RESOLVED_BOOTSTRAP = `\0${BOOTSTRAP_ID}`;
const EXTERNAL_ELEMENT_PREFIX = '/@lithono/elements/';
const HMR_RENDER_PREFIX = '/@lithono/hmr-render/';
const RESOLVED_HMR_RENDER_PREFIX = '\0lithono-hmr-render:';
const CLOUDFLARE_WORKERS_DEV_ID = '\0lithono-cf-workers-stub';

type CompilerSourceMap = {
  version: number;
  sources: string[];
  sourcesContent: string[];
  names: string[];
  mappings: string;
};

const BLOCKED = [
  /(?:^|[\\/])src[\\/]pages[\\/]/,
  /(?:^|[\\/])src[\\/]server[\\/]/,
  /\.server\.[cm]?[jt]sx?$/,
  /(?:^|[\\/])framework[\\/]server[\\/]/,
  /(?:^|[\\/])framework[\\/]auth[\\/](?!client(?:[./]|$))/,
  /(?:^|[\\/])framework[\\/](?:config|vite)\.[cm]?[jt]s$/,
  /(?:^|[\\/])framework[\\/]adapters[\\/]/,
  /(?:^|[\\/])framework[\\/]forms[\\/]server\.[cm]?[jt]s$/,
];

function isBlocked(id: string): boolean {
  const normalized = id.split(/[?#]/)[0]!.replaceAll('\\', '/');
  // Page templates compile to client-safe modules; their TS siblings do not.
  if (normalized.endsWith('.html.js') || normalized.startsWith('\0lithono-html:')) return false;
  if (
    /^lithono\/(?:server|config|vite|forms\/server)(?:\/|$)/.test(normalized) ||
    /^lithono\/auth(?:$|\/(?!client(?:\/|$)))/.test(normalized)
  )
    return true;
  if (!/\.([cm]?[jt]sx?)$/.test(normalized)) return false;
  return BLOCKED.some((pattern) => pattern.test(normalized));
}

function assertClientBoundary(id: string, importer?: string): void {
  if (!isBlocked(id)) return;
  throw new Error(
    `Lithono: server-only module imported in the client bundle:\n  ${id}\n` +
      (importer ? `  imported by ${importer}\n` : '') +
      'Pages, layouts, configuration, and server modules must stay on the server. ' +
      'Use import type for action types and lithono/client for runtime.'
  );
}

function listFiles(root: string, pattern: string): string[] {
  return globSync(pattern, { cwd: root })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.(ts|js|mjs)$/.test(file) && !file.endsWith('.d.ts'))
    .sort();
}

function listHtmlElementFiles(root: string): string[] {
  return globSync('src/components/**/*.html', { cwd: root })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => isHtmlOnlyElement(resolve(root, file)))
    .sort();
}

function listElementFiles(root: string): string[] {
  const files = new Set<string>();
  for (const pattern of ELEMENT_GLOBS) {
    for (const file of listFiles(root, pattern)) files.add(file);
  }
  for (const file of listHtmlElementFiles(root)) files.add(file);
  return [...files].sort();
}

function toImportPath(_root: string, file: string): string {
  return `/${file.replaceAll('\\', '/')}`;
}

function frameworkFile(rel: string): string {
  if (import.meta.url.endsWith('.js')) rel = rel.replace(/\.ts$/, '.js');
  return fileURLToPath(new URL(rel, import.meta.url));
}

function generatedPageLoader(root: string): string {
  validatePagesDir(root);
  const tsFiles = listPageTs(root);
  const htmlFiles = listPageHtml(root);
  const imports: string[] = [];
  tsFiles.forEach((file, index) => {
    imports.push(`import * as t${index} from ${JSON.stringify(toImportPath(root, file))};`);
  });
  htmlFiles.forEach((file, index) => {
    imports.push(`import * as h${index} from ${JSON.stringify(toImportPath(root, file))};`);
  });

  const bags = new Map<string, string[]>();
  const add = (key: string, pieces: string[]) => {
    bags.set(key, [...(bags.get(key) ?? []), ...pieces]);
  };

  tsFiles.forEach((file, index) => {
    add(`/${file}`, [`...t${index}`]);
  });
  htmlFiles.forEach((file, index) => {
    add(`/${file}`, [
      `...h${index}`,
      `element: h${index}.default`,
      `tagName: h${index}.tagName`,
      `lithonoStyles: h${index}.lithonoStyles`,
      `lithonoChildTags: h${index}.lithonoChildTags`,
      `lithonoClientDataKeys: h${index}.lithonoClientDataKeys`,
      `hydrate: h${index}.hydrate`,
    ]);
    const tsRel = file.replace(/\.html$/, '.ts');
    if (tsFiles.includes(tsRel)) {
      add(`/${tsRel}`, [
        `element: h${index}.default`,
        `tagName: h${index}.tagName`,
        `lithonoStyles: h${index}.lithonoStyles`,
        `lithonoChildTags: h${index}.lithonoChildTags`,
        `lithonoClientDataKeys: h${index}.lithonoClientDataKeys`,
        `hydrate: h${index}.hydrate`,
      ]);
    }
  });

  const entries = [...bags.entries()].map(
    ([key, pieces]) => `  ${JSON.stringify(key)}: { ${pieces.join(', ')} }`
  );

  return `${imports.join('\n')}
export async function loadPageModules() {
  return {
${entries.join(',\n')}
  };
}
`;
}

function generatedLazyPageLoader(root: string): string {
  validatePagesDir(root);
  const tsFiles = listPageTs(root);
  const htmlFiles = listPageHtml(root);
  const entries: string[] = [];
  for (const file of [...tsFiles, ...htmlFiles].sort()) {
    entries.push(
      `  ${JSON.stringify(`/${file}`)}: () => import(${JSON.stringify(toImportPath(root, file))})`
    );
  }
  return `export function loadLazyPageModules() {
  return {
${entries.join(',\n')}
  };
}
export async function loadPageModules() {
  const lazy = loadLazyPageModules();
  const tsFiles = ${JSON.stringify(tsFiles)};
  const htmlFiles = ${JSON.stringify(htmlFiles)};
  const loaded = new Map();
  await Promise.all(Object.entries(lazy).map(async ([key, load]) => {
    loaded.set(key, await load());
  }));
  const bags = new Map();
  const add = (key, mod) => {
    bags.set(key, { ...(bags.get(key) ?? {}), ...mod });
  };
  for (const file of tsFiles) {
    const key = '/' + file;
    add(key, loaded.get(key));
  }
  for (const file of htmlFiles) {
    const key = '/' + file;
    const h = loaded.get(key);
    const meta = { ...h, element: h.default, tagName: h.tagName, lithonoStyles: h.lithonoStyles, lithonoChildTags: h.lithonoChildTags, lithonoClientDataKeys: h.lithonoClientDataKeys, hydrate: h.hydrate };
    add(key, meta);
    const tsRel = file.replace(/\\.html$/, '.ts');
    if (tsFiles.includes(tsRel)) {
      add('/' + tsRel, { element: h.default, tagName: h.tagName, lithonoStyles: h.lithonoStyles, lithonoChildTags: h.lithonoChildTags, lithonoClientDataKeys: h.lithonoClientDataKeys, hydrate: h.hydrate });
    }
  }
  return Object.fromEntries(bags);
}
`;
}

function generatedPageGraph(root: string, exportName: 'loadPageModules' | 'pageModules'): string {
  const body = generatedPageLoader(root);
  if (exportName === 'loadPageModules') return body;
  return body
    .replace(
      'export async function loadPageModules() {\n  return {',
      'export const pageModules = {'
    )
    .replace(/\n  \};\n\}\n$/, '\n};\n');
}

function resolveConfiguredElements(
  root: string,
  config: LithonoConfig,
  options?: { pruneUnusedUiSdk?: boolean }
) {
  const useUiSdk = Boolean(
    config.uiSdk ||
    Object.values(config.elements ?? {}).some((entry) => entry.import.startsWith('@ui-sdk/web/'))
  );
  let autoUiSdk: Record<string, ExternalElementConfig> = {};
  if (config.uiSdk) {
    const uiSdkOpts = typeof config.uiSdk === 'object' ? config.uiSdk : undefined;
    if (options?.pruneUnusedUiSdk && uiSdkOpts?.entries === undefined) {
      autoUiSdk = uiSdkElements({ entries: discoverUsedUiSdkEntries(root) }, root);
    } else {
      autoUiSdk = uiSdkElements(uiSdkOpts, root);
    }
  }
  return {
    elements: {
      ...autoUiSdk,
      ...(config.elements ?? {}),
    },
    useUiSdk,
  };
}

function getExternalElementEntry(
  tag: string,
  config: LithonoConfig,
  root: string,
  pruneUnusedUiSdk = false
) {
  const explicit = config.elements?.[tag];
  if (explicit) return explicit;
  const { useUiSdk } = resolveConfiguredElements(root, config, { pruneUnusedUiSdk });
  if (useUiSdk && tag.startsWith('ui-')) {
    const rawEntries =
      typeof config.uiSdk === 'object' && config.uiSdk.entries ? config.uiSdk.entries : undefined;
    const allowedEntries = rawEntries === 'all' ? undefined : rawEntries;
    const entry = resolveUiSdkTagEntry(tag, allowedEntries);
    if (entry) {
      return { import: `@ui-sdk/web/${entry}`, mode: 'client-only' as const };
    }
  }
  return undefined;
}

function hasDynamicSiblingHydrate(htmlFile: string): boolean {
  const tsFile = htmlFile.replace(/\.html$/, '.ts');
  if (!existsSync(tsFile)) return false;
  const analysis = analyzeModule(readFileSync(tsFile, 'utf8'), tsFile);
  return analysis.hasHydrateExport && analysis.hydrate === undefined;
}

function clientElementFiles(root: string): string[] {
  const files = new Set<string>();
  for (const pattern of ELEMENT_GLOBS) {
    for (const file of listFiles(root, pattern)) {
      const abs = resolve(root, file);
      const analysis = analyzeModule(readFileSync(abs, 'utf8'), abs);
      if (!analysis.classHydrateFalse) files.add(file);
    }
  }
  for (const file of listHtmlElementFiles(root)) {
    const abs = resolve(root, file);
    if (compileHtmlModule(abs, readFileSync(abs, 'utf8')).hydrate) {
      files.add(file);
    }
  }
  const pageFiles = listPageHtml(root);
  for (const file of pageFiles) {
    const abs = resolve(root, file);
    const hydrates =
      compileHtmlModule(abs, readFileSync(abs, 'utf8')).hydrate || hasDynamicSiblingHydrate(abs);
    if (hydrates) {
      files.add(file);
    }
  }
  return [...files].sort();
}

function elementEntries(
  root: string,
  config: LithonoConfig,
  options?: { forServer?: boolean; forClientBuild?: boolean; pruneUnusedUiSdk?: boolean }
): string[] {
  const duplicates = findDuplicateComponentTags(root);
  if (duplicates.length > 0) {
    const details = duplicates.map((dup) => `  <${dup.tag}>: ${dup.dirs.join(', ')}`).join('\n');
    throw new Error(
      `Lithono: duplicate component tag names found under src/components/:\n${details}\n` +
        'Custom element tag names must be globally unique across src/components/.'
    );
  }
  const files = options?.forClientBuild
    ? clientElementFiles(root)
    : [...listElementFiles(root), ...listPageHtml(root)];
  const entries = files.map((file) => {
    const spec = toImportPath(root, file);
    return `  ${JSON.stringify(`/${file}`)}: () => import(${JSON.stringify(spec)})`;
  });
  const { elements } = resolveConfiguredElements(root, config, {
    pruneUnusedUiSdk: options?.pruneUnusedUiSdk || options?.forClientBuild,
  });
  for (const [tag, entry] of Object.entries(elements)) {
    if (
      !/^[a-z][a-z0-9._-]*-[a-z0-9._-]+$/.test(tag) ||
      !entry.import ||
      !['ssr', 'client-only'].includes(entry.mode)
    ) {
      throw new Error(`Lithono: invalid external element mapping for ${JSON.stringify(tag)}`);
    }
    // Synthetic IDs remain stable through the existing public module/asset path API.
    const id = `${EXTERNAL_ELEMENT_PREFIX}${tag}`;
    const isClientOnly = entry.mode === 'client-only';
    const loaderExpr =
      options?.forServer && isClientOnly
        ? '() => Promise.resolve({})'
        : `() => import(${JSON.stringify(id)})`;
    entries.push(
      `  ${JSON.stringify(id)}: Object.assign(${loaderExpr}, ${JSON.stringify({ tag, clientOnly: isClientOnly })})`
    );
  }
  return entries;
}

function generatedElementLoader(
  root: string,
  config: LithonoConfig,
  pruneUnusedUiSdk = false
): string {
  const entries = elementEntries(root, config, { forServer: true, pruneUnusedUiSdk });
  return `export function loadElementModules() {
  return {
${entries.join(',\n')}
  };
}
`;
}

function toFsPath(id: string, root: string): string {
  const file = (id.split('?')[0] ?? id).replaceAll('\\', '/');
  if (existsSync(file)) return file;
  const fromRoot = resolve(root, file.replace(/^\//, ''));
  if (existsSync(fromRoot)) return fromRoot;
  return file;
}

function isComponentTs(file: string): boolean {
  const posix = file.replaceAll('\\', '/');
  return posix.includes('/src/components/') && posix.endsWith('.ts') && !posix.endsWith('.d.ts');
}

function clientChunkFileStem(chunk: {
  name?: string;
  facadeModuleId?: string | null;
  moduleIds?: readonly string[];
}): string {
  const fromHtml = chunk.moduleIds?.find(
    (id) => id.includes('lithono-html:') || id.includes('/src/pages/')
  );
  const fromSrc = chunk.moduleIds?.find((id) => id.includes('/src/'));
  return clientAssetStem(chunk.facadeModuleId ?? fromHtml ?? fromSrc, chunk.name ?? 'chunk');
}

// Only Lit's published development tree is readable. Do not select development
// exports for unrelated dependencies (which may alter production behavior).
const READABLE_LIT =
  /^(?:lit|lit-html|lit-element|@lit\/reactive-element|@lit\/context|@lit-labs\/ssr-client)(?:\/|$)/;

const readableRolldownOutput = {
  minify: false as const,
  minifyInternalExports: false,
  keepNames: false,
};

function isAppSourceFile(file: string, root: string): boolean {
  const posix = file.replaceAll('\\', '/');
  const rootPosix = root.replaceAll('\\', '/').replace(/\/+$/, '');
  const rel = posix.startsWith(`${rootPosix}/`) ? posix.slice(rootPosix.length) : posix;
  return rel.startsWith('/src/') || rel === '/lithono.config.ts' || rel === '/lithono.config.js';
}

function isWatchedAppSource(file: string, root: string): boolean {
  const posix = file.replaceAll('\\', '/');
  const rootPosix = root.replaceAll('\\', '/');
  const rel = posix.startsWith(rootPosix) ? posix.slice(rootPosix.length) : posix;
  return (
    /\/src\/(pages|components|assets\/icons)\//.test(rel) ||
    /\/src\/framework\/(forms\/elements|animate\/elements)\//.test(rel)
  );
}

function lithonoHtmlIds(file: string): string[] {
  const abs = file.replaceAll('\\', '/');
  return [`${abs}.js`, `\0lithono-html:${abs}.js`, `\0lithono-html:${abs}`];
}

function compiledHtmlId(file: string): string {
  return `${file.replaceAll('\\', '/')}.js`;
}

function htmlSourceFromCompiledId(id: string): string | null {
  const posix = id.replaceAll('\\', '/');
  if (posix.startsWith('\0lithono-html:')) {
    return posix.slice('\0lithono-html:'.length).replace(/\.js$/, '');
  }
  if (posix.endsWith('.html.js')) return posix.slice(0, -3);
  return null;
}

function invalidateImporterChain(
  graph: { invalidateModule: (mod: EnvironmentModuleNode) => void },
  mod: EnvironmentModuleNode,
  seen: Set<EnvironmentModuleNode>
): void {
  if (seen.has(mod)) return;
  seen.add(mod);
  graph.invalidateModule(mod);
  for (const importer of mod.importers) invalidateImporterChain(graph, importer, seen);
}

function invalidateRunnerForFile(
  runner: {
    invalidateModule: (node: { id: string }) => void;
    evaluatedModules: {
      getModuleById: (id: string) => { id: string; importers: Set<string> } | undefined;
      getModulesByFile: (file: string) => Set<{ id: string; importers: Set<string> }> | undefined;
      idToModuleMap: Map<string, { id: string; importers: Set<string> }>;
    };
  },
  file: string
): void {
  const seen = new Set<string>();
  const walk = (node: { id: string; importers: Set<string> } | undefined) => {
    if (!node || seen.has(node.id)) return;
    seen.add(node.id);
    runner.invalidateModule(node);
    for (const importerId of node.importers) {
      walk(runner.evaluatedModules.getModuleById(importerId));
    }
  };

  for (const id of lithonoHtmlIds(file)) walk(runner.evaluatedModules.getModuleById(id));
  for (const node of runner.evaluatedModules.getModulesByFile(file) ?? []) walk(node);
  if (file.endsWith('.html') || file.endsWith('.css')) {
    for (const [id, node] of runner.evaluatedModules.idToModuleMap) {
      if (id.startsWith('\0lithono-html:')) walk(node);
    }
  }
}

function toRelPosix(file: string, root: string): string {
  return relative(root, file).replaceAll('\\', '/');
}

function collectAffectedCssUpdates(
  changedFile: string,
  root: string
): Array<{ href: string; css: string }> {
  const absChanged = resolve(changedFile).replaceAll('\\', '/');
  const updates: Array<{ href: string; css: string }> = [];
  const cssFiles = globSync('src/**/*.css', { cwd: root }).map((f) => f.replaceAll('\\', '/'));
  for (const rel of cssFiles) {
    const entry = readCssFileWithDeps(`/${rel}`, root);
    if (!entry) continue;
    if (entry.deps.includes(absChanged)) {
      updates.push({ href: entry.href, css: entry.css });
    }
  }
  return updates;
}

function invalidateSsrEnvironmentForFile(
  server: ViteDevServer | undefined,
  file: string,
  root: string
): void {
  const ssrEnv = server?.environments?.ssr;
  if (!ssrEnv) return;
  const graph = ssrEnv.moduleGraph;
  const seen = new Set<EnvironmentModuleNode>();
  const take = (mod: EnvironmentModuleNode | undefined) => {
    if (!mod) return;
    invalidateImporterChain(graph, mod, seen);
  };
  if (isWatchedAppSource(file, root)) {
    for (const id of lithonoHtmlIds(file)) take(graph.getModuleById(id));
    for (const mod of graph.getModulesByFile(file) ?? []) take(mod);
    if (file.endsWith('.html') || file.endsWith('.css')) {
      for (const [id, mod] of graph.idToModuleMap) {
        if (id.startsWith('\0lithono-html:')) take(mod);
      }
    }
  } else {
    for (const mod of graph.getModulesByFile(file) ?? []) take(mod);
  }
  if (isRunnableDevEnvironment(ssrEnv)) {
    invalidateRunnerForFile(
      ssrEnv.runner as unknown as Parameters<typeof invalidateRunnerForFile>[0],
      file
    );
  }
}

/**
 * Client-environment safety net plus virtual module graphs for pages
 * and Custom Elements (avoids import.meta.glob in the Vite 8 SSR runner).
 */
export function lithono(options?: LithonoConfig): Plugin {
  let root = process.cwd();
  let elementConfig: LithonoConfig = options ?? {};
  let isBuildCommand = false;
  let devServerRef: ViteDevServer | undefined;
  const componentHmrSignatures = new Map<string, ComponentHmrSignature>();

  return {
    name: 'lithono',
    enforce: 'pre',
    config(config) {
      const configuredAliases = config.resolve?.alias;
      const hasSourceAlias = Array.isArray(configuredAliases)
        ? configuredAliases.some(({ find }) =>
            typeof find === 'string' ? find === '@' : new RegExp(find).test('@/source')
          )
        : Object.hasOwn(configuredAliases ?? {}, '@');
      const sourceAliases = hasSourceAlias
        ? []
        : [{ find: '@', replacement: resolve(config.root ?? process.cwd(), 'src') }];
      // Source fixtures use local sources; distributions resolve real exports.
      if (import.meta.url.endsWith('.js')) return { resolve: { alias: sourceAliases } };
      return {
        resolve: {
          alias: [
            ...sourceAliases,
            { find: 'lithono/config', replacement: frameworkFile('./config.ts') },
            { find: 'lithono/url', replacement: frameworkFile('./url.ts') },
            { find: 'lithono/webmcp', replacement: frameworkFile('./webmcp/index.ts') },
            {
              find: 'lithono/client/bootstrap',
              replacement: frameworkFile('./client/bootstrap.ts'),
            },
            { find: 'lithono/client', replacement: frameworkFile('./client/index.ts') },
            { find: 'lithono/server', replacement: frameworkFile('./server/index.ts') },
            { find: 'lithono/vite', replacement: frameworkFile('./vite.ts') },
            { find: 'lithono/auth/client', replacement: frameworkFile('./auth/client.ts') },
            { find: 'lithono/auth', replacement: frameworkFile('./auth/server.ts') },
            { find: 'lithono/animate', replacement: frameworkFile('./animate/index.ts') },
            { find: 'lithono/ui', replacement: frameworkFile('./ui/index.ts') },
            { find: /^lithono$/, replacement: frameworkFile('./index.ts') },
          ],
        },
      };
    },
    async configResolved(config) {
      root = config.root;
      isBuildCommand = config.command === 'build';
      const loaded =
        options ?? (await loadLithonoConfig(root, { command: config.command, mode: config.mode }));
      const { elements } = resolveConfiguredElements(root, loaded, {
        pruneUnusedUiSdk: isBuildCommand,
      });
      elementConfig = { ...loaded, elements };
      setExternalElements(root, elements);
      try {
        writeEditorMetadata(root);
      } catch (error) {
        console.warn('Lithono: failed to write editor metadata', error);
      }
    },
    outputOptions(options) {
      options.minifyInternalExports = false;
      if (options.minify === 'dce-only') options.minify = false;
      options.keepNames = false;
      return options;
    },
    writeBundle(output, bundle) {
      if (this.environment?.name !== 'client' || !output.dir) return;
      const path = resolve(output.dir, '.vite/manifest.json');
      if (!existsSync(path)) return;
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      const sources = new Map(
        [...listElementFiles(root), ...listPageHtml(root)].map((file) => [
          resolve(root, file).replaceAll('\\', '/'),
          file.replaceAll('\\', '/'),
        ])
      );
      addManifestAliases(
        manifest,
        Object.values(bundle).filter((item) => item.type === 'chunk'),
        sources
      );
      writeFileSync(path, JSON.stringify(manifest, null, 2));
    },
    buildStart() {
      if (this.environment?.config.command === 'build') {
        beginBuildCache(root);
      }
      if (this.environment?.name !== 'client' || this.environment.config.command !== 'build')
        return;
      const legacyManifest = resolve(root, 'dist/prerender-manifest.json');
      if (!existsSync(legacyManifest)) return;
      // Remove only the exact obsolete scaffold this plugin previously wrote.
      // Unknown contents may be application/user work and must be preserved.
      try {
        const legacy = JSON.parse(readFileSync(legacyManifest, 'utf8'));
        if (
          Array.isArray(legacy.routes) &&
          legacy.routes.length === 0 &&
          legacy.note === 'Filled after SSR build when a route has no loader/params/actions'
        ) {
          rmSync(legacyManifest);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    },
    async resolveId(id, importer, options) {
      const isCloudflareAdapter = elementConfig.adapter?.name === 'cloudflare';

      if (this.environment?.name === 'ssr' && isCloudflareAdapter) {
        if (this.environment.config.command === 'build' && id.startsWith('cloudflare:')) {
          return { id, external: true };
        }

        if (this.environment.config.command === 'serve' && id === 'cloudflare:workers') {
          return CLOUDFLARE_WORKERS_DEV_ID;
        }
      }

      if (this.environment?.name === 'client') assertClientBoundary(id, importer);
      if (this.environment?.name === 'client' && READABLE_LIT.test(id)) {
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
        if (resolved && !resolved.id.includes('/development/')) {
          // Resolve package subpaths via the package root, preserving nested paths.
          const match = resolved.id.match(
            /^(.*\/node_modules\/(?:lit|lit-html|lit-element|@lit\/reactive-element|@lit\/context|@lit-labs\/ssr-client)\/)(.*)$/
          );
          const readable = match && `${match[1]}development/${match[2]}`;
          if (readable && existsSync(readable)) return readable;
        }
        return resolved;
      }
      if (id === PAGES_ID) return RESOLVED_PAGES;
      if (id === ELEMENTS_ID) return RESOLVED_ELEMENTS;
      if (id.startsWith(ICON_VIRTUAL_PREFIX)) {
        return `${RESOLVED_ICON_PREFIX}${id.slice(ICON_VIRTUAL_PREFIX.length)}`;
      }
      if (
        id.startsWith(EXTERNAL_ELEMENT_PREFIX) &&
        getExternalElementEntry(
          id.slice(EXTERNAL_ELEMENT_PREFIX.length),
          elementConfig,
          root,
          isBuildCommand
        )
      ) {
        return `\0${id}`;
      }
      if (this.environment?.config.command === 'serve') {
        const qIdx = id.indexOf('?');
        const cleanId = qIdx === -1 ? id : id.slice(0, qIdx);
        const query = qIdx === -1 ? '' : id.slice(qIdx);
        if (cleanId.startsWith(HMR_RENDER_PREFIX)) {
          return `${RESOLVED_HMR_RENDER_PREFIX}${cleanId.slice(HMR_RENDER_PREFIX.length)}${query}`;
        }
      }
      if (id === BOOTSTRAP_ID || id === '/@lithono/bootstrap' || id === '/@lithono/bootstrap.js') {
        return RESOLVED_BOOTSTRAP;
      }
      const file = toFsPath(id, root);
      if (
        this.environment?.config.command === 'build' &&
        importer &&
        /\.[cm]?[jt]s(?:\?|$)/.test(importer) &&
        id.endsWith('.css')
      ) {
        const css = await this.resolve(id, importer, { ...options, skipSelf: true });
        const owner = toFsPath(importer, root);
        const managedOwner =
          isComponentTs(owner) ||
          owner.replaceAll('\\', '/').includes('/framework/animate/elements/');
        if (
          managedOwner &&
          css?.id === owner.replace(/\.ts$/, '.css') &&
          css.id.startsWith(resolve(root, 'src') + '/')
        ) {
          // Route CSS is emitted as a separate input and attached by the document.
          // Avoid Vite's dynamic-import helper downloading it again after inlining.
          return `\0lithono-route-css:${css.id}.js`;
        }
      }
      if (!/[?&](raw|url)(?:&|$)/.test(id) && isTrioHtml(file) && existsSync(file)) {
        return compiledHtmlId(file);
      }
      if (this.environment?.name === 'client') {
        const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
        if (resolved) assertClientBoundary(resolved.id, importer);
        return resolved;
      }
    },
    transform(code, id) {
      // Vite source/asset requests are data, not executable component modules.
      // Preserve their native loaders rather than compiling exported strings.
      if (/[?&](raw|url)(?:&|$)/.test(id)) return null;
      const file = toFsPath(id, root);

      if (
        this.environment?.name === 'client' &&
        this.environment.config.command === 'build' &&
        /\/node_modules\/(?:lit|lit-html|lit-element|@lit\/reactive-element)\/development\/.*\.js$/.test(
          file.replaceAll('\\', '/')
        ) &&
        code.includes('dev-mode')
      ) {
        const cleaned = code.replace(
          /queueMicrotask\(\(\)\s*=>\s*\{\s*issueWarning\(\s*['"]dev-mode['"][\s\S]*?\}\);/g,
          ''
        );
        if (cleaned !== code) return { code: cleaned, map: null };
      }

      if (file.endsWith('.css') && !/[?&]inline(?:&|$)/.test(id)) {
        const target = resolveCssScopeTarget(file, {
          exists: existsSync,
          read: (path) => readFileSync(path, 'utf8'),
        });
        if (target) {
          const scoped = scopeCssForTarget(code, target);
          if (scoped.changed) return { code: scoped.code, map: null };
        }
        return null;
      }

      if (isComponentTs(file)) {
        if (this.environment?.config.command === 'serve' && !componentHmrSignatures.has(file)) {
          try {
            componentHmrSignatures.set(file, analyzeComponentForHmr(code, file));
          } catch {
            // Syntax errors are surfaced by Vite/TS transforms below.
          }
        }
        const htmlFile = file.replace(/\.ts$/, '.html');
        const cssFile = file.replace(/\.ts$/, '.css');
        if (existsSync(htmlFile)) this.addWatchFile(htmlFile);
        if (existsSync(cssFile)) this.addWatchFile(cssFile);
        const injected = injectComponentTrioResult(file, code);
        if (injected) return { code: injected.code, map: injected.map as CompilerSourceMap };
      }

      if (!/\/framework\/server\/discover\.(ts|js)$/.test(file.replaceAll('\\', '/'))) {
        return null;
      }
      if (this.environment?.name === 'client') {
        throw new Error('Lithono: discover.ts is server-only.');
      }
      return {
        code: `${generatedLazyPageLoader(root)}\n${generatedElementLoader(root, elementConfig, isBuildCommand)}\n`,
        map: { version: 3, sources: [], names: [], mappings: '' },
      };
    },
    load(id) {
      const environment = this.environment?.name;
      if (id === CLOUDFLARE_WORKERS_DEV_ID) {
        return [
          'export class WorkerEntrypoint {',
          '  constructor(ctx, env) {',
          '    this.ctx = ctx;',
          '    this.env = env;',
          '  }',
          '}',
          'export class DurableObject {',
          '  constructor(ctx, env) {',
          '    this.ctx = ctx;',
          '    this.env = env;',
          '  }',
          '}',
          'export class WorkflowEntrypoint {',
          '  constructor(ctx, env) {',
          '    this.ctx = ctx;',
          '    this.env = env;',
          '  }',
          '}',
          'export const env = {};',
          'export function waitUntil() {}',
        ].join('\n');
      }
      if (id.startsWith('\0lithono-route-css:')) return 'export {};';
      if (/\/framework\/server\/production\.(ts|js)$/.test(id.replaceAll('\\', '/'))) {
        if (environment === 'client') throw new Error('Lithono: production assets are server-only');
        if (this.environment?.config.command !== 'build') return null;
        const manifestFile = resolve(root, 'dist/client/.vite/manifest.json');
        const manifestRaw = readFileSync(manifestFile, 'utf8');
        const manifest = JSON.parse(manifestRaw);
        const buildId = createHash('sha256').update(manifestRaw).digest('hex').slice(0, 12);
        const styles: Record<string, string> = {};
        const styleAliases: Record<string, string> = {};
        for (const [key, chunk] of Object.entries(manifest) as [
          string,
          { file: string; css?: string[] },
        ][]) {
          for (const file of [chunk.file, ...(chunk.css ?? [])].filter((file) =>
            file.endsWith('.css')
          )) {
            const href = `/${file}`;
            if (!(href in styles)) {
              styles[href] = readFileSync(resolve(root, 'dist/client', file), 'utf8');
            }
            if (key.endsWith('.css')) styleAliases[`/${key}`] = href;
          }
        }
        return [
          `export const productionDocument = ${JSON.stringify({ envelope: loadAppHtml(root), inline: elementConfig.inline ?? 'hybrid', buildId, ...(elementConfig.viewTransitions !== undefined ? { viewTransitions: elementConfig.viewTransitions } : {}), ...(elementConfig.historyCache !== undefined ? { historyCache: elementConfig.historyCache } : {}), ...(elementConfig.prefetch !== undefined ? { prefetch: elementConfig.prefetch } : {}), ...(elementConfig.speculationRules !== undefined ? { speculationRules: elementConfig.speculationRules } : {}), ...(elementConfig.logging !== undefined ? { logging: elementConfig.logging } : {}), manifest, styles, styleAliases })};`,
          `export function resolveProductionStyle(key) {`,
          `  const canonical = productionDocument.styleAliases?.[key] ?? key;`,
          `  const entry = productionDocument.styles[canonical] ?? productionDocument.styles[key];`,
          `  if (entry === undefined) return undefined;`,
          `  return typeof entry === 'string' ? { href: canonical, text: entry } : entry;`,
          `}`,
        ].join('\n');
      }
      if (environment === 'client') assertClientBoundary(id);
      if (/[?&](raw|url)(?:&|$)/.test(id)) return null;
      if (id.startsWith(RESOLVED_ICON_PREFIX)) {
        const iconName = id.slice(RESOLVED_ICON_PREFIX.length);
        const iconPath = resolveIconPath(root, iconName);
        this.addWatchFile(iconPath);
        return compileIconModule(readFileSync(iconPath, 'utf8'), iconName);
      }
      if (id.startsWith(RESOLVED_HMR_RENDER_PREFIX)) {
        if (this.environment?.config.command !== 'serve') return null;
        const clean = id.split('?')[0]!.slice(RESOLVED_HMR_RENDER_PREFIX.length);
        const componentsRoot = resolve(root, 'src/components');
        const absHtmlFile = resolve(root, clean);
        if (
          !absHtmlFile.startsWith(`${componentsRoot}/`) &&
          !absHtmlFile.startsWith(`${componentsRoot}\\`)
        ) {
          throw new Error(`Lithono: blocked HMR render path outside src/components: ${clean}`);
        }
        if (!existsSync(absHtmlFile)) return null;
        const compiled = compileComponentRender(absHtmlFile, readFileSync(absHtmlFile, 'utf8'));
        const styleUpdates =
          compiled.fragmentStyles.length > 0
            ? readCssFileEntries(compiled.fragmentStyles, root)
            : [];
        return {
          code: [
            ...compiled.imports,
            `export const render = ${compiled.renderMethod};`,
            `export const childTags = ${JSON.stringify(compiled.childTags)};`,
            `export const styleUpdates = ${JSON.stringify(styleUpdates)};`,
          ].join('\n'),
          map: null,
        };
      }
      if (id.startsWith(`\0${EXTERNAL_ELEMENT_PREFIX}`)) {
        const tag = id.slice(EXTERNAL_ELEMENT_PREFIX.length + 1);
        const entry = getExternalElementEntry(tag, elementConfig, root, isBuildCommand);
        if (!entry) return null;
        const spec =
          entry.import.startsWith('.') || entry.import.startsWith('src/')
            ? `/${entry.import.replace(/^\.\//, '')}`
            : entry.import;
        return `import ${JSON.stringify(spec)};\n`;
      }
      if (htmlSourceFromCompiledId(id)) {
        const source = htmlSourceFromCompiledId(id);
        if (!source || !existsSync(source) || !isTrioHtml(source)) return null;
        const compiled = compileHtmlModule(source, readFileSync(source, 'utf8'));
        this.addWatchFile(source);
        // Vite treats plugin watch files as import-analysis dependencies. Server
        // siblings affect compilation but must not become client module imports.
        // configureServer watches their directories and hotUpdate reloads routes.
        for (const watch of compiled.watchFiles) {
          if (environment !== 'client' || !isBlocked(watch)) this.addWatchFile(watch);
        }
        return { code: compiled.code, map: compiled.map as CompilerSourceMap };
      }
      const file = toFsPath(id, root);

      if (isTrioHtml(file) && existsSync(file)) {
        const compiled = compileHtmlModule(file, readFileSync(file, 'utf8'));
        this.addWatchFile(file);
        for (const watch of compiled.watchFiles) {
          if (environment !== 'client' || !isBlocked(watch)) this.addWatchFile(watch);
        }
        return { code: compiled.code, map: compiled.map as CompilerSourceMap };
      }

      if (id === RESOLVED_PAGES) {
        if (environment === 'client') {
          throw new Error(
            'Lithono: virtual:lithono-pages is server-only and cannot be imported in the client bundle.'
          );
        }
        return generatedPageGraph(root, 'pageModules');
      }

      if (id === RESOLVED_BOOTSTRAP) {
        const bootstrapSpecifier = import.meta.url.endsWith('.js')
          ? 'lithono/client/bootstrap'
          : frameworkFile('./client/bootstrap.ts');
        const hmrSpecifier = import.meta.url.endsWith('.js')
          ? 'lithono/client/hmr'
          : frameworkFile('./client/hmr.ts');
        const devHmr =
          this.environment?.config.command === 'serve' &&
          this.environment.config.server?.hmr !== false;
        const hmrImport = devHmr
          ? `import "/@vite/client";\nimport ${JSON.stringify(hmrSpecifier)};\n`
          : '';
        return `${hmrImport}import ${JSON.stringify(bootstrapSpecifier)};\n`;
      }

      if (id === RESOLVED_ELEMENTS) {
        const entries = elementEntries(root, elementConfig, {
          forClientBuild: environment === 'client' && this.environment?.config.command === 'build',
          pruneUnusedUiSdk: isBuildCommand,
        });
        return `export const elementModules = {\n${entries.join(',\n')}\n};\n`;
      }
    },
    configureServer(server: ViteDevServer) {
      devServerRef = server;
      const watchDirs = ELEMENT_WATCH_DIRS.map((dir) => resolve(root, dir));
      server.watcher.add(watchDirs);
      server.watcher.on('all', (event, file) => {
        const posix = file.replaceAll('\\', '/');
        const watched = ELEMENT_WATCH_DIRS.some(
          (dir) => posix.includes(`/${dir}/`) || posix.endsWith(`/${dir}`)
        );
        if (!watched) return;
        if (event === 'change') {
          if (isElementSourceFile(posix) || posix.endsWith('.html')) writeEditorMetadata(root);
          return;
        }
        const htmlMod = server.moduleGraph.getModuleById(`\0lithono-html:${file}.js`);
        if (htmlMod) void server.reloadModule(htmlMod);
        const pagesMod = server.moduleGraph.getModuleById(RESOLVED_PAGES);
        const elementsMod = server.moduleGraph.getModuleById(RESOLVED_ELEMENTS);
        if (pagesMod) void server.reloadModule(pagesMod);
        if (elementsMod) void server.reloadModule(elementsMod);
        if (isElementSourceFile(posix) || posix.endsWith('.html')) writeEditorMetadata(root);
      });
    },
    hotUpdate({ file, modules }) {
      if (!isAppSourceFile(file, root)) return;
      const graph = this.environment.moduleGraph;
      const seen = new Set<EnvironmentModuleNode>();
      const extra: EnvironmentModuleNode[] = [];

      const take = (mod: EnvironmentModuleNode | undefined) => {
        if (!mod) return;
        extra.push(mod);
        invalidateImporterChain(graph, mod, seen);
      };

      if (isWatchedAppSource(file, root)) {
        for (const id of lithonoHtmlIds(file)) take(graph.getModuleById(id));
        for (const mod of graph.getModulesByFile(file) ?? []) take(mod);

        if (file.endsWith('.html') || file.endsWith('.css')) {
          for (const [id, mod] of graph.idToModuleMap) {
            if (id.startsWith('\0lithono-html:')) take(mod);
          }
        }

        const posixFile = file.replaceAll('\\', '/');
        const iconsRoot = `${resolve(root, 'src/assets/icons').replaceAll('\\', '/')}/`;
        if (posixFile.startsWith(iconsRoot) && posixFile.endsWith('.svg')) {
          const iconName = posixFile.slice(iconsRoot.length, -'.svg'.length);
          const iconId = `${RESOLVED_ICON_PREFIX}${iconName}`;
          take(graph.getModuleById(iconId));
          if (isRunnableDevEnvironment(this.environment)) {
            const runner = this.environment.runner as unknown as {
              invalidateModule: (node: { id: string }) => void;
              evaluatedModules: { getModuleById: (id: string) => { id: string } | undefined };
            };
            const node = runner.evaluatedModules.getModuleById(iconId);
            if (node) runner.invalidateModule(node);
          }
        }
      } else {
        for (const mod of graph.getModulesByFile(file) ?? []) take(mod);
      }

      if (isRunnableDevEnvironment(this.environment)) {
        invalidateRunnerForFile(
          this.environment.runner as unknown as Parameters<typeof invalidateRunnerForFile>[0],
          file
        );
      }

      if (this.environment.name === 'client') {
        const rel = toRelPosix(file, root);
        const hmrEnabled = this.environment.config.server?.hmr !== false;
        if (!hmrEnabled) {
          this.environment.hot.send({ type: 'full-reload' });
          return [];
        }

        const isFullReloadFile =
          rel === 'lithono.config.ts' ||
          rel === 'lithono.config.js' ||
          rel === 'src/app.html' ||
          /^src\/pages\/(?:.*\/)?(?:layout\.(?:html|ts)|middleware\.ts)$/.test(rel) ||
          rel.startsWith('src/lib/') ||
          rel.startsWith('src/assets/icons/');

        if (isFullReloadFile) {
          invalidateSsrEnvironmentForFile(devServerRef, file, root);
          this.environment.hot.send({ type: 'full-reload' });
          return [];
        }

        // Tier 1: CSS hot-swap
        if (rel.startsWith('src/') && rel.endsWith('.css')) {
          invalidateSsrEnvironmentForFile(devServerRef, file, root);
          const updates = collectAffectedCssUpdates(file, root);
          if (updates.length > 0) {
            this.environment.hot.send({
              type: 'custom',
              event: 'lithono:css-update',
              data: { updates },
            });
            return [];
          }
          this.environment.hot.send({ type: 'full-reload' });
          return [];
        }

        // Tier 2: Component .html template hot-patch (or soft reload for HTML-only elements)
        if (rel.startsWith('src/components/') && rel.endsWith('.html')) {
          invalidateSsrEnvironmentForFile(devServerRef, file, root);
          const siblingTs = file.replace(/\.html$/, '.ts');
          if (existsSync(siblingTs) && !isHtmlCssFragment(file)) {
            const tag = tagFromModuleId(file);
            this.environment.hot.send({
              type: 'custom',
              event: 'lithono:template-update',
              data: { tag, moduleUrl: `${HMR_RENDER_PREFIX}${rel}` },
            });
            return [];
          }
          this.environment.hot.send({
            type: 'custom',
            event: 'lithono:soft-reload',
            data: { reason: `updated ${rel}` },
          });
          return [];
        }

        // Tier 3: Component .ts AST-checked prototype patch or safe fallback
        if (isComponentTs(file) && !rel.includes('/__tests__/') && !rel.endsWith('.test.ts')) {
          invalidateSsrEnvironmentForFile(devServerRef, file, root);
          const tag = tagFromModuleId(file);
          try {
            const nextCode = readFileSync(file, 'utf8');
            const nextSig = analyzeComponentForHmr(nextCode, file);
            const prevSig = componentHmrSignatures.get(file);
            componentHmrSignatures.set(file, nextSig);
            const check = canPatchComponentUpdate(prevSig, nextSig);
            if (check.ok) {
              this.environment.hot.send({
                type: 'custom',
                event: 'lithono:element-update',
                data: { tag, moduleUrl: `/${rel}` },
              });
              return [];
            }
            this.environment.hot.send({
              type: 'custom',
              event: 'lithono:soft-reload',
              data: { tag, reason: `${tag}: ${check.reason}` },
            });
            return [];
          } catch {
            this.environment.hot.send({
              type: 'custom',
              event: 'lithono:soft-reload',
              data: { tag, reason: `updated ${rel}` },
            });
            return [];
          }
        }

        // Tier 4: Pages & server modules -> soft route refresh
        if (
          (rel.startsWith('src/pages/') && (rel.endsWith('.html') || rel.endsWith('.ts'))) ||
          rel.startsWith('src/server/')
        ) {
          invalidateSsrEnvironmentForFile(devServerRef, file, root);
          this.environment.hot.send({
            type: 'custom',
            event: 'lithono:soft-reload',
            data: { reason: `updated ${rel}` },
          });
          return [];
        }

        this.environment.hot.send({ type: 'full-reload' });
        return [];
      }

      return extra.length ? [...modules, ...extra] : modules;
    },
    buildEnd(error) {
      if (error && this.environment?.config.command === 'build') {
        clearBuildCache(root);
      }
    },
    closeBundle() {
      try {
        if (this.environment?.name === 'client') {
          writeInspectOutput(root);
        }
      } finally {
        if (this.environment?.config.command === 'build') {
          endBuildCache(root);
        }
      }
    },
  };
}

interface PlatformProxyLike {
  env: Record<string, unknown>;
  ctx: {
    waitUntil: (promise: Promise<unknown>) => void;
    passThroughOnException: () => void;
  };
  caches?: unknown;
  cf?: unknown;
  dispose: () => Promise<void>;
}

function createCloudflareDevAdapter(root: string, devProxy: boolean | CloudflareDevProxyOptions) {
  let proxyPromise: Promise<PlatformProxyLike | null> | undefined;
  let resolvedProxy: PlatformProxyLike | undefined;

  async function loadProxy(): Promise<PlatformProxyLike | null> {
    if (proxyPromise) return proxyPromise;
    proxyPromise = (async () => {
      try {
        const req = createRequire(resolve(root, 'package.json'));
        const wranglerEntry = req.resolve('wrangler');
        const wrangler = (await import(pathToFileURL(wranglerEntry).href)) as {
          getPlatformProxy?: (opts?: Record<string, unknown>) => Promise<PlatformProxyLike>;
        };
        if (typeof wrangler.getPlatformProxy !== 'function') return null;
        const proxyOpts = buildCloudflareProxyOptions(root, devProxy);
        const proxy = await wrangler.getPlatformProxy(proxyOpts);
        resolvedProxy = proxy;
        if (proxy.caches && !('caches' in globalThis)) {
          Object.assign(globalThis, { caches: proxy.caches });
        }
        return proxy;
      } catch (error) {
        if (typeof devProxy === 'object') {
          console.warn(
            'Lithono: failed to initialize Wrangler getPlatformProxy() for Cloudflare dev bindings:',
            error
          );
        }
        return null;
      }
    })();
    return proxyPromise;
  }

  return async () => {
    const proxy = await loadProxy();
    if (!proxy) return {};
    return {
      env: proxy.env,
      executionContext: proxy.ctx,
      onServerClose: async () => {
        if (resolvedProxy) {
          const target = resolvedProxy;
          resolvedProxy = undefined;
          proxyPromise = undefined;
          try {
            await target.dispose();
          } catch {
            // ignore disposal errors on shutdown
          }
        }
      },
    };
  };
}

const DEV_SERVER_EXCLUDE: RegExp[] = [
  /.*\.css$/,
  /.*\.ts$/,
  /.*\.tsx$/,
  /^\/@.+$/,
  /\?t=\d+$/,
  /^\/favicon\.ico$/,
  /^\/static\/.+/,
  /^\/node_modules\/.*/,
  /^\/\.vite\/.*/,
  /.*\.svelte$/,
  /.*\.vue$/,
  /.*\.js$/,
  /.*\.jsx$/,
  /.*\.mjs$/,
  // A Markdown URL can be an application resource (e.g. docs for agents),
  // not necessarily a Vite source module. Keep source requests excluded.
  /^\/(src|content)\/.*\.mdx?$/,
  /.*\.(s?css|less)($|\?)/,
  /.*\.(svg|png|webp|gif|woff2?)($|\?)/,
  /^\/(public|assets|static)\/.+/,
];

interface DevServerAdapterResult {
  env?: Record<string, unknown>;
  executionContext?: unknown;
  onServerClose?: () => Promise<void>;
}

function createLithonoDevServerPlugin(options: {
  entry: string;
  root: string;
  adapter?: () => Promise<DevServerAdapterResult>;
  exclude: RegExp[];
}): Plugin {
  let publicDir = '';

  const parsePathname = (url: string): string | undefined => {
    try {
      return new URL(url, 'http://localhost').pathname;
    } catch {
      return undefined;
    }
  };

  return {
    name: 'lithono-dev-server',
    config: () => ({
      server: { watch: { ignored: [/\.wrangler/, /\.mf/] } },
    }),
    configResolved(config) {
      publicDir = config.publicDir;
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url;
        const pathname = url ? parsePathname(url) : undefined;
        if (publicDir && pathname) {
          const decoded = pathname.replace(/^\/+/, '');
          const candidate = resolve(publicDir, decoded);
          if (candidate.startsWith(publicDir + sep)) {
            try {
              if (statSync(candidate).isFile()) return next();
            } catch {
              // ignore missing public files
            }
          }
        }
        if (
          url &&
          options.exclude.some(
            (pattern) => pattern.test(url) || (pathname !== undefined && pattern.test(pathname))
          )
        ) {
          return next();
        }
        let app:
          | { fetch?: (req: Request, env?: unknown, ctx?: unknown) => Promise<Response> | Response }
          | undefined;
        try {
          const mod = (await server.ssrLoadModule(options.entry)) as { default?: typeof app };
          app = mod.default;
        } catch (error) {
          if (error instanceof Error) server.ssrFixStacktrace(error);
          return next(error);
        }
        if (!app || typeof app.fetch !== 'function') {
          return next(
            new Error(`Failed to find a default export with fetch() from ${options.entry}`)
          );
        }
        const fetchApp = app.fetch.bind(app);
        getRequestListener(
          async (request) => {
            const adapterResult = await options.adapter?.();
            const env = {
              incoming: req,
              outgoing: res,
              vite: server,
              ...(adapterResult?.env ?? {}),
            };
            const executionContext = adapterResult?.executionContext ?? {
              waitUntil: async (promise: Promise<unknown>) => promise,
              passThroughOnException: () => {
                throw new Error('passThroughOnException is not supported');
              },
            };
            const response = await fetchApp(request, env, executionContext);
            if (!(response instanceof Response)) throw response;
            return response;
          },
          {
            overrideGlobalObjects: false,
            errorHandler: (error) => {
              if (error instanceof Error) {
                server.ssrFixStacktrace(error);
                next(error);
              } else {
                next(
                  new Error(
                    typeof error === 'string'
                      ? `The response is not an instance of "Response", but: ${error}`
                      : `Unknown error: ${String(error)}`
                  )
                );
              }
            },
          }
        )(req, res);
      });
      server.httpServer?.on('close', async () => {
        const adapterResult = await options.adapter?.();
        await adapterResult?.onServerClose?.();
      });
    },
    handleHotUpdate({ server, file, modules }) {
      if (isAppSourceFile(file, options.root)) return [];
      if (modules.some((mod) => mod.ssrModule)) {
        server.hot.send({ type: 'full-reload' });
        return [];
      }
    },
  };
}

/**
 * Assembles the full Vite configuration for a Lithono project,
 * automatically loading and merging settings from lithono.config.{ts,js}.
 */
export function lithonoViteConfig(
  inlineOverrides?: UserConfig | ((env: ConfigEnv) => UserConfig | Promise<UserConfig>)
): (env: ConfigEnv) => Promise<UserConfig> {
  return async (env: ConfigEnv) => {
    const root = process.cwd();
    const lithonoConfig = await loadLithonoConfig(root, env);
    const userViteConfig =
      typeof lithonoConfig.vite === 'function'
        ? await lithonoConfig.vite(env)
        : (lithonoConfig.vite ?? {});

    const clientBootstrap = frameworkFile('./client/bootstrap.ts');
    const devEntry = lithonoConfig.server?.entry ?? 'src/index.ts';
    const isBundledEdge = Boolean(
      lithonoConfig.adapter?.bundleServer ||
      ['cloudflare', 'vercel', 'edge'].includes(lithonoConfig.adapter?.name ?? '')
    );
    const isBuild = env.command === 'build';
    const bundleSsrForBuild = isBundledEdge && isBuild;
    const preserveServerModules = !isBundledEdge;
    const serverEntry =
      lithonoConfig.server?.serverEntry ??
      lithonoConfig.adapter?.defaultEntry ??
      (isBundledEdge ? devEntry : 'src/server.ts');

    const cloudflareDevAdapter =
      env.command === 'serve' &&
      lithonoConfig.adapter?.name === 'cloudflare' &&
      lithonoConfig.adapter.devProxy !== false
        ? createCloudflareDevAdapter(root, lithonoConfig.adapter.devProxy ?? true)
        : undefined;

    const workspaceRoot = searchForWorkspaceRoot(root);
    const allowedFsRoots = Array.from(
      new Set([root, workspaceRoot, resolve(frameworkFile('.'), '..')])
    );

    const baseConfig: UserConfig = {
      root,
      server: {
        ...(lithonoConfig.server?.port ? { port: lithonoConfig.server.port } : {}),
        fs: {
          allow: allowedFsRoots,
        },
      },
      build: {
        minify: false,
        cssMinify: false,
        sourcemap: true,
        target: 'es2022',
        rolldownOptions: {
          output: { ...readableRolldownOutput },
        },
      },
      plugins: [
        lithono(lithonoConfig),
        ...(lithonoConfig.adapter?.vitePlugins ?? []),
        createLithonoDevServerPlugin({
          entry: devEntry,
          root,
          ...(cloudflareDevAdapter ? { adapter: cloudflareDevAdapter } : {}),
          exclude: DEV_SERVER_EXCLUDE,
        }),
      ],
      environments: {
        client: {
          build: {
            outDir: 'dist/client',
            emptyOutDir: true,
            manifest: true,
            modulePreload: false,
            minify: false,
            target: 'es2022',
            rolldownOptions: {
              input: [
                clientBootstrap,
                ...globSync('src/**/*.css', { cwd: root }).map((file) => resolve(root, file)),
              ],
              output: {
                ...readableRolldownOutput,
                chunkFileNames: (chunk) => `assets/${clientChunkFileStem(chunk)}-[hash].js`,
                entryFileNames: (chunk) => `assets/${clientChunkFileStem(chunk)}-[hash].js`,
                codeSplitting: {
                  groups: [
                    {
                      name: 'lit-html',
                      test: /[\\/]node_modules[\\/](?:lit-html|@lit-labs[\\/]ssr-client)[\\/]/,
                    },
                    { name: 'lit', test: /[\\/]node_modules[\\/](?:lit|lit-element|@lit)[\\/]/ },
                    { name: 'anime', test: /[\\/]node_modules[\\/]animejs[\\/]/ },
                  ],
                },
              },
            },
          },
        },
        ssr: {
          build: {
            outDir: 'dist/server',
            emptyOutDir: true,
            emitAssets: true,
            minify: false,
            target: 'es2022',
            rolldownOptions: {
              input: resolve(root, serverEntry),
              ...(lithonoConfig.adapter?.name === 'cloudflare'
                ? { external: [/^cloudflare:/] }
                : {}),
              output: preserveServerModules
                ? {
                    minify: false,
                    minifyInternalExports: false,
                    preserveModules: true,
                    preserveModulesRoot: root,
                    // Query-bearing source modules need real Node filenames:
                    // a literal ?/# in an import is parsed as URL metadata.
                    sanitizeFileName: (name) => {
                      const mapped = name
                        .replaceAll('\0', '')
                        .match(/(?:^|\/)@lithono\/elements\/([a-z0-9._-]+)$/);
                      // Rolldown validates preserved [name] before entryFileNames.
                      // Synthetic absolute IDs are not paths relative to the project.
                      if (mapped) return `_virtual/lithono-elements/${mapped[1]}`;
                      const iconMapped = name
                        .replaceAll('\0', '')
                        .match(/(?:^|\/)lithono-icon:([a-zA-Z0-9/_-]+)$/);
                      if (iconMapped) return `_virtual/lithono-icons/${iconMapped[1]}`;
                      return name.replaceAll('\0', '').replace(/[?#]/g, '_');
                    },
                    entryFileNames: (chunk) => {
                      const id = chunk.facadeModuleId?.replaceAll('\\', '/') ?? '';
                      if (id.startsWith(RESOLVED_ICON_PREFIX)) {
                        return `_virtual/lithono-icons/${id.slice(RESOLVED_ICON_PREFIX.length)}.js`;
                      }
                      if (id.startsWith(`\0${EXTERNAL_ELEMENT_PREFIX}`)) {
                        return `_virtual/lithono-elements/${id.slice(EXTERNAL_ELEMENT_PREFIX.length + 1)}.js`;
                      }
                      if (/[?&](raw|url)(?:&|$)/.test(id)) {
                        return `${chunk.name.replace(/[?#]/g, '_')}.js`;
                      }
                      if (/\.css(?:\?|$)/.test(id)) {
                        const file = id.split('?')[0] ?? id;
                        const srcAt = file.lastIndexOf('/src/');
                        const rel = srcAt === -1 ? `${chunk.name}.css` : file.slice(srcAt + 1);
                        return `${rel}.js`;
                      }
                      return `${chunk.name}.js`;
                    },
                    chunkFileNames: '[name].js',
                  }
                : {
                    ...readableRolldownOutput,
                    entryFileNames: 'index.js',
                    chunkFileNames: 'chunks/[name]-[hash].js',
                    ...(lithonoConfig.adapter?.name === 'cloudflare'
                      ? { codeSplitting: false }
                      : {}),
                  },
            },
          },
          resolve: {
            ...(bundleSsrForBuild ? lithonoConfig.adapter?.ssrResolve : {}),
            noExternal: bundleSsrForBuild ? true : ['lithono'],
            ...(preserveServerModules ? { external: true as const } : {}),
          },
        },
      },
      optimizeDeps: {
        entries: [
          // Scan browser component sources, not server route modules or the
          // bootstrap's synthetic lazy template graph. Those aren't filesystem
          // entrypoints for Vite's dependency scanner.
          'src/components/**/*.{ts,js,mjs}',
          'src/framework/animate/elements/**/*.ts',
        ],
        ...(import.meta.url.endsWith('.js') ? { exclude: ['lithono'] } : {}),
        include: [
          'lit',
          'lit/decorators.js',
          'lit/directive.js',
          'lit/directive-helpers.js',
          'lit/directives/choose.js',
          'lit/directives/class-map.js',
          'lit/directives/if-defined.js',
          'lit/directives/join.js',
          'lit/directives/repeat.js',
          'lit/directives/style-map.js',
          'lit/directives/when.js',
          ...(import.meta.url.endsWith('.js')
            ? [
                'lithono > @lit/context',
                'lithono > @lit-labs/ssr-client',
                'lithono > @lit-labs/ssr-client/directives/render-light.js',
                'lithono > @lit-labs/ssr-client/lit-element-hydrate-support.js',
              ]
            : [
                '@lit/context',
                '@lit-labs/ssr-client',
                '@lit-labs/ssr-client/directives/render-light.js',
                '@lit-labs/ssr-client/lit-element-hydrate-support.js',
              ]),
        ],
      },
      builder: {},
    };

    let merged = mergeConfig(baseConfig, userViteConfig);
    if (lithonoConfig.adapter) {
      merged = applyAdapter(merged, lithonoConfig.adapter);
    }
    if (inlineOverrides) {
      const evaluated =
        typeof inlineOverrides === 'function' ? await inlineOverrides(env) : inlineOverrides;
      merged = mergeConfig(merged, evaluated);
    }
    for (const build of [
      merged.build,
      merged.environments?.client?.build,
      merged.environments?.ssr?.build,
    ]) {
      if (!build) continue;
      build.minify = false;
      build.cssMinify = false;
      build.sourcemap = true;
    }
    return merged;
  };
}
