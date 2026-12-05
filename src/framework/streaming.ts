/** A producer is opened only after the route has committed its status and shell. */
export interface StreamSource<T> {
  readonly kind: symbol;
  open(signal: AbortSignal): AsyncIterable<T>;
}

const sourceKind = Symbol.for('lithono.stream-source');

export function streamValues<T>(
  source: AsyncIterable<T> | ((signal: AbortSignal) => AsyncIterable<T>)
): StreamSource<T> {
  return { kind: sourceKind, open: typeof source === 'function' ? source : () => source };
}

export function defer<T>(
  work: Promise<T> | ((signal: AbortSignal) => T | Promise<T>)
): StreamSource<T> {
  // A loader can start an eager promise before another loader finishes.
  if (typeof work !== 'function') void work.catch(() => {});
  return streamValues(async function* (signal) {
    yield await (typeof work === 'function' ? work(signal) : work);
  });
}

export function isStreamSource(value: unknown): value is StreamSource<unknown> {
  return !!value && (value as StreamSource<unknown>).kind === sourceKind;
}

export interface StreamRegion<T> {
  render?: (value: T) => unknown;
  error?: () => unknown;
}

export function htmlRegion<T>(
  render: (value: T) => unknown,
  error?: () => unknown
): StreamRegion<T> {
  return { render, error };
}

export function valueRegion<T>(error?: () => unknown): StreamRegion<T> {
  return { error };
}

export type RegionFrame =
  | { region: string; type: 'html' | 'error'; html: string }
  | { region: string; type: 'value'; value: unknown }
  | { region: string; type: 'done' };

export const streamMediaType = 'application/vnd.lithono.stream+ndjson';
