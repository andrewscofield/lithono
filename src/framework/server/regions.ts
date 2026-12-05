import { html } from 'lit';
import {
  isStreamSource,
  type RegionFrame,
  type StreamRegion,
  type StreamSource,
} from '../streaming.ts';
import { renderPageTemplate } from './render.ts';
import { jsonData } from './ssr-data.ts';

export interface RegionJob {
  name: string;
  source: StreamSource<unknown>;
  view: StreamRegion<unknown>;
}

export function extractRegions(
  data: unknown,
  regions: Record<string, StreamRegion<never>> = {},
  jobs: RegionJob[]
) {
  if (!data || Object.getPrototypeOf(data) !== Object.prototype) return data;
  const fields = Object.entries(data).filter(([name, value]) => {
    if (!isStreamSource(value)) return true;
    if (!Object.hasOwn(regions, name))
      throw new Error(`Lithono: missing region for loader field ${name}`);
    jobs.push({ name, source: value, view: regions[name] as StreamRegion<unknown> });
    return false;
  });
  return Object.fromEntries(fields);
}

async function markup(template: unknown) {
  return (await renderPageTemplate(template)).chunks.join('');
}

/** At most one outstanding read or ready frame per independent producer. */
export function regionFrames(jobs: RegionJob[], requestSignal: AbortSignal, render = markup) {
  const cancellation = new AbortController();
  const signal = AbortSignal.any([cancellation.signal, requestSignal]);
  const iterators = new Set<AsyncIterator<unknown>>();
  const ready: RegionFrame[] = [];
  const active = new Map<string, () => Promise<void>>();
  let wake: (() => void) | undefined;
  function stop() {
    for (const iterator of iterators) {
      void Promise.resolve()
        .then(() => iterator.return?.())
        .catch(() => {});
    }
    iterators.clear();
    wake?.();
  }
  async function* read() {
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (const { name: region, source, view } of jobs) {
        let iterator: AsyncIterator<unknown> | undefined;
        async function pull() {
          let frame: RegionFrame;
          try {
            if (!iterator) {
              iterator = source.open(signal)[Symbol.asyncIterator]();
              iterators.add(iterator);
            }
            const next = await iterator.next();
            if (signal.aborted) return;
            if (next.done) {
              frame = { region, type: 'done' };
              iterators.delete(iterator);
            } else if (view.render) {
              frame = { region, type: 'html', html: await render(view.render(next.value)) };
            } else {
              frame = { region, type: 'value', value: jsonData(next.value, region) };
            }
          } catch {
            const fallback = html`
              <p role="alert">This section could not be loaded.</p>
            `;
            let message: string;
            try {
              message = await render(view.error?.() ?? fallback);
            } catch {
              message = await markup(fallback);
            }
            frame = { region, type: 'error', html: message };
            if (iterator) {
              iterators.delete(iterator);
              void Promise.resolve()
                .then(() => iterator?.return?.())
                .catch(() => {});
            }
          }
          if (!signal.aborted) {
            ready.push(frame);
            wake?.();
          }
        }
        active.set(region, pull);
        if (!signal.aborted) void pull();
      }
      while (active.size && !signal.aborted) {
        if (!ready.length)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        wake = undefined;
        const frame = ready.shift();
        if (!frame || signal.aborted) break;
        yield frame;
        if (frame.type === 'done' || frame.type === 'error') active.delete(frame.region);
        else if (!signal.aborted) void active.get(frame.region)!();
      }
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
    }
  }
  return { frames: read(), cancel: () => cancellation.abort() };
}
