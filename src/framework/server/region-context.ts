// Native deliveries arrive after the shell. Recreate the HTML parser context for
// content such as table rows so it is readable there and can later be moved intact.
const SVG_NS = 'http://www.w3.org/2000/svg';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
const HTML_NS = 'http://www.w3.org/1999/xhtml';

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function carrierFor(tag: string, namespace: string): string[] | undefined {
  if (namespace === SVG_NS) {
    return ['foreignobject', 'desc', 'title'].includes(tag)
      ? ['svg', tag === 'foreignobject' ? 'foreignObject' : tag]
      : ['svg'];
  }
  if (namespace === MATH_NS) return ['math'];
  switch (tag) {
    case 'thead':
    case 'tbody':
    case 'tfoot':
    case 'colgroup':
      return ['table', tag];
    case 'tr':
      return ['table', 'tbody', 'tr'];
    case 'optgroup':
      return ['select', 'optgroup'];
    case 'table':
    case 'select':
    case 'ul':
    case 'ol':
    case 'dl':
    case 'menu':
      return [tag];
  }
  return undefined;
}

const CARRIER_TAG_RE =
  /<(?:table|thead|tbody|tfoot|colgroup|tr|select|optgroup|ul|ol|dl|menu|svg|math)\b/i;

const DATA_REGION_ATTR_RE =
  /(?:^|\s)data-lithono-region\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<>`]+))/i;

function decodeBasicEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

function findTagEnd(html: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

export function deliveryContexts(shellBody: string): Map<string, string[]> {
  const contexts = new Map<string, string[]>();
  if (!shellBody.includes('data-lithono-region') || !CARRIER_TAG_RE.test(shellBody)) {
    return contexts;
  }

  const nsStack: Array<{ tag: string; ns: string }> = [];
  let i = 0;
  const len = shellBody.length;

  while (i < len) {
    const lt = shellBody.indexOf('<', i);
    if (lt === -1) break;

    if (shellBody.startsWith('<!--', lt)) {
      const endComment = shellBody.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    const next = shellBody[lt + 1];
    if (!next || next === '!' || next === '?') {
      const gt = shellBody.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    if (next === '/') {
      const gt = shellBody.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeTag = shellBody
        .slice(lt + 2, gt)
        .trim()
        .toLowerCase();
      for (let s = nsStack.length - 1; s >= 0; s--) {
        if (nsStack[s]!.tag === closeTag) {
          nsStack.length = s;
          break;
        }
      }
      i = gt + 1;
      continue;
    }

    const gt = findTagEnd(shellBody, lt + 1);
    if (gt === -1) break;

    const rawTag = shellBody.slice(lt + 1, gt);
    const selfClosing = rawTag.endsWith('/');
    const content = selfClosing ? rawTag.slice(0, -1) : rawTag;
    const match = /^([A-Za-z][A-Za-z0-9:-]*)/.exec(content);
    if (!match) {
      i = gt + 1;
      continue;
    }

    const tagName = match[1]!.toLowerCase();
    const attrs = content.slice(match[0].length);
    const parentEntry = nsStack.at(-1);
    const parentNs =
      parentEntry?.ns === SVG_NS && parentEntry.tag === 'foreignobject'
        ? HTML_NS
        : (parentEntry?.ns ?? HTML_NS);
    const currentNs = tagName === 'svg' ? SVG_NS : tagName === 'math' ? MATH_NS : parentNs;

    if (attrs.includes('data-lithono-region')) {
      const attrMatch = DATA_REGION_ATTR_RE.exec(attrs);
      const rawName = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
      if (rawName) {
        const name = decodeBasicEntities(rawName);
        const carrier = carrierFor(tagName, currentNs);
        if (carrier) contexts.set(name, carrier);
      }
    }

    const isVoid = currentNs === HTML_NS && VOID_HTML_TAGS.has(tagName);
    if (!selfClosing && !isVoid) {
      nsStack.push({ tag: tagName, ns: currentNs });
    }

    if (
      currentNs === HTML_NS &&
      (tagName === 'script' || tagName === 'style' || tagName === 'textarea')
    ) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
      closeRe.lastIndex = gt + 1;
      const closeMatch = closeRe.exec(shellBody);
      nsStack.pop();
      i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    i = gt + 1;
  }

  return contexts;
}
