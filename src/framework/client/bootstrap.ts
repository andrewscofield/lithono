import '@lit-labs/ssr-client/lit-element-hydrate-support.js';
import { elementModules } from 'virtual:lithono-elements';
import { attachContextRoot, hasContextRoot } from './context.ts';
import {
  getActions,
  getLithonoData,
  currentStateRequest,
  isStateRequestCurrent,
  stateSignal,
} from './data.ts';
import { observeMappedElements } from './late-elements.ts';
import { startRouter } from './router.ts';
import { observeDocumentFrames } from './regions.ts';
import type { LithonoData } from '../types.ts';

type BootHost = Element & { applyBootData?: () => void; updateComplete?: Promise<unknown> };
type BindSpec = string | { p: string; d: unknown };

function ensureContextRoot(): void {
  if (!hasContextRoot()) {
    attachContextRoot();
  }
}

function resolvePathFromObject(source: unknown, segments: string[]): unknown {
  let cursor: unknown = source;
  for (const seg of segments) {
    if (cursor == null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

function resolveIslandBindSpec(el: Element, spec: BindSpec, boot: LithonoData): unknown {
  const path = typeof spec === 'string' ? spec : spec.p;
  const hasFallback = typeof spec === 'object' && spec !== null && 'd' in spec;
  const parts = path.split('.');
  const root = parts[0];
  let value: unknown;

  if (root === 'data') {
    value = resolvePathFromObject(boot.data, parts.slice(1));
  } else if (root === 'params') {
    value = resolvePathFromObject(boot.params, parts.slice(1));
  } else if (root === 'actions') {
    value = resolvePathFromObject(getActions(), parts.slice(1));
  } else if (root === '$layout') {
    const layoutEl = el.closest('[data-lithono-layout-id]');
    const layoutId = layoutEl?.getAttribute('data-lithono-layout-id') ?? '';
    const idx = boot.layouts?.findIndex((l) => l.id === layoutId) ?? -1;
    const layoutEntry = idx >= 0 ? boot.layouts?.[idx] : undefined;
    const layoutObj =
      layoutEntry?.data !== undefined
        ? layoutEntry.data
        : idx >= 0
          ? boot.layoutData?.[idx]
          : boot.layoutData?.[0];
    value = resolvePathFromObject(layoutObj, parts.slice(1));
  }

  if (value === undefined && hasFallback) {
    return (spec as { p: string; d: unknown }).d;
  }
  return value;
}

function applyIslandBindings(el: Element, boot: LithonoData): void {
  const raw = el.getAttribute('data-lithono-bind');
  if (!raw) return;
  let parsed: Record<string, BindSpec>;
  try {
    parsed = JSON.parse(raw) as Record<string, BindSpec>;
  } catch {
    return;
  }
  const target = el as Element & Record<string, unknown>;
  for (const [prop, spec] of Object.entries(parsed)) {
    const resolved = resolveIslandBindSpec(el, spec, boot);
    if (prop.startsWith('@')) {
      const attrName = prop.slice(1);
      if (resolved == null) {
        el.removeAttribute(attrName);
      } else {
        const nextVal = String(resolved);
        if (el.getAttribute(attrName) !== nextVal) {
          el.setAttribute(attrName, nextVal);
        }
      }
    } else if (target[prop] !== resolved) {
      target[prop] = resolved;
    }
  }
}

function applyAllIslandBindings(root: ParentNode = document): void {
  const boot = getLithonoData();
  for (const el of root.querySelectorAll('[data-lithono-bind]')) {
    applyIslandBindings(el, boot);
  }
}

const enhancedStaticHosts = new WeakSet<HTMLElement>();

function enhanceStaticRouteHosts(scheduled: ReadonlySet<string>): void {
  for (const host of document.querySelectorAll<HTMLElement>(
    '[data-lithono-page], [data-lithono-layout]'
  )) {
    if (enhancedStaticHosts.has(host)) continue;
    if (scheduled.has(host.localName) || customElements.get(host.localName)) continue;
    enhancedStaticHosts.add(host);
    if (host.querySelector('form')) {
      void import('./form-host.ts').then((mod) => {
        if (host.isConnected) mod.attachFormHost(host);
      });
    }
    if (host.querySelector('[data-url-param], [data-action]')) {
      void import('./ui-bridge.ts').then((mod) => {
        if (host.isConnected) mod.attachUiDeclarativeBridge(host);
      });
    }
  }
}

function boot() {
  const waiting = new WeakMap<Element, Promise<void>>();
  const streamedTags = new Set<string>();
  const loaded = new Set<string>();
  const observed = new WeakSet<Document | ShadowRoot>();
  const mappedTags = new Set(
    Object.values(elementModules)
      .map((load) => (load as { tag?: string }).tag)
      .filter((t): t is string => Boolean(t))
  );

  function scheduledTagSet(data: LithonoData): Set<string> {
    return new Set(
      data.hydrationTags ?? [
        ...(data.hydrate && data.pageTag ? [data.pageTag] : []),
        ...data.layoutTags.filter((tag) => Boolean(customElements.get(tag))),
      ]
    );
  }

  function isHydratableTag(tag: string, scheduled: ReadonlySet<string>): boolean {
    return (
      scheduled.has(tag) ||
      streamedTags.has(tag) ||
      mappedTags.has(tag) ||
      Boolean(customElements.get(tag))
    );
  }

  function releaseHost(el: Element): Promise<void> {
    const existing = waiting.get(el);
    if (existing) return existing;
    const pending = (async () => {
      if (!el.isConnected) return;
      const data = getLithonoData();
      const scheduled = scheduledTagSet(data);
      let parent = el.parentElement;
      while (parent) {
        if (
          (parent.hasAttribute('defer-hydration') || waiting.has(parent)) &&
          isHydratableTag(parent.localName, scheduled)
        ) {
          await releaseHost(parent);
          break;
        }
        parent = parent.parentElement;
      }
      if (!el.isConnected) return;
      await customElements.whenDefined(el.localName);
      if (!el.isConnected) return;
      const currentData = getLithonoData();
      if (el.localName === currentData.pageTag || el.hasAttribute('data-lithono-layout-id')) {
        (el as BootHost).applyBootData?.();
      }
      if (el.hasAttribute('data-lithono-bind')) {
        applyIslandBindings(el, currentData);
      }
      el.removeAttribute('defer-hydration');
      await (el as BootHost).updateComplete;
      if (el.isConnected && el.shadowRoot) release(el.shadowRoot);
    })();
    waiting.set(el, pending);
    return pending;
  }

  function releaseElement(el: Element, scheduled: ReadonlySet<string>) {
    if (!el.isConnected) return;
    if (el.shadowRoot) release(el.shadowRoot);
    if (!el.hasAttribute('defer-hydration') || waiting.has(el)) return;
    if (!isHydratableTag(el.localName, scheduled)) {
      el.removeAttribute('defer-hydration');
      return;
    }
    void releaseHost(el).catch((error) =>
      console.error(`Lithono: failed to hydrate ${el.localName}`, error)
    );
  }

  function release(root: Document | ShadowRoot | Element) {
    if (!(root instanceof Element) && !observed.has(root)) {
      observed.add(root);
      observeMappedElements(root, elementModules, loaded, () => release(document));
    }
    const scheduled = scheduledTagSet(getLithonoData());
    if (root instanceof Element) releaseElement(root, scheduled);
    for (const el of root.querySelectorAll('*')) releaseElement(el, scheduled);
    enhanceStaticRouteHosts(scheduled);
  }

  document.addEventListener('lithono:revalidate', () => {
    applyAllIslandBindings(document);
  });

  document.addEventListener('lithono:region', (event) => {
    const { roots } = (event as CustomEvent<{ roots?: Element[] }>).detail;
    if (!roots) return;
    const manifest = roots.find((el) => el.matches('template[data-lithono-modules]'));
    const modules: Record<string, string> = JSON.parse(
      manifest?.getAttribute('data-lithono-modules') ?? '{}'
    );
    const entries = Object.entries(modules);
    if (entries.length > 0) ensureContextRoot();
    for (const [tag, id] of entries) {
      streamedTags.add(tag);
      void elementModules[id]?.().catch(console.error);
    }
    for (const el of roots) release(el);
  });

  return () => {
    const ids = [...new Set(getLithonoData().elements)];
    if (ids.length > 0) ensureContextRoot();
    release(document);
    applyAllIslandBindings(document);
    for (const id of ids) {
      const load = elementModules[id];
      if (!load) {
        console.error(`Lithono: no client element loader for ${id}`);
        continue;
      }
      void Promise.resolve()
        .then(load)
        .then(() => release(document))
        .catch((error) => {
          console.error(`Lithono: failed to load client element module ${id}`, error);
        });
    }
  };
}

const enhance = boot();
const initial = getLithonoData().streamId;
if (initial) {
  const request = currentStateRequest();
  observeDocumentFrames((id) => id === initial && isStateRequestCurrent(request));
  stateSignal().addEventListener(
    'abort',
    () => {
      if (document.readyState === 'loading') window.stop();
    },
    { once: true }
  );
}
enhance();
startRouter(enhance);
