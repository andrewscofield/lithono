import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';

// Native deliveries arrive after the shell. Recreate the HTML parser context for
// content such as table rows so it is readable there and can later be moved intact.
function carrierFor(tag: string, namespace: string): string[] | undefined {
  if (namespace === 'http://www.w3.org/2000/svg') {
    return ['foreignObject', 'desc', 'title'].includes(tag) ? ['svg', tag] : ['svg'];
  }
  if (namespace === 'http://www.w3.org/1998/Math/MathML') return ['math'];
  switch (tag) {
    case 'thead': case 'tbody': case 'tfoot': case 'colgroup': return ['table', tag];
    case 'tr': return ['table', 'tbody', 'tr'];
    case 'optgroup': return ['select', 'optgroup'];
    case 'table': case 'select': case 'ul': case 'ol': case 'dl': case 'menu': return [tag];
  }
}

const CARRIER_TAG_RE =
  /<(?:table|thead|tbody|tfoot|colgroup|tr|select|optgroup|ul|ol|dl|menu|svg|math)\b/i;

export function deliveryContexts(shellBody: string) {
  const contexts = new Map<string, string[]>();
  if (!shellBody.includes('data-lithono-region') || !CARRIER_TAG_RE.test(shellBody)) {
    return contexts;
  }
  function visit(node: DefaultTreeAdapterMap['childNode']) {
    if (!('tagName' in node)) return;
    const name = node.attrs.find(attr => attr.name === 'data-lithono-region')?.value;
    if (name) {
      const tags = carrierFor(node.tagName, node.namespaceURI);
      if (tags) contexts.set(name, tags);
    }
    for (const child of node.childNodes) visit(child);
  }
  for (const child of parseFragment(shellBody).childNodes) visit(child);
  return contexts;
}
