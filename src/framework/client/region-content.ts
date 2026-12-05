// One pair per region keeps incoming batches ordered and leaves app-owned siblings in place.
const boundaries = new WeakMap<Element, { start: Comment; end: Comment }>();

export function regionEndAt(node: Comment): Comment | undefined {
  const range = node.parentElement && boundaries.get(node.parentElement);
  return range?.start === node ? range.end : undefined;
}

export function clearRegionContent(target: Element) {
  const bounds = boundaries.get(target);
  if (bounds?.start.parentNode !== target || bounds.end.parentNode !== target) return;
  const range = target.ownerDocument.createRange();
  range.setStartAfter(bounds.start);
  range.setEndBefore(bounds.end);
  range.deleteContents();
}

function parseRegionHTML(target: Element, markup: string) {
  // Use the destination's parsing context (e.g. tbody), including declarative shadow roots.
  // Custom element hosts accept ordinary flow content and need no second constructor call.
  const doc = target.ownerDocument;
  const tag = target.namespaceURI === 'http://www.w3.org/1999/xhtml' && target.localName.includes('-')
    ? 'div' : target.localName;
  const context = doc.createElementNS(target.namespaceURI, tag);
  if (context.setHTMLUnsafe) context.setHTMLUnsafe(markup);
  else context.innerHTML = markup;
  const fragment = doc.createDocumentFragment();
  while (context.firstChild) fragment.append(context.firstChild);
  return fragment;
}

export function insertRegionContent(target: Element, markup: string, nodes?: DocumentFragment) {
  const doc = target.ownerDocument;
  let bounds = boundaries.get(target);
  if (bounds?.start.parentNode !== target || bounds.end.parentNode !== target) {
    bounds = { start: doc.createComment('lithono-region'), end: doc.createComment('/lithono-region') };
    boundaries.set(target, bounds);
    target.append(bounds.start, bounds.end);
  }
  const fragment = nodes ?? parseRegionHTML(target, markup);
  const roots = Array.from(fragment.children);
  for (const root of roots) {
    if (root.matches('template[data-lithono-modules]')) root.remove();
    else if (root.matches('link[data-lithono-region-style]')) {
      const href = root.getAttribute('href')!;
      if (doc.head.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`)) root.remove();
      else doc.head.append(root);
    }
  }
  if (target.hasAttribute('data-lithono-batch-wrapper')) {
    const batch = doc.createElement('div');
    batch.setAttribute('data-lithono-batch', '');
    batch.append(fragment);
    bounds.end.before(batch);
  } else {
    bounds.end.before(fragment);
  }
  return roots;
}
