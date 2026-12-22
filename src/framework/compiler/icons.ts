import { existsSync } from 'node:fs';
import { join } from 'node:path';
import MagicString from 'magic-string';
import { parseFragment } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];

const DISALLOWED_SVG_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed']);
const UNSAFE_HREF_RE = /^\s*(?:javascript|vbscript|data\s*:\s*text\/html):?/i;

function sanitizeSvgDescendants(nodes: ChildNode[], ms: MagicString): void {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    const loc = node.sourceCodeLocation;
    if (DISALLOWED_SVG_TAGS.has(node.nodeName.toLowerCase())) {
      if (loc) ms.overwrite(loc.startOffset, loc.endOffset, '');
      continue;
    }
    if (loc?.attrs) {
      for (const attr of node.attrs) {
        const lower = attr.name.toLowerCase();
        const unsafeAttr =
          lower.startsWith('on') ||
          ((lower === 'href' || lower === 'xlink:href') && UNSAFE_HREF_RE.test(attr.value));
        if (unsafeAttr) {
          const attrLoc = loc.attrs[attr.name] ?? loc.attrs[lower];
          if (attrLoc) ms.overwrite(attrLoc.startOffset, attrLoc.endOffset, '');
        }
      }
    }
    if (node.childNodes?.length) {
      sanitizeSvgDescendants(node.childNodes, ms);
    }
  }
}

export const ICON_VIRTUAL_PREFIX = 'virtual:lithono-icon/';
export const RESOLVED_ICON_PREFIX = '\0lithono-icon:';

const ICON_NAME_RE = /^[a-z0-9][a-z0-9/_-]*$/i;

const OVERRIDE_ATTRS = new Set([
  'class',
  'width',
  'height',
  'style',
  'id',
  'title',
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-hidden',
]);

function isElement(node: ChildNode): node is Element {
  return (
    node.nodeName !== '#text' && node.nodeName !== '#comment' && node.nodeName !== '#documentType'
  );
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeTemplateBody(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');
}

export function validateIconName(name: string): void {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Lithono: <lithono-icon> requires a static name="..." attribute');
  }
  if (trimmed.includes('${')) {
    throw new Error(
      'Lithono: <lithono-icon name> must be a static icon name, not a dynamic expression. Use a conditional Lit template expression around static <lithono-icon> tags instead.'
    );
  }
  if (trimmed.includes('..') || !ICON_NAME_RE.test(trimmed)) {
    throw new Error(
      `Lithono: invalid <lithono-icon name="${name}">; use a relative icon name such as "search" or "nav/home"`
    );
  }
}

export function resolveIconPath(root: string, name: string): string {
  validateIconName(name);
  const clean = name.trim();
  const file = join(root, 'src/assets/icons', `${clean}.svg`);
  if (!existsSync(file)) {
    throw new Error(`Lithono: icon "${clean}" not found at src/assets/icons/${clean}.svg`);
  }
  return file;
}

export function compileIconModule(svgSource: string, name: string): string {
  const cleaned = svgSource
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .trim();

  const fragment = parseFragment(cleaned, { sourceCodeLocationInfo: true });
  const svgEl = fragment.childNodes.find(
    (node): node is Element => isElement(node) && node.nodeName === 'svg'
  );
  const loc = svgEl?.sourceCodeLocation;
  if (!svgEl || !loc?.startTag || !loc?.endTag) {
    throw new Error(`Lithono: icon "${name}" does not contain a valid <svg> root element`);
  }

  const ms = new MagicString(cleaned);
  sanitizeSvgDescendants(svgEl.childNodes, ms);
  const inner = ms.slice(loc.startTag.endOffset, loc.endTag.startOffset).trim();
  const escapedInner = escapeTemplateBody(inner);

  const sourceValues = new Map<string, string>();
  const staticAttrs: string[] = [];
  let hasFill = false;
  let hasStroke = false;

  for (const attr of svgEl.attrs) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith('on')) continue;
    if (lower === 'fill') hasFill = true;
    if (lower === 'stroke') hasStroke = true;
    if (OVERRIDE_ATTRS.has(lower)) {
      sourceValues.set(lower, attr.value);
      continue;
    }
    staticAttrs.push(`${attr.name}="${escapeAttr(attr.value)}"`);
  }

  if (!hasFill && !hasStroke) {
    staticAttrs.push('fill="currentColor"');
  }

  const staticAttrPrefix = staticAttrs.length ? ` ${staticAttrs.join(' ')}` : '';
  const litOrUndef = (key: string): string =>
    sourceValues.has(key) ? JSON.stringify(sourceValues.get(key)) : 'undefined';

  return `import { html, svg } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';

const body = svg\`${escapedInner}\`;

export default function icon(props = {}) {
  const cls = [${litOrUndef('class')}, 'lithono-icon', props.class].filter(Boolean).join(' ');
  const safeColor = typeof props.color === 'string' && !/[;{}\\r\\n\\\\]/.test(props.color) ? props.color.trim() : '';
  const colorStyle = safeColor ? \`color: \${safeColor};\` : '';
  const style = [colorStyle, ${litOrUndef('style')}, props.style].filter(Boolean).join(' ') || undefined;
  const ariaLabel = props.ariaLabel ?? ${litOrUndef('aria-label')};
  const ariaLabelledby = props.ariaLabelledby ?? ${litOrUndef('aria-labelledby')};
  const role = props.role ?? ${litOrUndef('role')};
  const isDecorative = !ariaLabel && !ariaLabelledby && role !== 'img';
  const ariaHidden = props.ariaHidden ?? ${litOrUndef('aria-hidden')} ?? (isDecorative ? 'true' : undefined);
  return html\`<svg${staticAttrPrefix} class=\${cls} ?hidden=\${Boolean(props.hidden)} width=\${ifDefined(props.width ?? props.size ?? ${litOrUndef('width')})} height=\${ifDefined(props.height ?? props.size ?? ${litOrUndef('height')})} style=\${ifDefined(style)} role=\${ifDefined(role)} aria-label=\${ifDefined(ariaLabel)} aria-labelledby=\${ifDefined(ariaLabelledby)} aria-hidden=\${ifDefined(ariaHidden)} id=\${ifDefined(props.id ?? ${litOrUndef('id')})} title=\${ifDefined(props.title ?? ${litOrUndef('title')})}>\${body}</svg>\`;
}
`;
}
