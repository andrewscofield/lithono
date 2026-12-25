import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseFragment } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { toPublicModulePath } from '../element-id.ts';
import { cssPublicPath } from './files.ts';
import type { ExternalElementConfig } from '../config.ts';
import { resolveUiSdkTagEntry } from '../ui-sdk.ts';
import { extractExpressions } from './scope.ts';
import { isHtmlOnlyElementSource } from './css-scope.ts';
import { getBuildCache, type ComponentTagIndex } from './build-cache.ts';
import { diagnostic, interpolations } from './parser.ts';
import {
  generatedText,
  joinText,
  originalText,
  replaceText,
  sliceText,
  type MappedText,
} from './maps.ts';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
type Template = DefaultTreeAdapterMap['template'];

const IDENT = /^[A-Za-z_$][\w$]*$/;

const FRAMEWORK_TAGS = new Set(['lithono-if', 'lithono-each', 'lithono-icon', 'slot']);

export function projectRootFromFile(file: string): string {
  const posix = file.replaceAll('\\', '/');
  const index = posix.lastIndexOf('/src/');
  if (index !== -1) return posix.slice(0, index);
  return process.cwd();
}

const COMPONENT_SCRIPT_EXTS = ['ts', 'js', 'mjs', 'client.ts', 'client.js', 'client.mjs'] as const;

function buildComponentTagIndex(root: string): ComponentTagIndex {
  const cached = getBuildCache(root)?.tagIndex;
  if (cached) return cached;

  const dirsByTag = new Map<string, Set<string>>();
  for (const rel of globSync('src/components/**/*.{ts,js,mjs,html}', { cwd: root })) {
    const posix = rel.replaceAll('\\', '/');
    if (posix.endsWith('.d.ts')) continue;
    const base = basename(posix)
      .replace(/\.(?:client\.)?(?:ts|js|mjs|html)$/, '')
      .toLowerCase();
    const dir = dirname(posix);
    if (!base.includes('-') || basename(dir).toLowerCase() !== base) continue;
    const set = dirsByTag.get(base) ?? new Set<string>();
    set.add(dir);
    dirsByTag.set(base, set);
  }

  const normalized = new Map<string, string[]>();
  const duplicates: Array<{ tag: string; dirs: string[] }> = [];
  for (const [tag, dirs] of dirsByTag.entries()) {
    const sorted = [...dirs].sort();
    normalized.set(tag, sorted);
    if (sorted.length > 1) {
      duplicates.push({ tag, dirs: sorted });
    }
  }
  duplicates.sort((a, b) => a.tag.localeCompare(b.tag));

  const index: ComponentTagIndex = { dirsByTag: normalized, duplicates };
  const buildCache = getBuildCache(root);
  if (buildCache) buildCache.tagIndex = index;
  return index;
}

export function findDuplicateComponentTags(root: string): Array<{ tag: string; dirs: string[] }> {
  return buildComponentTagIndex(root).duplicates;
}

export function findComponentDirForTag(root: string, tag: string): string | null {
  const buildCache = getBuildCache(root);
  if (buildCache) {
    const matches = buildComponentTagIndex(root).dirsByTag.get(tag.toLowerCase());
    if (matches && matches.length > 1) {
      throw new Error(
        `Lithono: duplicate component tag "<${tag}>" found in ${matches.join(', ')}. Component tag names must be unique across src/components/.`
      );
    }
    if (matches && matches.length === 1) {
      return join(root, matches[0]!);
    }
    const direct = join(root, 'src/components', tag);
    return existsSync(direct) ? direct : null;
  }

  const direct = join(root, 'src/components', tag);
  const matches = new Set<string>();
  for (const rel of globSync(`src/components/**/${tag}/${tag}.{ts,js,mjs,html}`, { cwd: root })) {
    matches.add(dirname(rel.replaceAll('\\', '/')));
  }
  for (const rel of globSync(`src/components/**/${tag}/${tag}.client.{ts,js,mjs}`, { cwd: root })) {
    matches.add(dirname(rel.replaceAll('\\', '/')));
  }
  if (matches.size > 1) {
    const list = [...matches].sort().join(', ');
    throw new Error(
      `Lithono: duplicate component tag "<${tag}>" found in ${list}. Component tag names must be unique across src/components/.`
    );
  }
  if (matches.size === 1) {
    return join(root, [...matches][0]!);
  }
  return existsSync(direct) ? direct : null;
}

function hasSiblingScript(htmlFile: string): boolean {
  const base = htmlFile.replace(/\.html$/, '');
  return COMPONENT_SCRIPT_EXTS.some((ext) => existsSync(`${base}.${ext}`));
}

/**
 * An HTML+CSS component under `src/components/**` with no sibling script file
 * compiles into a real Light-DOM `LithonoElement` when it uses `this.*`,
 * event bindings (`@event`), or Lit template expressions (like `when()` / `html``).
 * Legacy bare-identifier templates (`${title}`, `${children}`) remain inline fragments.
 */
export function isHtmlOnlyElement(file: string): boolean {
  const posix = file.replaceAll('\\', '/').split('?')[0] ?? file;
  if (!posix.endsWith('.html') || !posix.includes('/src/components/')) return false;
  const resolved = existsSync(posix) ? posix : join(process.cwd(), posix.replace(/^\//, ''));
  const root = projectRootFromFile(resolved);
  const buildCache = getBuildCache(root);
  const cached = buildCache?.htmlOnlyByFile.get(resolved);
  if (cached !== undefined) return cached;
  if (!existsSync(resolved) || hasSiblingScript(resolved)) {
    buildCache?.htmlOnlyByFile.set(resolved, false);
    return false;
  }
  const source = readFileSync(resolved, 'utf8');
  const result = isHtmlOnlyElementSource(source);
  buildCache?.htmlOnlyByFile.set(resolved, result);
  return result;
}

export function isHtmlCssFragment(file: string): boolean {
  const posix = file.replaceAll('\\', '/').split('?')[0] ?? file;
  if (!posix.endsWith('.html') || !posix.includes('/src/components/')) return false;
  const resolved = existsSync(posix) ? posix : join(process.cwd(), posix.replace(/^\//, ''));
  if (!existsSync(resolved) || hasSiblingScript(resolved)) return false;
  return !isHtmlOnlyElement(resolved);
}

const FRAMEWORK_ELEMENT_DIRS = ['src/framework/animate/elements'] as const;

const externalElements = new Map<string, Record<string, ExternalElementConfig>>();

/** Vite installs the explicit mapping for this project before compiling templates. */
export function setExternalElements(
  root: string,
  elements: Record<string, ExternalElementConfig>
): void {
  externalElements.set(root.replaceAll('\\', '/'), elements);
}

function componentModule(root: string, tag: string): string | null {
  const dir = findComponentDirForTag(root, tag);
  if (!dir) return null;
  for (const extension of COMPONENT_SCRIPT_EXTS) {
    const file = join(dir, `${tag}.${extension}`);
    if (existsSync(file)) return file;
  }
  return null;
}

function hasExternalTag(root: string, tag: string): boolean {
  const map = externalElements.get(root);
  if (!map) return false;
  if (map[tag]) return true;
  if (
    tag.startsWith('ui-') &&
    Object.values(map).some((entry) => entry.import.startsWith('@ui-sdk/web/'))
  ) {
    return Boolean(resolveUiSdkTagEntry(tag));
  }
  return false;
}

/** Client module for a custom element tag, or null for legacy inline html/css fragments. */
export function resolveElementImport(tag: string, fromFile: string): string | null {
  if (!tag.includes('-') || tag === 'slot') return null;
  const root = projectRootFromFile(fromFile);
  // Registration is lazy through bootstrap, including browser-only modules.
  // Do not inject an eager external import into a server template.
  if (hasExternalTag(root, tag)) return null;
  const componentTs = componentModule(root, tag);
  if (componentTs)
    return /\.client\.(ts|js|mjs)$/.test(componentTs) ? null : toPublicModulePath(componentTs);
  const dir = findComponentDirForTag(root, tag);
  if (dir) {
    const htmlFile = join(dir, `${tag}.html`);
    if (existsSync(htmlFile) && isHtmlOnlyElement(htmlFile)) {
      return toPublicModulePath(htmlFile);
    }
  }
  for (const frameworkDir of FRAMEWORK_ELEMENT_DIRS) {
    const file = join(root, frameworkDir, `${tag}.ts`);
    if (existsSync(file)) return toPublicModulePath(file);
  }
  return null;
}

export function fragmentFilesForTag(
  tag: string,
  fromFile: string
): { htmlFile: string; cssHref: string | null } | null {
  if (!tag.includes('-') || FRAMEWORK_TAGS.has(tag)) return null;
  const root = projectRootFromFile(fromFile);
  if (hasExternalTag(root, tag)) return null;
  if (componentModule(root, tag)) return null;
  const dir = findComponentDirForTag(root, tag);
  if (!dir) return null;
  const htmlFile = join(dir, `${tag}.html`);
  if (!existsSync(htmlFile) || isHtmlOnlyElement(htmlFile)) return null;
  return { htmlFile, cssHref: cssPublicPath(htmlFile, root) ?? null };
}

function isElement(node: ChildNode): node is Element {
  return (
    node.nodeName !== '#text' && node.nodeName !== '#comment' && node.nodeName !== '#documentType'
  );
}

function isTemplate(node: ChildNode): node is Template {
  return node.nodeName === 'template';
}

function unwrapExpr(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('${') && trimmed.endsWith('}')) {
    return trimmed.slice(2, -1).trim();
  }
  return trimmed;
}

function ownInterpolations(el: Element): string[] {
  const exprs: string[] = [];
  for (const attr of el.attrs) exprs.push(...extractExpressions(attr.value));
  for (const child of el.childNodes) {
    if (child.nodeName === '#text' && 'value' in child) {
      exprs.push(...extractExpressions(String(child.value)));
    }
  }
  return exprs.map((expr) => unwrapExpr(expr.trim()));
}

/**
 * Drop fragment branches that only exist for attributes the caller omitted.
 * `<page-header title="Listings">` must not emit an empty subtitle `<p>`.
 */
export function omitUnboundFragmentDom(source: string, bindings: Map<string, string>): string {
  return omitUnboundFragmentMapped(originalText(source, 'fragment.html'), bindings).text;
}

export function omitUnboundFragmentMapped(
  input: MappedText,
  bindings: Map<string, string>
): MappedText {
  const source = input.text;
  const ast = parseFragment(source, { sourceCodeLocationInfo: true });
  const ops: { start: number; end: number }[] = [];

  function walk(nodes: ChildNode[]): void {
    for (const node of nodes) {
      if (isTemplate(node)) {
        walk(node.content.childNodes);
        continue;
      }
      if (!isElement(node)) continue;
      const loc = node.sourceCodeLocation;
      if (!loc) continue;

      if (node.nodeName === 'lithono-if') {
        const when = node.attrs.find((attr) => attr.name === 'when')?.value;
        const ident = when ? unwrapExpr(when) : '';
        if (IDENT.test(ident) && ident !== 'children' && !bindings.has(ident)) {
          ops.push({ start: loc.startOffset, end: loc.endOffset });
          continue;
        }
      }

      const interpolations = ownInterpolations(node).filter((expr) => expr !== 'children');
      if (
        interpolations.length > 0 &&
        interpolations.every((expr) => IDENT.test(expr) && !bindings.has(expr))
      ) {
        ops.push({ start: loc.startOffset, end: loc.endOffset });
        continue;
      }

      if (node.childNodes.length) walk(node.childNodes);
    }
  }

  walk(ast.childNodes);
  ops.sort((a, b) => b.start - a.start);
  let html = input;
  for (const op of ops) {
    html = replaceText(html, op.start, op.end, generatedText(''));
  }
  return html;
}

export function rewriteFragmentBindings(
  source: string,
  bindings: Map<string, string>,
  childrenHtml: string
): string {
  return rewriteFragmentMapped(
    originalText(source, 'fragment.html'),
    bindings,
    generatedText(childrenHtml)
  ).text;
}

function escapeStaticFragmentText(text: string, inQuotedAttr: boolean): string {
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return inQuotedAttr ? escaped.replaceAll('"', '&quot;').replaceAll("'", '&#39;') : escaped;
}

function isInsideUnquotedAttribute(before: string): boolean {
  const lastLt = before.lastIndexOf('<');
  const lastGt = before.lastIndexOf('>');
  if (lastLt <= lastGt) return false;
  const tagChunk = before.slice(lastLt);
  return /=\s*$/.test(tagChunk);
}

export function rewriteFragmentMapped(
  input: MappedText,
  bindings: Map<string, string>,
  children: MappedText,
  bindingMappings: Map<string, MappedText> = new Map()
): MappedText {
  const source = input.text;
  const parts: MappedText[] = [];
  let i = 0;
  for (const span of interpolations(source)) {
    const before = source.slice(0, span.start);
    parts.push(sliceText(input, i, span.start));
    const trimmed = span.expression.trim();
    if (trimmed === 'children') {
      parts.push(children);
    } else if (bindings.has(trimmed)) {
      const rawBinding = bindings.get(trimmed)!;
      if (
        !bindingMappings.has(trimmed) &&
        rawBinding.startsWith('"') &&
        rawBinding.endsWith('"') &&
        !isInsideUnquotedAttribute(before)
      ) {
        try {
          const strValue = JSON.parse(rawBinding) as string;
          const lastLt = before.lastIndexOf('<');
          const lastGt = before.lastIndexOf('>');
          const inAttr = lastLt > lastGt;
          parts.push(generatedText(escapeStaticFragmentText(strValue, inAttr)));
          i = span.end;
          continue;
        } catch {
          // fall back to expression wrapper
        }
      }
      parts.push(
        joinText(
          generatedText('${'),
          bindingMappings.get(trimmed) ?? generatedText(rawBinding),
          generatedText('}')
        )
      );
    } else if (IDENT.test(trimmed)) {
      parts.push(generatedText('${undefined}'));
    } else {
      parts.push(sliceText(input, span.start, span.end));
    }
    i = span.end;
  }
  return joinText(...parts, sliceText(input, i));
}

export function assertFragmentExpressions(source: string, file: string): void {
  for (const span of interpolations(source, file)) {
    const trimmed = span.expression.trim();
    if (trimmed === 'children') continue;
    if (!IDENT.test(trimmed)) {
      throw diagnostic(
        file,
        source,
        span.start,
        `Fragments can only interpolate simple names like \${title} or \${children}, got \${${trimmed}}`
      );
    }
  }
}
