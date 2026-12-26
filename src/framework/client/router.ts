import type {
  HistoryCacheConfig,
  LithonoData,
  PrefetchConfig,
  PrefetchStrategy,
  ViewTransitionsConfig,
} from '../types.ts';
import {
  applyRevalidate,
  beginStateRequest,
  getLithonoData,
  isStateRequestCurrent,
  onRouteCacheInvalidate,
  readRefresh,
  setLithonoData,
  stateSignal,
} from './data.ts';

import { streamMediaType } from '../streaming.ts';
import { appendRegion, readFrames, isStreamResponse } from './regions.ts';

export type ViewTransitionOption = boolean | string | string[];

export interface NavigateOptions {
  replace?: boolean;
  popstate?: boolean;
  forceSwap?: boolean;
  preserveScroll?: boolean;
  /** Enable, disable, or provide View Transition types for this navigation. */
  viewTransition?: ViewTransitionOption;
  /** Element that triggered the navigation (clicked link or submitted form/button). */
  triggerElement?: Element | null;
}

export interface LithonoTransitionEventDetail {
  from: string;
  to: string;
  samePage: boolean;
  popstate: boolean;
  types: string[];
  triggerElement: Element | null;
  /** Native ViewTransition handle when a browser view transition ran. */
  transition?: ViewTransition;
  /** True on `lithono:transition-finished` when no transition animated or it was skipped/aborted. */
  skipped?: boolean;
}

export interface LithonoBuildMismatchEventDetail {
  from: string;
  to: string;
  url: string;
}

declare global {
  interface DocumentEventMap {
    'lithono:before-swap': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:after-swap': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:transition-ready': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:transition-finished': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:build-mismatch': CustomEvent<LithonoBuildMismatchEventDetail>;
  }
}

type NavigationApiLike = {
  currentEntry?: { index?: number };
};

type ViewTransitionDocument = Document & {
  startViewTransition?: (
    callbackOrOptions:
      (() => void | Promise<void>) | { update: () => void | Promise<void>; types?: string[] }
  ) => ViewTransition;
};

interface SavedScrollPosition {
  window: [number, number];
  container: [number, number] | null;
}

interface RouteCacheEntry {
  href: string;
  outlet: Element;
  ancestorLayoutIds: string[];
  data: LithonoData;
  title: string;
  description: string | null;
  authKey: string;
  buildId?: string;
  scroll: SavedScrollPosition;
  savedAt: number;
}

const DEFAULT_HISTORY_CACHE_MAX_ENTRIES = 5;
const DEFAULT_HISTORY_CACHE_MAX_AGE_MS = 5 * 60 * 1000;
const DEFAULT_PREFETCH_DELAY_MS = 80;
const DEFAULT_PREFETCH_MAX_ENTRIES = 6;
const DEFAULT_PREFETCH_MAX_AGE_MS = 15_000;
const TRANSITION_HYDRATE_CAP_MS = 600;

interface PrefetchEntry {
  href: string;
  responsePromise: Promise<Response>;
  controller: AbortController;
  mountedLayoutsKey: string;
  authKey: string;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface SwapHandle {
  finalize: () => void;
  settled: Promise<void>;
  active: boolean;
}

let navigateRoute: ((href: string, options?: NavigateOptions) => Promise<void>) | undefined;
let clearCacheHandler: ((predicate?: (href: string) => boolean) => void) | undefined;
let prefetchHandler: ((href: string) => void) | undefined;

export function isRouterActive(): boolean {
  return navigateRoute !== undefined;
}

/** Clear cached Back/Forward route snapshots (all entries, or entries matching `predicate`). */
export function clearRouteCache(predicate?: (href: string) => boolean): void {
  clearCacheHandler?.(predicate);
}

/** Speculatively prefetch a same-origin route so the next click starts navigating immediately. */
export function prefetchRoute(href: string): void {
  prefetchHandler?.(href);
}

/** Same-origin route transitions share the shell; external destinations use the browser. */
export async function navigate(href: string, options: NavigateOptions = {}): Promise<void> {
  const url = new URL(href, window.location.href ?? window.location.origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Lithono: navigate() blocked unsafe protocol "${url.protocol}"`);
  }
  if (url.origin !== window.location.origin || !navigateRoute) {
    window.location[options.replace ? 'replace' : 'assign'](url.href);
    return;
  }
  await navigateRoute(url.href, options);
}

function computeAuthKey(user: LithonoData['user'] | null | undefined, session: unknown): string {
  const userId = user?.id ?? '';
  const sessionObj =
    session && typeof session === 'object' ? (session as Record<string, unknown>) : null;
  const sessionId = typeof sessionObj?.id === 'string' ? sessionObj.id : '';
  const impersonatedBy =
    typeof sessionObj?.impersonatedBy === 'string' ? sessionObj.impersonatedBy : '';
  return `${userId}:${sessionId}:${impersonatedBy}`;
}

function getScrollContainer(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('[data-lithono-scroll]') ??
    document.getElementById('main-content')
  );
}

function hasPendingHydration(outlet: Element, data: LithonoData): boolean {
  const scheduled = new Set(
    data.hydrationTags ?? [...(data.hydrate ? [data.pageTag] : []), ...data.layoutTags]
  );
  if (outlet.hasAttribute('defer-hydration') && scheduled.has(outlet.localName)) {
    return true;
  }
  for (const el of outlet.querySelectorAll('[defer-hydration]')) {
    if (scheduled.has(el.localName)) return true;
  }
  return false;
}

function captureScrollPosition(): SavedScrollPosition {
  const container = getScrollContainer();
  return {
    window: [window.scrollX, window.scrollY],
    container: container ? [container.scrollLeft, container.scrollTop] : null,
  };
}

function restoreScrollPosition(position: SavedScrollPosition): void {
  window.scrollTo(position.window[0], position.window[1]);
  if (position.container) {
    const container = getScrollContainer();
    container?.scrollTo(position.container[0], position.container[1]);
  }
}

function resolveHistoryCacheConfig(config: HistoryCacheConfig | undefined): {
  enabled: boolean;
  maxEntries: number;
  maxAgeMs: number;
} {
  const enabled =
    config === true || (typeof config === 'object' && config !== null && config.enabled !== false);
  const maxEntries =
    typeof config === 'object' &&
    config !== null &&
    typeof config.maxEntries === 'number' &&
    config.maxEntries > 0
      ? Math.floor(config.maxEntries)
      : DEFAULT_HISTORY_CACHE_MAX_ENTRIES;
  const maxAgeMs =
    typeof config === 'object' &&
    config !== null &&
    typeof config.maxAgeMs === 'number' &&
    config.maxAgeMs > 0
      ? config.maxAgeMs
      : DEFAULT_HISTORY_CACHE_MAX_AGE_MS;
  return { enabled, maxEntries, maxAgeMs };
}

function resolvePrefetchConfig(config: PrefetchConfig | undefined): {
  enabled: boolean;
  strategy: PrefetchStrategy;
  delayMs: number;
  maxEntries: number;
  maxAgeMs: number;
} {
  if (config === true || config === 'hover') {
    return {
      enabled: true,
      strategy: 'hover',
      delayMs: DEFAULT_PREFETCH_DELAY_MS,
      maxEntries: DEFAULT_PREFETCH_MAX_ENTRIES,
      maxAgeMs: DEFAULT_PREFETCH_MAX_AGE_MS,
    };
  }
  if (config === 'tap') {
    return {
      enabled: true,
      strategy: 'tap',
      delayMs: DEFAULT_PREFETCH_DELAY_MS,
      maxEntries: DEFAULT_PREFETCH_MAX_ENTRIES,
      maxAgeMs: DEFAULT_PREFETCH_MAX_AGE_MS,
    };
  }
  if (typeof config === 'object' && config !== null) {
    return {
      enabled: true,
      strategy: config.strategy ?? 'hover',
      delayMs:
        typeof config.delayMs === 'number' && config.delayMs >= 0
          ? config.delayMs
          : DEFAULT_PREFETCH_DELAY_MS,
      maxEntries:
        typeof config.maxEntries === 'number' && config.maxEntries > 0
          ? Math.floor(config.maxEntries)
          : DEFAULT_PREFETCH_MAX_ENTRIES,
      maxAgeMs:
        typeof config.maxAgeMs === 'number' && config.maxAgeMs > 0
          ? config.maxAgeMs
          : DEFAULT_PREFETCH_MAX_AGE_MS,
    };
  }
  return {
    enabled: false,
    strategy: 'hover',
    delayMs: DEFAULT_PREFETCH_DELAY_MS,
    maxEntries: DEFAULT_PREFETCH_MAX_ENTRIES,
    maxAgeMs: DEFAULT_PREFETCH_MAX_AGE_MS,
  };
}

function parsePrefetchAttr(el: Element | null | undefined): PrefetchStrategy | false | undefined {
  if (!el || !el.hasAttribute('data-lithono-prefetch')) return undefined;
  const raw = el.getAttribute('data-lithono-prefetch')?.trim().toLowerCase() ?? '';
  if (raw === 'false' || raw === 'off' || raw === 'none') return false;
  if (raw === 'tap') return 'tap';
  if (!raw || raw === 'true' || raw === 'hover' || raw === 'intent') return 'hover';
  return undefined;
}

function resolveLinkPrefetchStrategy(
  link: HTMLAnchorElement,
  config: PrefetchConfig | undefined
): PrefetchStrategy | null {
  const attr = parsePrefetchAttr(link);
  if (attr === false) return null;
  if (attr) return attr;
  const resolved = resolvePrefetchConfig(config);
  return resolved.enabled ? resolved.strategy : null;
}

function canPrefetch(): boolean {
  const connection = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  if (connection?.saveData) return false;
  if (connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g') return false;
  return true;
}

function getMountedLayoutIds(): string[] {
  return [...document.querySelectorAll('[data-lithono-layout-id]')]
    .map((el) => el.getAttribute('data-lithono-layout-id'))
    .filter((id): id is string => Boolean(id));
}

function isInternalNavigableLink(link: HTMLAnchorElement): URL | null {
  if (
    link.hasAttribute('download') ||
    link.hasAttribute('data-lithono-native') ||
    (link.target && link.target !== '_self')
  ) {
    return null;
  }
  try {
    const url = new URL(link.href);
    if (
      url.origin !== location.origin ||
      !/^https?:$/.test(url.protocol) ||
      url.searchParams.has('_action')
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function parseTransitionAttr(el: Element | null | undefined): ViewTransitionOption | undefined {
  if (!el || !el.hasAttribute('data-lithono-transition')) return undefined;
  const raw = el.getAttribute('data-lithono-transition')?.trim() ?? '';
  if (!raw || raw === 'true') return true;
  if (raw === 'false' || raw === 'none' || raw === 'off') return false;
  const types = raw.split(/\s+/).filter(Boolean);
  return types.length ? types : true;
}

function resolveViewTransition(
  config: ViewTransitionsConfig | undefined,
  option: ViewTransitionOption | undefined,
  samePage: boolean,
  directionType: string
): { enabled: boolean; types: string[] } {
  const globalEnabled =
    config === true || (typeof config === 'object' && config !== null && config.enabled !== false);
  const globalSamePage = typeof config === 'object' && config !== null && Boolean(config.samePage);
  const globalTypes =
    typeof config === 'object' && config !== null && Array.isArray(config.types)
      ? config.types.flatMap((t) => t.split(/\s+/)).filter(Boolean)
      : [];

  let enabled: boolean;
  if (option === false) enabled = false;
  else if (option === true || typeof option === 'string' || Array.isArray(option)) enabled = true;
  else enabled = samePage ? globalEnabled && globalSamePage : globalEnabled;

  let types: string[];
  if (typeof option === 'string') {
    types = option.split(/\s+/).filter(Boolean);
  } else if (Array.isArray(option)) {
    types = option.flatMap((t) => t.split(/\s+/)).filter(Boolean);
  } else {
    types = [...new Set([...globalTypes, directionType])];
  }

  return { enabled, types };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function waitForStylesheet(link: HTMLLinkElement, timeoutMs = 1500): Promise<void> {
  if (link.sheet) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      link.removeEventListener('load', finish);
      link.removeEventListener('error', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    link.addEventListener('load', finish, { once: true });
    link.addEventListener('error', finish, { once: true });
  });
}

function mergeRouteStylesheets(nextHead: HTMLHeadElement): Promise<void>[] {
  const pendingLinks: Promise<void>[] = [];
  // Route CSS is additive: retained layouts and dependency imports keep their styles.
  for (const style of nextHead.querySelectorAll('style, link[rel="stylesheet"]')) {
    const href = style.getAttribute('href');
    const cssHref = style.getAttribute('data-lithono-css-href');
    if (cssHref) {
      const existingLink = [...document.head.querySelectorAll('link[rel="stylesheet"]')].find(
        (el) => el.getAttribute('href') === cssHref
      );
      if (existingLink) continue;
      const existingCss = [...document.head.querySelectorAll('style[data-lithono-css-href]')].find(
        (el) => el.getAttribute('data-lithono-css-href') === cssHref
      );
      if (existingCss) {
        if (existingCss.textContent !== style.textContent) {
          existingCss.textContent = style.textContent;
        }
        continue;
      }
    } else if (style instanceof HTMLStyleElement && style.hasAttribute('data-lithono-css')) {
      const existingBundle = document.head.querySelector(
        'style[data-lithono-css]:not([data-lithono-css-href])'
      );
      if (existingBundle) {
        if (existingBundle.textContent !== style.textContent) {
          existingBundle.textContent = style.textContent;
        }
        continue;
      }
    }
    if (
      ![...document.head.querySelectorAll('style, link[rel="stylesheet"]')].some((existing) =>
        href
          ? existing.getAttribute('href') === href ||
            existing.getAttribute('data-lithono-css-href') === href
          : cssHref
            ? existing.getAttribute('data-lithono-css-href') === cssHref ||
              existing.getAttribute('href') === cssHref
            : existing.textContent === style.textContent
      )
    ) {
      const imported = document.importNode(style, true);
      document.head.append(imported);
      if (imported instanceof HTMLLinkElement && imported.rel === 'stylesheet') {
        pendingLinks.push(waitForStylesheet(imported));
      }
    }
  }
  return pendingLinks;
}

function currentNavigationIndex(): number | undefined {
  const nav = (window as unknown as { navigation?: NavigationApiLike }).navigation;
  const index = nav?.currentEntry?.index;
  return typeof index === 'number' ? index : undefined;
}

function setDocumentDescription(content: string | null): void {
  document.head.querySelector('meta[name="description"]')?.remove();
  if (content !== null) {
    const meta = document.createElement('meta');
    meta.name = 'description';
    meta.content = content;
    document.head.append(meta);
  }
}

export function startRouter(enhance: () => void): void {
  let pending: AbortController | undefined;
  let activeTransition: ViewTransition | undefined;
  let generation = 0;
  let streamingHref: string | null = null;
  const scrollPositions = new Map<string, SavedScrollPosition>();
  const routeCache = new Map<string, RouteCacheEntry>();
  const prefetchCache = new Map<string, PrefetchEntry>();
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let hoverLink: HTMLAnchorElement | null = null;
  let committedHref = location.href;
  let lastNavIndex = currentNavigationIndex();
  history.scrollRestoration = 'manual';
  const announce = () => window.dispatchEvent(new Event('lithono:url-change'));
  window.addEventListener('lithono:url-change', () => {
    committedHref = location.href;
  });

  const evictPrefetchEntry = (href: string, abort = true) => {
    const entry = prefetchCache.get(href);
    if (!entry) return;
    clearTimeout(entry.timer);
    prefetchCache.delete(href);
    if (abort) entry.controller.abort();
  };

  const clearPrefetchCache = (predicate?: (href: string) => boolean) => {
    if (!predicate) {
      for (const key of [...prefetchCache.keys()]) evictPrefetchEntry(key, true);
      return;
    }
    for (const key of [...prefetchCache.keys()]) {
      if (predicate(key)) evictPrefetchEntry(key, true);
    }
  };

  const clearCache = (predicate?: (href: string) => boolean) => {
    clearPrefetchCache(predicate);
    if (!predicate) {
      routeCache.clear();
      return;
    }
    for (const key of [...routeCache.keys()]) {
      if (predicate(key)) routeCache.delete(key);
    }
  };

  const prefetch = (href: string) => {
    if (!canPrefetch()) return;
    let url: URL;
    try {
      url = new URL(href, location.href);
    } catch {
      return;
    }
    if (
      url.origin !== location.origin ||
      !/^https?:$/.test(url.protocol) ||
      url.searchParams.has('_action')
    ) {
      return;
    }
    if (url.pathname === location.pathname && url.search === location.search) return;

    const current = getLithonoData();
    const cfg = resolvePrefetchConfig(current.prefetch);
    const authKey = computeAuthKey(current.user, current.session);
    const mountedLayouts = getMountedLayoutIds();
    const mountedLayoutsKey = mountedLayouts.join(',');

    if (routeCache.has(url.href)) return;
    const existing = prefetchCache.get(url.href);
    if (
      existing &&
      Date.now() - existing.createdAt <= cfg.maxAgeMs &&
      existing.authKey === authKey &&
      existing.mountedLayoutsKey === mountedLayoutsKey
    ) {
      return;
    }
    if (existing) evictPrefetchEntry(url.href, true);

    while (prefetchCache.size >= cfg.maxEntries) {
      const oldestKey = prefetchCache.keys().next().value;
      if (oldestKey === undefined) break;
      evictPrefetchEntry(oldestKey, true);
    }

    const controller = new AbortController();
    const responsePromise = fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: `${streamMediaType}, text/html`,
        'X-Lithono-Prefetch': '1',
        ...(mountedLayouts.length
          ? {
              'X-Lithono-Mounted-Layouts': mountedLayoutsKey,
              'X-Lithono-From': current.path,
              'X-Lithono-Auth-Key': authKey,
            }
          : {}),
      },
    }).then(
      (res) => {
        if (!res.ok) evictPrefetchEntry(url.href, false);
        return res;
      },
      (err) => {
        evictPrefetchEntry(url.href, false);
        throw err;
      }
    );
    // Avoid unhandled rejection warnings for speculative prefetches that are never consumed.
    void responsePromise.catch(() => {});

    const timer = setTimeout(() => {
      evictPrefetchEntry(url.href, true);
    }, cfg.maxAgeMs);

    prefetchCache.set(url.href, {
      href: url.href,
      responsePromise,
      controller,
      mountedLayoutsKey,
      authKey,
      createdAt: Date.now(),
      timer,
    });
  };

  const consumePrefetch = (
    href: string,
    mountedLayoutsKey: string,
    authKey: string,
    maxAgeMs: number
  ): PrefetchEntry | null => {
    const entry = prefetchCache.get(href);
    if (!entry) return null;
    clearTimeout(entry.timer);
    prefetchCache.delete(href);
    if (
      Date.now() - entry.createdAt > maxAgeMs ||
      entry.authKey !== authKey ||
      entry.mountedLayoutsKey !== mountedLayoutsKey
    ) {
      entry.controller.abort();
      return null;
    }
    return entry;
  };

  clearCacheHandler = clearCache;
  prefetchHandler = prefetch;
  onRouteCacheInvalidate(() => clearCache());

  const saveRouteSnapshot = (
    outlet: Element,
    ancestorLayoutIds: string[],
    prevData: LithonoData,
    prevHref: string,
    scroll: SavedScrollPosition
  ) => {
    const cacheCfg = resolveHistoryCacheConfig(prevData.historyCache);
    if (!cacheCfg.enabled || prevData.routeCache === false) return;
    if (
      streamingHref === prevHref ||
      outlet.querySelector('[data-lithono-region][data-stream-status="loading"]') ||
      hasPendingHydration(outlet, prevData)
    ) {
      return;
    }
    const description =
      document.head.querySelector('meta[name="description"]')?.getAttribute('content') ?? null;
    routeCache.delete(prevHref);
    routeCache.set(prevHref, {
      href: prevHref,
      outlet,
      ancestorLayoutIds,
      data: structuredClone(prevData),
      title: document.title,
      description,
      authKey: computeAuthKey(prevData.user, prevData.session),
      buildId: prevData.buildId,
      scroll,
      savedAt: Date.now(),
    });
    while (routeCache.size > cacheCfg.maxEntries) {
      const oldestKey = routeCache.keys().next().value;
      if (oldestKey === undefined) break;
      routeCache.delete(oldestKey);
    }
  };

  navigateRoute = async (href, options = {}) => {
    const savedScroll = captureScrollPosition();
    scrollPositions.set(committedHref, savedScroll);
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const request = ++generation;
    const previous = getLithonoData();
    const previousAuthKey = computeAuthKey(previous.user, previous.session);
    const fromHref = options.popstate ? committedHref : location.href;
    const url = new URL(href);
    const samePage = !options.forceSwap && url.pathname === previous.path && previous.hydrate;
    const nextNavIndex = currentNavigationIndex();
    const directionType = options.popstate
      ? typeof lastNavIndex === 'number' && typeof nextNavIndex === 'number'
        ? nextNavIndex < lastNavIndex
          ? 'back'
          : nextNavIndex > lastNavIndex
            ? 'forward'
            : 'traverse'
        : 'traverse'
      : samePage
        ? 'same-page'
        : 'navigate';
    const stateRequest = beginStateRequest();
    document.documentElement.setAttribute('data-lithono-navigating', '');
    let updates: ReturnType<typeof readFrames> | undefined;
    let streamId: string | undefined;

    const applyScroll = (destinationHash: string, deferRestore: boolean) => {
      if (options.preserveScroll) {
        const restore = () => {
          if (request !== generation) return;
          restoreScrollPosition(savedScroll);
        };
        if (deferRestore) requestAnimationFrame(restore);
        else restore();
      } else if (options.popstate) {
        const position = scrollPositions.get(location.href);
        if (position) {
          const restore = () => {
            if (request === generation) restoreScrollPosition(position);
          };
          if (deferRestore) requestAnimationFrame(restore);
          else restore();
        }
      }
      if (!options.popstate && !options.preserveScroll && !samePage) {
        let hashId = '';
        if (destinationHash) {
          try {
            hashId = decodeURIComponent(destinationHash.slice(1));
          } catch {
            hashId = destinationHash.slice(1);
          }
        }
        const target = hashId
          ? document.getElementById(hashId)
          : document.getElementById('main-content');
        target?.focus({ preventScroll: true });
        if (destinationHash) {
          target?.scrollIntoView();
        } else {
          window.scrollTo(0, 0);
          getScrollContainer()?.scrollTo(0, 0);
        }
      }
    };

    const executeSwap = async (
      toHref: string,
      transitionConfig: ViewTransitionsConfig | undefined,
      performDomSwap: (usingViewTransition: boolean) => void | Promise<void>
    ): Promise<SwapHandle> => {
      const resolved = resolveViewTransition(
        transitionConfig,
        options.viewTransition,
        samePage,
        directionType
      );
      const baseDetail: LithonoTransitionEventDetail = {
        from: fromHref,
        to: toHref,
        samePage,
        popstate: Boolean(options.popstate),
        types: [...resolved.types],
        triggerElement: options.triggerElement ?? null,
      };

      document.dispatchEvent(
        new CustomEvent<LithonoTransitionEventDetail>('lithono:before-swap', { detail: baseDetail })
      );

      const doc = document as ViewTransitionDocument;
      const canTransition =
        resolved.enabled &&
        !prefersReducedMotion() &&
        typeof doc.startViewTransition === 'function';

      activeTransition?.skipTransition();
      activeTransition = undefined;

      if (!canTransition) {
        await performDomSwap(false);
        document.dispatchEvent(
          new CustomEvent<LithonoTransitionEventDetail>('lithono:after-swap', {
            detail: baseDetail,
          })
        );
        return {
          finalize: () => {
            document.dispatchEvent(
              new CustomEvent<LithonoTransitionEventDetail>('lithono:transition-finished', {
                detail: { ...baseDetail, types: [], skipped: true },
              })
            );
          },
          settled: Promise.resolve(),
          active: false,
        };
      }

      const finalTypes = [...new Set(baseDetail.types.filter(Boolean))];
      const transitionDetail: LithonoTransitionEventDetail = { ...baseDetail, types: finalTypes };
      let updateInvoked = false;
      const runUpdate = async () => {
        updateInvoked = true;
        await performDomSwap(true);
        document.dispatchEvent(
          new CustomEvent<LithonoTransitionEventDetail>('lithono:after-swap', {
            detail: transitionDetail,
          })
        );
      };

      let transition: ViewTransition;
      try {
        transition = finalTypes.length
          ? doc.startViewTransition!({ update: runUpdate, types: finalTypes })
          : doc.startViewTransition!(runUpdate);
      } catch (error) {
        if (updateInvoked) throw error;
        transition = doc.startViewTransition!(runUpdate);
      }

      activeTransition = transition;
      if (finalTypes.length) {
        document.documentElement.dataset.lithonoTransition = finalTypes.join(' ');
      } else {
        delete document.documentElement.dataset.lithonoTransition;
      }

      let releaseFinished!: () => void;
      const afterNavigation = new Promise<void>((resolve) => {
        releaseFinished = resolve;
      });

      const readySettled = Promise.resolve(transition.ready).then(
        async () => {
          await afterNavigation;
          document.dispatchEvent(
            new CustomEvent<LithonoTransitionEventDetail>('lithono:transition-ready', {
              detail: { ...transitionDetail, transition, skipped: false },
            })
          );
          return false;
        },
        () => true
      );

      const finishedSettled = Promise.resolve(transition.finished).then(
        () => false,
        () => true
      );

      const settled = new Promise<void>((resolve) => {
        const cap = setTimeout(resolve, TRANSITION_HYDRATE_CAP_MS);
        void finishedSettled.then(() => {
          clearTimeout(cap);
          resolve();
        });
      });

      void Promise.all([readySettled, finishedSettled, afterNavigation]).then(
        ([readySkipped, finishedFailed]) => {
          if (activeTransition === transition) {
            activeTransition = undefined;
            delete document.documentElement.dataset.lithonoTransition;
          }
          document.dispatchEvent(
            new CustomEvent<LithonoTransitionEventDetail>('lithono:transition-finished', {
              detail: { ...transitionDetail, transition, skipped: readySkipped || finishedFailed },
            })
          );
        }
      );

      try {
        await transition.updateCallbackDone;
      } catch (error) {
        releaseFinished();
        throw error;
      }
      return { finalize: releaseFinished, settled, active: true };
    };

    try {
      // Fast path: restore detached live route snapshot on Back/Forward (`popstate`).
      const cacheCfg = resolveHistoryCacheConfig(previous.historyCache);
      if (options.popstate && !options.forceSwap && !samePage && cacheCfg.enabled) {
        const cached = routeCache.get(url.href);
        if (cached) {
          const isFresh = Date.now() - cached.savedAt <= cacheCfg.maxAgeMs;
          const sameAuth = cached.authKey === previousAuthKey;
          const sameBuild = cached.buildId === previous.buildId;
          const currentLayouts = [...document.querySelectorAll('[data-lithono-layout-id]')];
          const layoutsMatch =
            currentLayouts.length >= cached.ancestorLayoutIds.length &&
            cached.ancestorLayoutIds.every(
              (id, idx) => currentLayouts[idx]?.getAttribute('data-lithono-layout-id') === id
            );
          const currentOutlet =
            currentLayouts[cached.ancestorLayoutIds.length] ??
            document.querySelector(previous.pageTag);

          if (isFresh && sameAuth && sameBuild && layoutsMatch && currentOutlet) {
            routeCache.delete(url.href);
            // Save departing route too so pressing Forward is equally instant.
            saveRouteSnapshot(
              currentOutlet,
              cached.ancestorLayoutIds,
              previous,
              fromHref,
              savedScroll
            );
            const swap = await executeSwap(
              url.href,
              cached.data.viewTransitions ?? previous.viewTransitions,
              async () => {
                setLithonoData(cached.data, stateRequest);
                currentOutlet.replaceWith(cached.outlet);
                document.title = cached.title;
                setDocumentDescription(cached.description);
                restoreScrollPosition(cached.scroll);
              }
            );
            requestAnimationFrame(() => {
              if (request === generation) restoreScrollPosition(cached.scroll);
            });
            announce();
            committedHref = location.href;
            lastNavIndex = currentNavigationIndex();
            document.getElementById('lithono-navigation-error')?.remove();
            document.dispatchEvent(
              new CustomEvent('lithono:navigation', {
                detail: { url: location.href, restoredFromCache: true },
              })
            );
            swap.finalize();
            return;
          }
          routeCache.delete(url.href);
        }
      }

      const mountedLayouts = samePage ? [] : getMountedLayoutIds();
      const mountedLayoutsKey = mountedLayouts.join(',');
      const prefetchCfg = resolvePrefetchConfig(previous.prefetch);
      const prefetched =
        !samePage && !options.forceSwap
          ? consumePrefetch(url.href, mountedLayoutsKey, previousAuthKey, prefetchCfg.maxAgeMs)
          : null;
      let response: Response;
      if (prefetched) {
        const abortPrefetch = () => prefetched.controller.abort();
        controller.signal.addEventListener('abort', abortPrefetch, { once: true });
        stateSignal().addEventListener('abort', abortPrefetch, { once: true });
        try {
          response = await prefetched.responsePromise;
        } finally {
          controller.signal.removeEventListener('abort', abortPrefetch);
          stateSignal().removeEventListener('abort', abortPrefetch);
        }
      } else {
        response = await fetch(url, {
          signal: AbortSignal.any([controller.signal, stateSignal()]),
          headers: samePage
            ? { Accept: `${streamMediaType}, application/json`, 'X-Lithono-Revalidate': '1' }
            : {
                Accept: `${streamMediaType}, text/html`,
                ...(mountedLayouts.length
                  ? {
                      'X-Lithono-Mounted-Layouts': mountedLayoutsKey,
                      'X-Lithono-From': previous.path,
                      'X-Lithono-Auth-Key': previousAuthKey,
                    }
                  : {}),
              },
        });
      }
      if (!response.ok) throw new Error(`Navigation failed (${response.status})`);
      if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
      if (samePage && response.redirected && new URL(response.url).pathname !== url.pathname) {
        await navigate(response.url, options);
        return;
      }
      let swap: SwapHandle;
      let deferredHydrate: (() => void) | undefined;
      if (
        samePage &&
        (isStreamResponse(response) ||
          response.headers.get('Content-Type')?.includes('application/json'))
      ) {
        const commit = await readRefresh(response, url.href, stateRequest);
        if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
        let ranScrollInTransition = false;
        swap = await executeSwap(
          url.href,
          previous.viewTransitions,
          async (usingViewTransition) => {
            if (!options.popstate)
              history[options.replace ? 'replaceState' : 'pushState'](history.state, '', url);
            commit();
            if (usingViewTransition) {
              const hosts = [
                ...document.querySelectorAll('[data-lithono-layout], [data-lithono-page]'),
              ];
              await Promise.all(
                hosts.map(
                  (host) =>
                    (host as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete
                )
              );
              applyScroll(url.hash, false);
              ranScrollInTransition = true;
            }
          }
        );
        if (!ranScrollInTransition) {
          applyScroll(url.hash, true);
        }
      } else {
        let source: string;
        if (isStreamResponse(response)) {
          updates = readFrames(response, stateSignal());
          const head = await updates.next();
          if (head.done || !('shell' in head.value)) throw new Error('Missing route shell');
          source = head.value.shell;
        } else source = await response.text();
        const next = new DOMParser().parseFromString(source, 'text/html');
        const script = next.getElementById('__LITHONO_DATA__');
        if (!script?.textContent) throw new Error('Destination is not a Lithono document');
        const data = JSON.parse(script.textContent) as LithonoData;
        const destination = new URL(response.url);
        destination.hash = url.hash;

        // Deploy mismatch: seamlessly fall back to a full browser navigation so the running
        // PWA/tab upgrades to the new client bundle instead of hitting stale-chunk 404s.
        if (data.buildId && previous.buildId && data.buildId !== previous.buildId) {
          clearCache();
          document.dispatchEvent(
            new CustomEvent<LithonoBuildMismatchEventDetail>('lithono:build-mismatch', {
              detail: { from: previous.buildId, to: data.buildId, url: destination.href },
            })
          );
          window.location[options.replace ? 'replace' : 'assign'](destination.href);
          return;
        }

        const nextAuthKey = computeAuthKey(data.user, data.session);
        if (nextAuthKey !== previousAuthKey) {
          clearCache();
        }

        if (Array.isArray(data.layouts)) {
          const incomingLayoutData = Array.isArray(data.layoutData) ? [...data.layoutData] : [];
          data.layouts = data.layouts.map((entry, idx) => {
            if (!entry.retained) return { id: entry.id };
            const prevIdx = previous.layouts?.findIndex((l) => l.id === entry.id) ?? -1;
            const prev = prevIdx >= 0 ? previous.layouts?.[prevIdx] : undefined;
            const prevData =
              prev?.data !== undefined
                ? prev.data
                : prevIdx >= 0
                  ? previous.layoutData?.[prevIdx]
                  : undefined;
            let mergedData = prevData;
            if (
              entry.patch &&
              prevData &&
              typeof prevData === 'object' &&
              !Array.isArray(prevData) &&
              entry.data &&
              typeof entry.data === 'object' &&
              !Array.isArray(entry.data)
            ) {
              mergedData = {
                ...(prevData as Record<string, unknown>),
                ...(entry.data as Record<string, unknown>),
              };
            } else if (entry.patch && entry.data !== undefined) {
              mergedData = entry.data;
            }
            incomingLayoutData[idx] = mergedData;
            return { id: entry.id };
          });
          data.layoutData = incomingLayoutData;
        }
        const currentLayouts = [...document.querySelectorAll('[data-lithono-layout-id]')];
        const nextLayouts = [...next.querySelectorAll('[data-lithono-layout-id]')];
        let common = 0;
        while (
          common < currentLayouts.length &&
          common < nextLayouts.length &&
          currentLayouts[common]!.getAttribute('data-lithono-layout-id') ===
            nextLayouts[common]!.getAttribute('data-lithono-layout-id') &&
          Boolean(
            nextLayouts[common]!.localName === 'div' ||
            data.layouts?.[common]?.retained ||
            customElements.get(currentLayouts[common]!.localName)
          )
        ) {
          common++;
        }
        const oldOutlet = currentLayouts[common] ?? document.querySelector(previous.pageTag);
        const newOutlet = nextLayouts[common] ?? next.querySelector(data.pageTag);
        if (!oldOutlet || !newOutlet) throw new Error('Missing route outlet');
        if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
        data.url = destination.href;
        data.path = destination.pathname;
        streamId = data.streamId;

        const ancestorLayoutIds = currentLayouts
          .slice(0, common)
          .map((el) => el.getAttribute('data-lithono-layout-id'))
          .filter((id): id is string => Boolean(id));

        if (!options.forceSwap && nextAuthKey === previousAuthKey) {
          saveRouteSnapshot(oldOutlet, ancestorLayoutIds, previous, fromHref, savedScroll);
        }

        let ranScrollInTransition = false;
        swap = await executeSwap(
          destination.href,
          data.viewTransitions ?? previous.viewTransitions,
          async (usingViewTransition) => {
            const pendingStyles = mergeRouteStylesheets(next.head);
            if (!options.popstate) {
              history[options.replace ? 'replaceState' : 'pushState'](
                history.state,
                '',
                destination
              );
            }
            setLithonoData(data, stateRequest);
            const fragment = document.createElement('template');
            // setHTMLUnsafe parses declarative shadow roots before custom elements upgrade.
            const container = document.createElement('div');
            if (typeof container.setHTMLUnsafe === 'function')
              container.setHTMLUnsafe(newOutlet.outerHTML);
            else {
              fragment.innerHTML = newOutlet.outerHTML;
              container.append(fragment.content);
              for (const template of container.querySelectorAll<HTMLTemplateElement>(
                'template[shadowrootmode]'
              )) {
                template.parentElement!.attachShadow({ mode: 'open' }).append(template.content);
                template.remove();
              }
            }
            oldOutlet.replaceWith(...container.childNodes);
            document.title = next.title;
            const description = next.head.querySelector('meta[name="description"]');
            setDocumentDescription(description?.getAttribute('content') ?? null);
            if (usingViewTransition) {
              // Defer Lit hydration and revalidation until the GPU view transition finishes so
              // main-thread hydration and DOM updates never stall the animation.
              deferredHydrate = () => {
                enhance();
                applyRevalidate(data, stateRequest);
              };
              if (pendingStyles.length) await Promise.all(pendingStyles);
              applyScroll(url.hash, false);
              ranScrollInTransition = true;
            } else {
              enhance();
              applyRevalidate(data, stateRequest);
            }
          }
        );

        if (!ranScrollInTransition) {
          applyScroll(url.hash, true);
        }
      }
      announce();
      committedHref = location.href;
      lastNavIndex = currentNavigationIndex();
      document.getElementById('lithono-navigation-error')?.remove();
      document.dispatchEvent(
        new CustomEvent('lithono:navigation', { detail: { url: location.href } })
      );
      swap.finalize();
      if (deferredHydrate) {
        document.documentElement.removeAttribute('data-lithono-navigating');
        const activeStreamHref = committedHref;
        const activeStreamId = streamId;
        const activeUpdates = updates;
        let transitionDone = false;
        const bufferedFrames: Array<Parameters<typeof appendRegion>[1]> = [];
        let streamDrain: Promise<void> | undefined;

        if (activeUpdates && activeStreamId) {
          streamingHref = activeStreamHref;
          streamDrain = (async () => {
            try {
              for await (const frame of activeUpdates) {
                if (!isStateRequestCurrent(stateRequest)) break;
                if ('region' in frame) {
                  if (transitionDone) appendRegion(activeStreamId, frame);
                  else bufferedFrames.push(frame);
                }
              }
            } finally {
              if (streamingHref === activeStreamHref) streamingHref = null;
            }
          })();
        }

        await swap.settled;
        transitionDone = true;
        if (request === generation && isStateRequestCurrent(stateRequest)) {
          deferredHydrate();
          if (activeStreamId && bufferedFrames.length) {
            for (const frame of bufferedFrames) appendRegion(activeStreamId, frame);
            bufferedFrames.length = 0;
          }
        }
        if (streamDrain) await streamDrain;
      } else if (updates && streamId) {
        const activeStreamHref = committedHref;
        streamingHref = activeStreamHref;
        document.documentElement.removeAttribute('data-lithono-navigating');
        try {
          for await (const frame of updates) {
            if (!isStateRequestCurrent(stateRequest)) break;
            if ('region' in frame) appendRegion(streamId, frame);
          }
        } finally {
          if (streamingHref === activeStreamHref) streamingHref = null;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && isStateRequestCurrent(stateRequest)) {
        document.dispatchEvent(
          new CustomEvent('lithono:navigation-error', { detail: { error, href } })
        );
        let notice = document.getElementById('lithono-navigation-error');
        if (!notice) {
          notice = document.createElement('p');
          notice.id = 'lithono-navigation-error';
          notice.className = 'notice';
          notice.setAttribute('role', 'alert');
          document.body.append(notice);
        }
        notice.replaceChildren(
          'Unable to load this page. ',
          Object.assign(document.createElement('a'), { href, textContent: 'Retry' })
        );
        notice.querySelector('a')!.setAttribute('data-lithono-native', '');
      }
    } finally {
      await updates?.return(undefined);
      if (request === generation) {
        document.documentElement.removeAttribute('data-lithono-navigating');
        pending = undefined;
      }
    }
  };

  const cancelHoverPrefetch = () => {
    if (hoverTimer !== undefined) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
    hoverLink = null;
  };

  const scheduleHoverPrefetch = (link: HTMLAnchorElement) => {
    const url = isInternalNavigableLink(link);
    if (!url) return;
    const strategy = resolveLinkPrefetchStrategy(link, getLithonoData().prefetch);
    if (strategy !== 'hover') return;
    cancelHoverPrefetch();
    hoverLink = link;
    const delayMs = resolvePrefetchConfig(getLithonoData().prefetch).delayMs;
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined;
      hoverLink = null;
      prefetch(url.href);
    }, delayMs);
  };

  document.addEventListener(
    'pointerenter',
    (event) => {
      if ((event as PointerEvent).pointerType === 'touch') return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const link = target.closest('a[href]');
      if (link instanceof HTMLAnchorElement) scheduleHoverPrefetch(link);
    },
    true
  );

  document.addEventListener(
    'pointerleave',
    (event) => {
      if (!hoverLink) return;
      const target = event.target;
      if (target instanceof Element && target === hoverLink) cancelHoverPrefetch();
    },
    true
  );

  document.addEventListener('focusin', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest('a[href]');
    if (link instanceof HTMLAnchorElement) scheduleHoverPrefetch(link);
  });

  document.addEventListener('focusout', (event) => {
    if (hoverLink && event.target === hoverLink) cancelHoverPrefetch();
  });

  document.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement) as
      | HTMLAnchorElement
      | undefined;
    if (!link) return;
    const url = isInternalNavigableLink(link);
    if (!url) return;
    const strategy = resolveLinkPrefetchStrategy(link, getLithonoData().prefetch);
    if (!strategy) return;
    cancelHoverPrefetch();
    prefetch(url.href);
  });

  document.addEventListener('click', (event) => {
    cancelHoverPrefetch();
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement) as
      | HTMLAnchorElement
      | undefined;
    if (!link) return;
    const url = isInternalNavigableLink(link);
    if (!url) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
    event.preventDefault();
    const viewTransition = parseTransitionAttr(link);
    void navigate(url.href, {
      ...(viewTransition !== undefined ? { viewTransition } : {}),
      triggerElement: link,
    });
  });

  document.addEventListener('submit', (event) => {
    if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const submitter = (event as SubmitEvent).submitter;
    const method = submitter?.getAttribute('formmethod') ?? form.method;
    const target = submitter?.getAttribute('formtarget') ?? form.target;
    if (
      method.toLowerCase() !== 'get' ||
      form.hasAttribute('data-lithono-native') ||
      (target && target !== '_self')
    )
      return;
    const url = new URL(submitter?.getAttribute('formaction') ?? form.action, location.href);
    if (url.origin !== location.origin || url.searchParams.has('_action')) return;
    url.search = '';
    for (const [key, value] of new FormData(form, submitter))
      url.searchParams.append(key, typeof value === 'string' ? value : value.name);
    event.preventDefault();
    const viewTransition = parseTransitionAttr(submitter) ?? parseTransitionAttr(form);
    void navigate(url.href, {
      ...(viewTransition !== undefined ? { viewTransition } : {}),
      triggerElement: submitter ?? form,
    });
  });

  window.addEventListener('popstate', () => {
    void navigate(location.href, { popstate: true });
  });
}
