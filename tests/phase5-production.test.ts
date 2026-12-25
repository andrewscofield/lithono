import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  readFileSync,
  existsSync,
  cpSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, createBuilder } from 'vite';
import { CustomElementRegistry } from '@lit-labs/ssr-dom-shim';
import { lithono, lithonoViteConfig } from '../src/framework/vite.ts';
import { applyAdapter, cloudflare, edge, node, vercel } from '../src/framework/adapters/index.ts';
import { discoverRoutes } from '../src/framework/server/routes.ts';
import { loadLithonoConfig } from '../src/framework/config.ts';
import { execFileSync } from 'node:child_process';

test('adapters support node, cloudflare, vercel, and edge while unknown adapters and explicit prerender fail', () => {
  assert.doesNotThrow(() => applyAdapter({}, node()));
  assert.doesNotThrow(() => applyAdapter({}, cloudflare()));
  assert.doesNotThrow(() => applyAdapter({}, vercel()));
  assert.doesNotThrow(() => applyAdapter({}, edge()));
  assert.throws(() => applyAdapter({}, { name: 'unknown' }), /unsupported/);
  assert.throws(
    () => discoverRoutes({ '/src/pages/page.ts': { prerender: true } }),
    /prerender.*experimental and unsupported/
  );
  assert.equal(discoverRoutes({ '/src/pages/page.ts': {} })[0].prerender, false);
});

test('production readability and source maps survive inline build overrides', async () => {
  const config = await lithonoViteConfig({
    build: { minify: true, cssMinify: true, sourcemap: false },
    environments: { client: { build: { minify: true, cssMinify: true, sourcemap: false } } },
  })({ command: 'build', mode: 'production' });
  for (const build of [
    config.build,
    config.environments?.client?.build,
    config.environments?.ssr?.build,
  ]) {
    assert.equal(build?.minify, false);
    assert.equal(build?.cssMinify, false);
    assert.equal(build?.sourcemap, true);
  }
  assert.ok(!config.environments?.client?.resolve?.conditions?.includes('development'));
});

test('preserved server raw-source modules have Node-importable filenames and literal contents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase5-raw-'));
  try {
    const config = await lithonoViteConfig()({ command: 'build', mode: 'production' });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(root, 'entry.ts'),
      `import source from './source.ts?raw'; import html from './source.html?raw'; import css from './source.css?raw'; console.log(JSON.stringify([source, html, css]));`
    );
    writeFileSync(join(root, 'source.ts'), 'export const literal = 42;');
    writeFileSync(join(root, 'source.html'), '<p>${this.literal}</p>');
    writeFileSync(join(root, 'source.css'), 'p { color: red; }');
    const output = config.environments!.ssr!.build!.rolldownOptions!.output as object;
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [lithono({})],
      build: {
        ssr: true,
        outDir: join(root, 'out'),
        rolldownOptions: {
          input: join(root, 'entry.ts'),
          output: { ...output, preserveModulesRoot: root },
        },
      },
    });
    const result = execFileSync(process.execPath, [join(root, 'out/entry.js')], {
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(result), [
      'export const literal = 42;',
      '<p>${this.literal}</p>',
      'p { color: red; }',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('broken build configuration fails instead of silently deploying defaults', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase5-config-'));
  try {
    writeFileSync(
      join(root, 'lithono.config.js'),
      'throw new Error("invalid build configuration");'
    );
    await assert.rejects(
      loadLithonoConfig(root, { command: 'build', mode: 'production' }),
      /Failed to load config/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('preserved server mapped modules have contained Node filenames and client-only imports stay lazy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase5-mapped-'));
  try {
    const config = await lithonoViteConfig()({ command: 'build', mode: 'production' });
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(root, 'entry.ts'),
      `import { elementModules } from 'virtual:lithono-elements'; console.log(JSON.stringify(Object.keys(elementModules)));`
    );
    writeFileSync(
      join(root, 'browser.ts'),
      'throw new Error("Browser-only registration executed on server");'
    );
    const output = config.environments!.ssr!.build!.rolldownOptions!.output as object;
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [
        lithono({
          elements: {
            'browser-control': { import: './browser.ts', mode: 'client-only' },
          },
        }),
      ],
      build: {
        ssr: true,
        outDir: join(root, 'out'),
        rolldownOptions: {
          input: join(root, 'entry.ts'),
          output: { ...output, preserveModulesRoot: root },
        },
      },
    });
    const result = execFileSync(process.execPath, [join(root, 'out/entry.js')], {
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(result), ['/@lithono/elements/browser-control']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readable Lit and hydration support stay compatible without global development exports', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase5-conditions-'));
  try {
    mkdirSync(join(root, 'node_modules'));
    for (const name of ['lit', 'lit-html', 'lit-element', '@lit', '@lit-labs']) {
      symlinkSync(
        fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url)),
        join(root, 'node_modules', name),
        'dir'
      );
    }
    const dependency = join(root, 'node_modules', 'conditional-dependency');
    mkdirSync(dependency);
    writeFileSync(
      join(dependency, 'package.json'),
      JSON.stringify({ type: 'module', exports: { development: './dev.js', default: './prod.js' } })
    );
    writeFileSync(
      join(dependency, 'dev.js'),
      'export const marker = "unrelated-development-branch";'
    );
    writeFileSync(
      join(dependency, 'prod.js'),
      'export const marker = "unrelated-production-branch";'
    );
    writeFileSync(
      join(root, 'entry.ts'),
      'import { LitElement } from "lit"; import "@lit-labs/ssr-client/lit-element-hydrate-support.js"; import { marker } from "conditional-dependency"; console.log(LitElement, marker);'
    );
    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [lithono({})],
      build: { write: false, minify: false, rolldownOptions: { input: join(root, 'entry.ts') } },
    });
    const code = (Array.isArray(result) ? result : [result])
      .flatMap((result) => result.output)
      .filter((output) => output.type === 'chunk')
      .map((output) => output.code)
      .join('\n');
    assert.match(code, /unrelated-production-branch/);
    assert.doesNotMatch(code, /unrelated-development-branch/);
    assert.match(code, /ReactiveElement = class extends HTMLElement/);
    assert.doesNotMatch(code, /Lit is in dev mode/);
    assert.doesNotMatch(code, /\b__name\(/);
    assert.match(code, /development\/lit-element-hydrate-support/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cloudflare, vercel, and edge adapters bundle a node-free WinterTC SSR server and render light-DOM Lit SSR', async () => {
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const fixtureSrc = fileURLToPath(new URL('./phase5-production/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'lithono-edge-adapter-'));
  const previousCwd = process.cwd();
  try {
    for (const [adapterName, adapterCode, expectedMeta] of [
      ['cloudflare', `cloudflare({ name: 'edge-test-worker' })`, 'dist/wrangler.json'],
      ['vercel', `vercel({ runtime: 'edge' })`, 'dist/server/vercel-runtime.json'],
      ['edge', `edge()`, undefined],
    ] as const) {
      const adapterRoot = join(root, adapterName);
      mkdirSync(adapterRoot, { recursive: true });
      cpSync(join(fixtureSrc, 'src'), join(adapterRoot, 'src'), { recursive: true });
      writeFileSync(
        join(adapterRoot, 'package.json'),
        JSON.stringify({ name: `edge-fixture-${adapterName}`, type: 'module' })
      );
      symlinkSync(join(repoRoot, 'node_modules'), join(adapterRoot, 'node_modules'), 'dir');
      writeFileSync(
        join(adapterRoot, 'lithono.config.ts'),
        `import { ${adapterName}, defineConfig } from '${join(repoRoot, 'src/framework/config.ts')}';\n` +
          `export default defineConfig({ inline: 'styles', adapter: ${adapterCode} });\n`
      );
      process.chdir(adapterRoot);
      const configFactory = lithonoViteConfig({ logLevel: 'silent' });
      const resolvedConfig = await configFactory({ command: 'build', mode: 'production' });
      assert.equal(resolvedConfig.environments?.ssr?.resolve?.noExternal, true);
      const builder = await createBuilder(resolvedConfig);
      await builder.buildApp();

      if (expectedMeta) {
        assert.equal(
          existsSync(join(adapterRoot, expectedMeta)),
          true,
          `${adapterName} should emit ${expectedMeta}`
        );
      }
      const serverBundlePath = join(adapterRoot, 'dist/server/index.js');
      assert.equal(
        existsSync(serverBundlePath),
        true,
        `${adapterName} should emit dist/server/index.js`
      );
      const serverCode = readFileSync(serverBundlePath, 'utf8');
      assert.doesNotMatch(serverCode, /\bfrom\s+['"]node:(?:fs|path|vm|stream|async_hooks)['"]/);

      // Each adapter bundle runs in its own isolated runtime; reset the shared
      // process-level custom element registry between sequential bundle imports.
      (globalThis as { customElements?: CustomElementRegistry }).customElements =
        new CustomElementRegistry();
      const mod = await import(pathToFileURL(serverBundlePath).href);
      const app = mod.default as { fetch: (req: Request) => Promise<Response> };
      const staticRes = await app.fetch(new Request('http://edge.test/'));
      assert.equal(staticRes.status, 200);
      const staticHtml = await staticRes.text();
      assert.match(staticHtml, /Static production route/);
      assert.match(staticHtml, /<static-element/);

      const interactiveRes = await app.fetch(new Request('http://edge.test/interactive'));
      assert.equal(interactiveRes.status, 200);
      const interactiveHtml = await interactiveRes.text();
      assert.match(interactiveHtml, /Interactive production route/);
      assert.match(interactiveHtml, /<production-counter[^>]*defer-hydration/);
    }
  } finally {
    process.chdir(previousCwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('production client build prunes hydrate=false pages and HTML-only components while preserving CSS and SSR', async () => {
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const fixtureSrc = fileURLToPath(new URL('./phase5-production/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase5-prune-'));
  const previousCwd = process.cwd();
  try {
    cpSync(join(fixtureSrc, 'src'), join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'src/components/static-badge'), { recursive: true });
    writeFileSync(
      join(root, 'src/components/static-badge/static-badge.html'),
      '<span class="badge">${this.label || "SSR"}</span>'
    );
    writeFileSync(
      join(root, 'src/components/static-badge/static-badge.css'),
      '.badge { font-weight: 700; }'
    );
    writeFileSync(
      join(root, 'src/pages/page.html'),
      '<h1>Static production route</h1>\n<static-element></static-element>\n<static-badge label="Server Only"></static-badge>\n'
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'prune-fixture', type: 'module' })
    );
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), 'dir');
    writeFileSync(
      join(root, 'lithono.config.ts'),
      `import { edge, defineConfig } from '${join(repoRoot, 'src/framework/config.ts')}';\n` +
        `export default defineConfig({ inline: 'styles', adapter: edge() });\n`
    );

    process.chdir(root);
    const configFactory = lithonoViteConfig({ logLevel: 'silent' });
    const resolvedConfig = await configFactory({ command: 'build', mode: 'production' });
    const builder = await createBuilder(resolvedConfig);
    await builder.buildApp();

    const manifest = JSON.parse(
      readFileSync(join(root, 'dist/client/.vite/manifest.json'), 'utf8')
    ) as Record<string, { file: string }>;
    const jsFiles = Object.values(manifest)
      .map((entry) => entry.file)
      .filter((file) => file.endsWith('.js'));
    const cssFiles = Object.values(manifest)
      .map((entry) => entry.file)
      .filter((file) => file.endsWith('.css'));

    assert.equal(
      jsFiles.some((file) => file.includes('static-badge')),
      false,
      `unexpected static-badge JS: ${jsFiles.join(', ')}`
    );
    assert.equal(
      jsFiles.some((file) => file.includes('static-element')),
      false,
      `unexpected static-element JS: ${jsFiles.join(', ')}`
    );
    assert.equal(
      jsFiles.some((file) => /\/page-[^/]+\.js$/.test(file)),
      false,
      `unexpected static page JS: ${jsFiles.join(', ')}`
    );
    assert.equal(
      cssFiles.some((file) => file.includes('static-badge')),
      true,
      'static-badge CSS must still be built'
    );
    assert.equal(
      jsFiles.some((file) => file.includes('production-counter')),
      true,
      'interactive component JS must still be built'
    );

    const bootstrapFile = jsFiles.find((file) => file.includes('bootstrap'))!;
    const bootstrapCode = readFileSync(join(root, 'dist/client', bootstrapFile), 'utf8');
    assert.doesNotMatch(bootstrapCode, /static-badge\.html/);
    assert.doesNotMatch(bootstrapCode, /static-element\.ts/);
    assert.doesNotMatch(bootstrapCode, /\/src\/pages\/page\.html/);

    (globalThis as { customElements?: CustomElementRegistry }).customElements =
      new CustomElementRegistry();
    const mod = await import(pathToFileURL(join(root, 'dist/server/index.js')).href);
    const app = mod.default as { fetch: (req: Request) => Promise<Response> };
    const res = await app.fetch(new Request('http://prune.test/'));
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<static-badge[^>]*>[\s\S]*Server Only[\s\S]*<\/static-badge>/);
    assert.match(html, /\.badge\s*\{/);
  } finally {
    process.chdir(previousCwd);
    rmSync(root, { recursive: true, force: true });
  }
});
