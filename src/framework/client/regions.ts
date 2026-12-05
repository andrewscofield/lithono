import type { RegionFrame } from '../streaming.ts';
import { streamMediaType } from '../streaming.ts';
import { clearRegionContent, insertRegionContent } from './region-content.ts';

interface ValueListener {
  value(value: unknown): void;
  reset?(): void;
}
const listeners = new WeakMap<Element, ValueListener>();
const queues = new WeakMap<Element, unknown[]>();

/** Register the owner of a value region. Values received before upgrade drain in yield order. */
export function subscribeValues<T>(
  region: Element,
  value: (item: T) => void,
  reset?: () => void
): () => void {
  const listener = { value, reset };
  listeners.set(region, listener as ValueListener);
  const queued = queues.get(region) ?? [];
  queues.delete(region);
  for (const item of queued) value(item as T);
  if (queued.length)
    region.querySelector(':scope > [data-lithono-placeholder]')?.setAttribute('hidden', '');
  return () => {
    if (listeners.get(region) === listener) listeners.delete(region);
  };
}

export function appendRegion(id: string, frame: RegionFrame, nodes?: DocumentFragment) {
  const target = document.querySelector<HTMLElement>(
    `[data-lithono-page] [data-lithono-region="${CSS.escape(frame.region)}"]`
  );
  if (!target) return;
  if (target.dataset.streamId !== id) {
    clearRegionContent(target);
    queues.delete(target);
    listeners.get(target)?.reset?.();
    target.dataset.streamId = id;
  }
  const roots = frame.type === 'html' || frame.type === 'error'
    ? insertRegionContent(target, frame.html, nodes) : undefined;
  if (frame.type === 'value') {
    const listener = listeners.get(target);
    if (listener) listener.value(frame.value);
    else {
      const queue = queues.get(target) ?? [];
      queue.push(frame.value);
      queues.set(target, queue);
    }
  }
  if (!queues.has(target)) {
    target.querySelector(':scope > [data-lithono-placeholder]')?.setAttribute('hidden', '');
  }
  target.dataset.streamStatus =
    frame.type === 'done' || frame.type === 'error' ? frame.type : 'loading';
  target.dispatchEvent(
    new CustomEvent('lithono:region', { bubbles: true, detail: { type: frame.type, roots } })
  );
}

export function observeDocumentFrames(current: (id: string) => boolean) {
  function receive(marker: Element) {
    const el = marker.previousElementSibling as HTMLElement | null;
    if (!el?.hasAttribute('data-lithono-delivery')) return;
    const { lithonoDelivery: id, region, kind } = el.dataset;
    if (id && region && current(id)) {
      if (kind === 'value')
        appendRegion(id, { region, type: kind, value: JSON.parse(el.textContent!) });
      if (kind === 'done') appendRegion(id, { region, type: kind });
      if (kind === 'html' || kind === 'error') {
        const nodes = document.createDocumentFragment();
        while (el.firstChild) nodes.append(el.firstChild);
        if (el.hasAttribute('data-lithono-context')) {
          const content = nodes.querySelector('[data-lithono-delivery-content]');
          if (content) {
            let carrier = content;
            while (carrier.parentElement) carrier = carrier.parentElement;
            const children = document.createDocumentFragment();
            while (content.firstChild) children.append(content.firstChild);
            carrier.replaceWith(children);
          }
        }
        appendRegion(id, { region, type: kind, html: '' }, nodes);
      }
    }
    el.remove();
    marker.remove();
  }
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node instanceof Element && node.matches('template[data-lithono-received]'))
          receive(node);
      }
  });
  observer.observe(document, { subtree: true, childList: true });
  document.querySelectorAll('template[data-lithono-received]').forEach(receive);
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true });
  else observer.disconnect();
}

export function isStreamResponse(response: Response) {
  return response.headers.get('Content-Type')?.includes(streamMediaType);
}

/** Read one line at a time, keeping only an unfinished frame and one network chunk. */
export async function* readFrames(
  response: Response,
  signal?: AbortSignal
): AsyncGenerator<
  RegionFrame | { shell: string } | { state: import('./data.ts').RevalidatePayload }
> {
  const reader = response.body!.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      const chunk = decoder.decode(value, { stream: !done });
      let start = 0;
      for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', start)) {
        yield JSON.parse(buffer + chunk.slice(start, end));
        buffer = '';
        start = end + 1;
      }
      buffer += chunk.slice(start);
      if (done) break;
    }
    if (buffer) throw new Error('Incomplete Lithono stream frame');
  } finally {
    signal?.removeEventListener('abort', cancel);
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
