import { getActions, revalidateUrlState } from './data.ts';
import { navigate } from './router.ts';

const UI_CHANGE_EVENTS = ['valuechange', 'checkedchange', 'openchange', 'itemselect'] as const;

function extractEventDetailValue(detail: unknown, target: HTMLElement): unknown {
  if (detail && typeof detail === 'object') {
    const rec = detail as Record<string, unknown>;
    if ('value' in rec) return rec.value;
    if ('checked' in rec) return rec.checked;
    if ('open' in rec) return rec.open;
  }
  const el = target as HTMLElement & { value?: unknown; checked?: unknown; open?: unknown };
  if ('value' in el && el.value !== undefined) return el.value;
  if ('checked' in el && el.checked !== undefined) return el.checked;
  if ('open' in el && el.open !== undefined) return el.open;
  return undefined;
}

function toCamelCase(kebab: string): string {
  return kebab.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

/**
 * Attaches capture-phase listeners to a `LithonoPage` or `LithonoLayout` host so any
 * `@ui-sdk/web` element or `UiPrimitiveController` host inside the route template can
 * declaratively synchronize URL search params (`data-url-param`) or invoke route actions
 * (`data-action`).
 */
export function attachUiDeclarativeBridge(
  host: HTMLElement & {
    actionMap?: Record<string, (...args: never[]) => Promise<unknown>>;
  }
): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const handleEvent = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (!target.hasAttribute('data-url-param') && !target.hasAttribute('data-action')) return;

    const nearestOwner = target.closest('[data-lithono-page], [data-lithono-layout]');
    if (nearestOwner && nearestOwner !== host) return;

    const detail = (event as CustomEvent<unknown>).detail;
    const value = extractEventDetailValue(detail, target);

    const urlParam = target.getAttribute('data-url-param')?.trim();
    if (urlParam) {
      const nextUrl = new URL(window.location.href);
      if (value == null || value === '' || value === false) {
        nextUrl.searchParams.delete(urlParam);
      } else {
        nextUrl.searchParams.set(urlParam, String(value));
      }

      const effect =
        target.getAttribute('data-url-effect')?.trim() ||
        (target.hasAttribute('data-url-revalidate') ? 'revalidate' : 'local');
      const historyMode =
        target.getAttribute('data-url-history')?.trim() === 'push' ? 'push' : 'replace';

      if (effect === 'navigate') {
        void navigate(nextUrl.href);
      } else {
        if (nextUrl.href !== window.location.href) {
          if (historyMode === 'push') {
            window.history.pushState(window.history.state, '', nextUrl.href);
          } else {
            window.history.replaceState(window.history.state, '', nextUrl.href);
          }
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
        if (effect === 'revalidate') {
          const controller = new AbortController();
          void revalidateUrlState({
            href: nextUrl.href,
            signal: controller.signal,
            isCurrent: () => window.location.href === nextUrl.href,
          })
            .then((commit) => commit())
            .catch((error) => {
              target.dispatchEvent(
                new CustomEvent('lithono:ui-revalidate-error', {
                  detail: { param: urlParam, value, error },
                  bubbles: true,
                  composed: true,
                })
              );
            });
        }
      }
    }

    const actionName = target.getAttribute('data-action')?.trim();
    if (actionName) {
      const pageHost = (
        host.hasAttribute('data-lithono-page')
          ? host
          : (host.querySelector('[data-lithono-page]') ?? host.closest('[data-lithono-page]'))
      ) as
        | (HTMLElement & { actionMap?: Record<string, (...args: never[]) => Promise<unknown>> })
        | null;
      const pageMap = pageHost?.actionMap;
      const hostMap = host.actionMap;
      const fallbackActions =
        !pageMap && !hostMap ? (getActions() as Record<string, unknown>) : undefined;
      const actionFn = ((pageMap && Object.hasOwn(pageMap, actionName)
        ? pageMap[actionName]
        : undefined) ??
        (hostMap && Object.hasOwn(hostMap, actionName) ? hostMap[actionName] : undefined) ??
        (fallbackActions && Object.hasOwn(fallbackActions, actionName)
          ? fallbackActions[actionName]
          : undefined)) as ((payload?: unknown) => Promise<unknown>) | undefined;
      if (typeof actionFn !== 'function') return;

      const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
      const payload: Record<string, unknown> = Object.create(null);
      for (const attr of Array.from(target.attributes)) {
        if (attr.name.startsWith('data-payload-') && attr.name.length > 'data-payload-'.length) {
          const key = toCamelCase(attr.name.slice('data-payload-'.length));
          if (!FORBIDDEN_KEYS.has(key)) payload[key] = attr.value;
        }
      }
      const fieldName =
        target.getAttribute('name') || target.getAttribute('data-action-field') || 'value';
      if (!FORBIDDEN_KEYS.has(fieldName)) payload[fieldName] = value;

      void Promise.resolve(actionFn(payload))
        .then((result) => {
          target.dispatchEvent(
            new CustomEvent('lithono:ui-action', {
              detail: { action: actionName, payload, result },
              bubbles: true,
              composed: true,
            })
          );
        })
        .catch((error) => {
          target.dispatchEvent(
            new CustomEvent('lithono:ui-action-error', {
              detail: { action: actionName, payload, error },
              bubbles: true,
              composed: true,
            })
          );
        });
    }
  };

  for (const type of UI_CHANGE_EVENTS) {
    host.addEventListener(type, handleEvent, { capture: true });
  }

  return () => {
    for (const type of UI_CHANGE_EVENTS) {
      host.removeEventListener(type, handleEvent, { capture: true });
    }
  };
}
