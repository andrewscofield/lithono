import type { LithonoData } from '../types.ts';
import { registerSsrDataReader } from '../client/data.ts';

interface AsyncStore<T> {
  getStore(): T | undefined;
  run<R>(store: T, callback: () => R): R;
}

function createSsrStore(): AsyncStore<Partial<LithonoData>> {
  const getBuiltin = (
    globalThis as {
      process?: {
        getBuiltinModule?: (id: string) => {
          AsyncLocalStorage?: new <T>() => AsyncStore<T>;
        } | undefined;
      };
    }
  ).process?.getBuiltinModule;
  const Als =
    getBuiltin?.('node:async_hooks')?.AsyncLocalStorage ??
    (globalThis as { AsyncLocalStorage?: new <T>() => AsyncStore<T> }).AsyncLocalStorage;
  if (Als) {
    return new Als<Partial<LithonoData>>();
  }
  const stack: Array<Partial<LithonoData>> = [];
  let warnedConcurrency = false;
  return {
    getStore: () => stack.at(-1),
    run<R>(data: Partial<LithonoData>, fn: () => R): R {
      if (stack.length > 0 && !warnedConcurrency) {
        warnedConcurrency = true;
        console.warn(
          'Lithono: AsyncLocalStorage is unavailable in this runtime; concurrent async SSR requests cannot isolate per-request data. Enable nodejs_als / nodejs_compat.'
        );
      }
      stack.push(data);
      const cleanup = () => {
        const idx = stack.lastIndexOf(data);
        if (idx !== -1) stack.splice(idx, 1);
      };
      try {
        const result = fn();
        if (result && typeof (result as unknown as Promise<unknown>).then === 'function') {
          return (result as unknown as Promise<unknown>).finally(cleanup) as unknown as R;
        }
        cleanup();
        return result;
      } catch (error) {
        cleanup();
        throw error;
      }
    },
  };
}

const store = createSsrStore();

registerSsrDataReader(() => store.getStore());

export function runWithSsrData<T>(data: Partial<LithonoData>, fn: () => Promise<T>): Promise<T> {
  return store.run(data, fn);
}

/** JSON contract: undefined object fields are omitted; missing/array values are null.
 * Rich instances, cycles, non-finite numbers and bigint must be projected explicitly.
 * Normalize before SSR so SSR never renders a value different from boot/refresh JSON.
 */
export function jsonData<T>(value: T, label = 'state'): T {
  if (value === undefined || value === null) return null as T;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    throw new Error(`Lithono: ${label} must be JSON data`);
  }
  if (Array.isArray(value) && value.length === 0) return [] as T;
  const ancestors = new Set<object>();
  function visit(input: unknown, path: string): unknown {
    if (input === undefined || input === null) return null;
    if (typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (typeof input !== 'object') throw new Error(`Lithono: ${path} must be JSON data`);
    if (ancestors.has(input)) throw new Error(`Lithono: ${path} contains a cycle`);
    if (!Array.isArray(input) && Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) {
      throw new Error(`Lithono: ${path} must be a plain JSON object`);
    }
    ancestors.add(input);
    const result = Array.isArray(input)
      ? Array.from(input, (item, index) => visit(item, `${path}[${index}]`))
      : Object.fromEntries(Object.entries(input).filter(([, item]) => item !== undefined).map(([key, item]) => [key, visit(item, `${path}.${key}`)]));
    ancestors.delete(input);
    return result;
  }
  return visit(value, label) as T;
}
