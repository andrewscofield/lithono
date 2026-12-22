import { kindFromBase, tagFromPageFile } from './tags.ts';

export const LITHONO_SCOPE_ATTR = 'data-lithono-scope';
export const LITHONO_SCOPE_LIMIT = '[data-lithono-scope] > *';

export interface CssScopeTarget {
  kind: 'page' | 'component' | 'fragment';
  tag: string;
  rootSelector: string;
  limitSelector: string;
}

export interface CssScopeFs {
  exists(path: string): boolean;
  read(path: string): string;
}

export interface ScopeCssOptions {
  hostTag?: string;
  includeRoot?: boolean;
}

const COMPONENT_SCRIPT_EXTS = ['ts', 'js', 'mjs', 'client.ts', 'client.js', 'client.mjs'] as const;

const PREAMBLE_AT_RULES = new Set(['charset', 'import', 'namespace']);

const GROUPING_AT_RULES = new Set(['media', 'container', 'supports', 'starting-style', 'layer']);

const PASSTHROUGH_AT_RULES = new Set([
  'scope',
  'keyframes',
  '-webkit-keyframes',
  '-moz-keyframes',
  '-o-keyframes',
  'font-face',
  'property',
  'counter-style',
  'font-palette-values',
  'font-feature-values',
  'position-try',
  'view-transition',
  'page',
]);

export function isHtmlOnlyElementSource(source: string): boolean {
  if (/\bthis\.[A-Za-z_$]/.test(source)) return true;
  if (/\s@[a-zA-Z]/.test(source)) return true;
  if (/\bhtml\s*`/.test(source)) return true;
  return false;
}

export function resolveCssScopeTarget(file: string, fs: CssScopeFs): CssScopeTarget | null {
  const clean = (file.split(/[?#]/)[0] ?? file).replaceAll('\\', '/');
  if (!clean.endsWith('.css')) return null;

  const slash = clean.lastIndexOf('/');
  const filename = slash === -1 ? clean : clean.slice(slash + 1);
  const base = filename.slice(0, -'.css'.length);
  const stem = clean.slice(0, -'.css'.length);

  if (clean.includes('/src/pages/') || clean.startsWith('src/pages/')) {
    if (base === 'layout') return null;
    const kind = kindFromBase(base);
    if (!kind) return null;
    const tag = tagFromPageFile(clean, kind);
    return {
      kind: 'page',
      tag,
      rootSelector: tag,
      limitSelector: LITHONO_SCOPE_LIMIT,
    };
  }

  if (clean.includes('/src/components/') || clean.startsWith('src/components/')) {
    const tag = base.toLowerCase();
    if (!tag.includes('-')) return null;

    for (const ext of COMPONENT_SCRIPT_EXTS) {
      if (fs.exists(`${stem}.${ext}`)) {
        return {
          kind: 'component',
          tag,
          rootSelector: tag,
          limitSelector: LITHONO_SCOPE_LIMIT,
        };
      }
    }

    const htmlFile = `${stem}.html`;
    if (fs.exists(htmlFile)) {
      const html = fs.read(htmlFile);
      if (isHtmlOnlyElementSource(html)) {
        return {
          kind: 'component',
          tag,
          rootSelector: tag,
          limitSelector: LITHONO_SCOPE_LIMIT,
        };
      }
      return {
        kind: 'fragment',
        tag,
        rootSelector: `[${LITHONO_SCOPE_ATTR}="${tag}"]`,
        limitSelector: LITHONO_SCOPE_LIMIT,
      };
    }

    return null;
  }

  return null;
}

type StatementKind = 'preamble' | 'passthrough' | 'scoped';

interface TopLevelStatement {
  kind: StatementKind;
  leadingTrivia: string;
  body: string;
}

function skipWhitespaceAndComments(css: string, start: number): number {
  let i = start;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      i++;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function scanQuotedString(css: string, start: number): number {
  const quote = css[start]!;
  let i = start + 1;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i++;
  }
  return len;
}

function isIdentChar(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '-' ||
    ch === '_'
  );
}

function isUrlFunctionAt(css: string, start: number): boolean {
  if (start + 4 > css.length) return false;
  if (start > 0 && isIdentChar(css[start - 1]!)) return false;
  const prefix = css.slice(start, start + 3).toLowerCase();
  if (prefix !== 'url') return false;
  return css[start + 3] === '(';
}

function scanUnquotedUrl(css: string, parenIndex: number): number {
  let i = parenIndex + 1;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      // Quoted url(...); let the normal paren/string scanner handle it.
      return -1;
    }
    break;
  }
  while (i < len) {
    const ch = css[i]!;
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === ')') {
      return i + 1;
    }
    i++;
  }
  return len;
}

function findTopLevelOpenBrace(text: string): number {
  let i = 0;
  let paren = 0;
  let bracket = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i]!;
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(text, i);
      continue;
    }
    if (isUrlFunctionAt(text, i)) {
      const urlEnd = scanUnquotedUrl(text, i + 3);
      if (urlEnd !== -1) {
        i = urlEnd;
        continue;
      }
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '{' && paren === 0 && bracket === 0) return i;
    i++;
  }
  return -1;
}

function hasViewTransitionPseudo(selector: string): boolean {
  let i = 0;
  const len = selector.length;
  const needle = '::view-transition';
  while (i < len) {
    const ch = selector[i]!;
    if (ch === '/' && selector[i + 1] === '*') {
      const end = selector.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(selector, i);
      continue;
    }
    if (ch === '[') {
      i = scanAttributeBlock(selector, i);
      continue;
    }
    if (
      ch === ':' &&
      i + needle.length <= len &&
      selector.slice(i, i + needle.length).toLowerCase() === needle
    ) {
      const next = selector[i + needle.length] ?? '';
      if (!next || next === '-' || !isIdentChar(next)) return true;
    }
    i++;
  }
  return false;
}

function isViewTransitionSelectorRule(body: string): boolean {
  const openBrace = findTopLevelOpenBrace(body);
  if (openBrace === -1) return false;
  const selectorText = body.slice(0, openBrace);
  const parts = splitTopLevelCommas(selectorText)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => hasViewTransitionPseudo(part));
}

function classifyStatement(body: string): StatementKind {
  if (!body.startsWith('@')) {
    return isViewTransitionSelectorRule(body) ? 'passthrough' : 'scoped';
  }
  const match = /^@([A-Za-z_-][A-Za-z0-9_-]*)/.exec(body);
  if (!match) return 'scoped';
  const name = match[1]!.toLowerCase();
  if (PREAMBLE_AT_RULES.has(name)) return 'preamble';
  if (PASSTHROUGH_AT_RULES.has(name)) return 'passthrough';
  if (name === 'layer') {
    // Statement-form `@layer a, b;` has no top-level block `{ ... }`; block-form `@layer name { ... }` does.
    if (findTopLevelOpenBrace(body) === -1) return 'passthrough';
  }
  if (GROUPING_AT_RULES.has(name)) {
    const openBrace = findTopLevelOpenBrace(body);
    if (openBrace !== -1 && body.endsWith('}')) {
      const { statements } = splitTopLevelStatements(body.slice(openBrace + 1, -1));
      if (statements.length > 0 && statements.every((stmt) => stmt.kind === 'passthrough')) {
        return 'passthrough';
      }
    }
  }
  return 'scoped';
}

function splitTopLevelStatements(css: string): {
  statements: TopLevelStatement[];
  trailingTrivia: string;
} {
  const statements: TopLevelStatement[] = [];
  const len = css.length;
  let cursor = 0;

  while (cursor < len) {
    const stmtStart = skipWhitespaceAndComments(css, cursor);
    const leadingTrivia = css.slice(cursor, stmtStart);
    if (stmtStart >= len) {
      return { statements, trailingTrivia: leadingTrivia };
    }

    let i = stmtStart;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let stmtEnd = len;

    while (i < len) {
      const ch = css[i]!;
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        i = scanQuotedString(css, i);
        continue;
      }
      if (isUrlFunctionAt(css, i)) {
        const urlEnd = scanUnquotedUrl(css, i + 3);
        if (urlEnd !== -1) {
          i = urlEnd;
          continue;
        }
      }
      if (ch === '(') {
        parenDepth++;
        i++;
        continue;
      }
      if (ch === ')' && parenDepth > 0) {
        parenDepth--;
        i++;
        continue;
      }
      if (ch === '[') {
        bracketDepth++;
        i++;
        continue;
      }
      if (ch === ']' && bracketDepth > 0) {
        bracketDepth--;
        i++;
        continue;
      }
      if (parenDepth === 0 && bracketDepth === 0) {
        if (ch === '{') {
          braceDepth++;
          i++;
          continue;
        }
        if (ch === '}' && braceDepth > 0) {
          braceDepth--;
          i++;
          if (braceDepth === 0) {
            stmtEnd = i;
            break;
          }
          continue;
        }
        if (ch === ';' && braceDepth === 0) {
          stmtEnd = i + 1;
          break;
        }
      }
      i++;
    }

    const body = css.slice(stmtStart, stmtEnd);
    statements.push({
      kind: classifyStatement(body),
      leadingTrivia,
      body,
    });
    cursor = stmtEnd;
  }

  return { statements, trailingTrivia: '' };
}

function scanAttributeBlock(text: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  const len = text.length;
  while (i < len) {
    const ch = text[i]!;
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(text, i);
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return len;
}

const HOST_TAG_DISALLOWED_BEFORE = /[A-Za-z0-9_.\-#:*|]/;
const HOST_TAG_DISALLOWED_AFTER = /[A-Za-z0-9_-]/;

function rewriteHostTagInSelector(selectorText: string, hostTag: string): string {
  const tag = hostTag.toLowerCase();
  const len = selectorText.length;
  let out = '';
  let last = 0;
  let i = 0;

  while (i < len) {
    const ch = selectorText[i]!;
    if (ch === '/' && selectorText[i + 1] === '*') {
      const end = selectorText.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(selectorText, i);
      continue;
    }
    if (ch === '[') {
      i = scanAttributeBlock(selectorText, i);
      continue;
    }
    if (
      i + tag.length <= len &&
      selectorText.slice(i, i + tag.length).toLowerCase() === tag
    ) {
      const before = i > 0 ? selectorText[i - 1]! : '';
      const after = i + tag.length < len ? selectorText[i + tag.length]! : '';
      if (
        (!before || !HOST_TAG_DISALLOWED_BEFORE.test(before)) &&
        (!after || !HOST_TAG_DISALLOWED_AFTER.test(after))
      ) {
        out += `${selectorText.slice(last, i)}:where(:scope)`;
        i += tag.length;
        last = i;
        continue;
      }
    }
    i++;
  }

  if (last === 0) return selectorText;
  return out + selectorText.slice(last);
}

function splitTopLevelCommas(selectorText: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  let paren = 0;
  let bracket = 0;
  const len = selectorText.length;

  while (i < len) {
    const ch = selectorText[i]!;
    if (ch === '/' && selectorText[i + 1] === '*') {
      const end = selectorText.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(selectorText, i);
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(selectorText.slice(start, i));
      start = i + 1;
    }
    i++;
  }

  parts.push(selectorText.slice(start));
  return parts;
}

function findFirstTopLevelCombinator(selector: string): number {
  let i = 0;
  let paren = 0;
  let bracket = 0;
  const len = selector.length;

  while (i < len) {
    const ch = selector[i]!;
    if (ch === '/' && selector[i + 1] === '*') {
      const end = selector.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedString(selector, i);
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (
      paren === 0 &&
      bracket === 0 &&
      (ch === ' ' ||
        ch === '\t' ||
        ch === '\n' ||
        ch === '\r' ||
        ch === '\f' ||
        ch === '>' ||
        ch === '+' ||
        ch === '~')
    ) {
      return i;
    }
    i++;
  }

  return -1;
}

function expandFragmentRootSelectors(selectorText: string): string {
  const parts = splitTopLevelCommas(selectorText);
  return parts
    .map((part) => {
      const match = /^(\s*(?:\/\*[\s\S]*?\*\/\s*)*)([\s\S]*?)(\s*)$/.exec(part);
      const lead = match?.[1] ?? '';
      const trimmed = match?.[2] ?? '';
      const trail = match?.[3] ?? '';
      if (!trimmed || /:scope\b/i.test(trimmed) || trimmed.startsWith('&')) {
        return part;
      }

      const idx = findFirstTopLevelCombinator(trimmed);
      const head = idx === -1 ? trimmed : trimmed.slice(0, idx);
      const tail = idx === -1 ? '' : trimmed.slice(idx);

      let rootedHead: string;
      const first = head[0]!;
      if (first === '.' || first === '#' || first === '[' || first === ':') {
        rootedHead = `:where(:scope)${head}`;
      } else {
        const typeMatch = /^(?:\*|[A-Za-z_][A-Za-z0-9_-]*)/.exec(head);
        rootedHead = typeMatch
          ? `${typeMatch[0]}:where(:scope)${head.slice(typeMatch[0].length)}`
          : `:where(:scope)${head}`;
      }

      return `${lead}${rootedHead}${tail}, ${trimmed}${trail}`;
    })
    .join(',');
}

function rewriteScopedStatement(body: string, options: ScopeCssOptions): string {
  if (!options.hostTag && !options.includeRoot) return body;

  if (body.startsWith('@')) {
    const match = /^@([A-Za-z_-][A-Za-z0-9_-]*)/.exec(body);
    if (!match || !GROUPING_AT_RULES.has(match[1]!.toLowerCase())) return body;
    const openBrace = findTopLevelOpenBrace(body);
    if (openBrace === -1 || !body.endsWith('}')) return body;

    const inner = body.slice(openBrace + 1, -1);
    const { statements, trailingTrivia } = splitTopLevelStatements(inner);
    if (statements.length === 0) return body;

    const rebuilt =
      statements
        .map((stmt) => `${stmt.leadingTrivia}${rewriteScopedStatement(stmt.body, options)}`)
        .join('') + trailingTrivia;
    return `${body.slice(0, openBrace + 1)}${rebuilt}}`;
  }

  const openBrace = findTopLevelOpenBrace(body);
  if (openBrace === -1) return body;

  let selectorText = body.slice(0, openBrace);
  const ruleBody = body.slice(openBrace);

  if (options.hostTag) {
    selectorText = rewriteHostTagInSelector(selectorText, options.hostTag);
  }
  if (options.includeRoot) {
    selectorText = expandFragmentRootSelectors(selectorText);
  }

  return `${selectorText}${ruleBody}`;
}

function indentScopedChunk(text: string): string {
  const trimmed = text.replace(/^\n+|\n+$/g, '');
  if (!trimmed) return '';
  return trimmed
    .split('\n')
    .map((line) => (line.length > 0 ? `  ${line}` : line))
    .join('\n');
}

export function scopeCss(
  css: string,
  rootSelector: string,
  limitSelector = LITHONO_SCOPE_LIMIT,
  options: ScopeCssOptions = {}
): { code: string; changed: boolean } {
  const { statements, trailingTrivia } = splitTopLevelStatements(css);
  if (!statements.some((stmt) => stmt.kind === 'scoped')) {
    return { code: css, changed: false };
  }

  const preamble: string[] = [];
  const rest: TopLevelStatement[] = [];
  for (const stmt of statements) {
    if (stmt.kind === 'preamble') {
      preamble.push(`${stmt.leadingTrivia}${stmt.body}`);
    } else {
      rest.push(stmt);
    }
  }

  const outputParts: string[] = [];
  if (preamble.length > 0) {
    outputParts.push(preamble.join('').replace(/^\n+/, '').replace(/\n+$/, ''));
  }

  let scopedBuffer: TopLevelStatement[] = [];
  const flushScoped = () => {
    if (scopedBuffer.length === 0) return;
    const inner = scopedBuffer
      .map((stmt, index) => {
        const trivia = index === 0 ? stmt.leadingTrivia.replace(/^\s*\n/, '') : stmt.leadingTrivia;
        return `${trivia}${rewriteScopedStatement(stmt.body, options)}`;
      })
      .join('');
    const indented = indentScopedChunk(inner);
    outputParts.push(`@scope (${rootSelector}) to (${limitSelector}) {\n${indented}\n}`);
    scopedBuffer = [];
  };

  for (const stmt of rest) {
    if (stmt.kind === 'scoped') {
      scopedBuffer.push(stmt);
    } else {
      flushScoped();
      const raw = `${stmt.leadingTrivia}${stmt.body}`.replace(/^\n+/, '').replace(/\n+$/, '');
      if (raw) outputParts.push(raw);
    }
  }
  flushScoped();

  const joined = outputParts.filter(Boolean).join('\n\n');
  const trailing = trailingTrivia.trim() ? trailingTrivia : css.endsWith('\n') ? '\n' : '';
  return {
    code: `${joined}${trailing}`,
    changed: true,
  };
}

export function scopeCssForTarget(
  css: string,
  target: CssScopeTarget
): { code: string; changed: boolean } {
  return scopeCss(css, target.rootSelector, target.limitSelector, {
    hostTag: target.kind === 'fragment' ? undefined : target.tag,
    includeRoot: target.kind === 'fragment',
  });
}
