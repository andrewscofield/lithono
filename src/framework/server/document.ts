/**
 * The route shell and each streamed HTML batch are independent Lit SSR roots.
 */
import type { LithonoData } from '../types.ts';
import type { ResolvedAssets } from './assets.ts';
import { resolveCssScopeTarget, scopeCssForTarget } from '../compiler/css-scope.ts';
import { productionDocument } from './production.ts';

interface NodeFs {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding: 'utf8'): string;
}

interface NodePath {
  dirname(path: string): string;
  resolve(...paths: string[]): string;
}

function nodeFsAndPath(): { fs: NodeFs; path: NodePath } | null {
  const getBuiltin = (
    globalThis as {
      process?: { getBuiltinModule?: (id: string) => unknown };
    }
  ).process?.getBuiltinModule;
  const fs = getBuiltin?.('node:fs') as NodeFs | undefined;
  const path = getBuiltin?.('node:path') as NodePath | undefined;
  if (!fs || !path) return null;
  return { fs, path };
}

/** Escape text that will sit in an HTML attribute or text node. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** JSON for a `<script>` tag: escape `<` so `</script>` cannot break out of the payload. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

/** CSS for an inline `<style>` tag: neutralize `</style` so raw-text HTML parsing cannot break out. */
export function cssForStyleTag(css: string): string {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

function isWithinRoot(target: string, root: string): boolean {
  const normRoot = root.replaceAll('\\', '/').replace(/\/+$/, '');
  const normTarget = target.replaceAll('\\', '/');
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

const CSS_IMPORT = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?\s*;/g;

/** Inline relative `@import`s so a `<style>` tag does not depend on the CSS file URL. */
function readCssFile(
  file: string,
  seen: Set<string>,
  io: { fs: NodeFs; path: NodePath },
  cwd: string,
  isRoot = true
): string {
  const abs = io.path.resolve(file);
  if (!isWithinRoot(abs, cwd) || seen.has(abs) || !io.fs.existsSync(abs)) return '';
  seen.add(abs);
  let text = io.fs.readFileSync(abs, 'utf8');
  if (isRoot) {
    const target = resolveCssScopeTarget(abs, {
      exists: (path) => io.fs.existsSync(path),
      read: (path) => io.fs.readFileSync(path, 'utf8'),
    });
    if (target) {
      text = scopeCssForTarget(text, target).code;
    }
  }
  return text.replace(CSS_IMPORT, (original, spec: string) => {
    if (!spec.startsWith('.') && !spec.startsWith('/')) return original;
    const target = spec.startsWith('/')
      ? io.path.resolve(cwd, spec.replace(/^\//, ''))
      : io.path.resolve(io.path.dirname(abs), spec);
    if (!isWithinRoot(target, cwd)) return original;
    return readCssFile(target, seen, io, cwd, false);
  });
}

/** Concatenate stylesheet files from disk so they can be inlined into `<style>`. */
export function readCssFileWithDeps(
  href: string,
  root?: string
): { href: string; css: string; deps: string[] } | null {
  const io = nodeFsAndPath();
  if (!io) return null;
  const cwd = root ?? (typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '/');
  const rel = href.replace(/^\//, '');
  const candidates = [io.path.resolve(cwd, rel), io.path.resolve(cwd, href)];
  const seen = new Set<string>();
  for (const file of candidates) {
    if (!io.fs.existsSync(file)) continue;
    try {
      const css = readCssFile(file, seen, io, cwd);
      const normalizedHref = href.startsWith('/') ? href : `/${rel}`;
      return {
        href: normalizedHref,
        css,
        deps: [...seen].map((dep) => dep.replaceAll('\\', '/')),
      };
    } catch {
      // skip unreadable files; the `<link>` fallback still loads them
    }
  }
  return null;
}

export function readCssFileEntries(
  hrefs: string[],
  root?: string
): Array<{ href: string; css: string }> {
  const entries: Array<{ href: string; css: string }> = [];
  for (const href of hrefs) {
    const resolved = readCssFileWithDeps(href, root);
    if (resolved && resolved.css.trim()) {
      entries.push({ href: resolved.href, css: resolved.css });
    }
  }
  return entries;
}

export function readCssFiles(hrefs: string[], root?: string): string {
  return readCssFileEntries(hrefs, root)
    .map((entry) => entry.css)
    .join('\n');
}

/** Fallback envelope when the app has no `src/app.html`. */
export const DEFAULT_APP_HTML = `<!DOCTYPE html>
<html lang="{{lang}}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!--lithono:meta-->
  <!--lithono:head-->
</head>
<body>
<div id="app"><!--lithono:body--></div>
<!--lithono:data-->
</body>
</html>
`;

/** Prefer the project's `src/app.html`; otherwise the built-in envelope. */
export function loadAppHtml(root?: string): string {
  if (import.meta.env?.PROD) {
    if (!productionDocument.envelope) throw new Error('Lithono: missing built document envelope');
    return productionDocument.envelope;
  }
  if (productionDocument.envelope) {
    return productionDocument.envelope;
  }
  const io = nodeFsAndPath();
  if (!io) return DEFAULT_APP_HTML;
  const cwd = root ?? (typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '/');
  const file = io.path.resolve(cwd, 'src/app.html');
  if (io.fs.existsSync(file)) return io.fs.readFileSync(file, 'utf8');
  return DEFAULT_APP_HTML;
}

/**
 * Boot payload and module tags written at `<!--lithono:data-->`.
 * The client reads `#__LITHONO_DATA__` then imports `assets.bootstrap`.
 */
export function documentDataAndScripts(data: LithonoData, assets: ResolvedAssets, importScript?: string): string {
  const dev = import.meta.env?.DEV === true;
  const scripts = [
    ...assets.scripts.map((src) => `  <script type="module" src="${escapeHtml(src)}"></script>`),
    `  <script type="module" src="${escapeHtml(assets.bootstrap)}"></script>`,
  ];
  const inlineImport =
    importScript && !dev ? `  <script type="module">${importScript}</script>` : scripts.join('\n');
  return `  <script id="__LITHONO_DATA__" type="application/json">${jsonForScript(data)}</script>\n${inlineImport}`;
}
