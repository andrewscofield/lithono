import type { LithonoData, ViewTransitionsConfig } from '../types.ts';
import { applyRevalidate, beginStateRequest, getLithonoData, isStateRequestCurrent, setLithonoData, readRefresh, stateSignal } from './data.ts';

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

declare global {
  interface DocumentEventMap {
    'lithono:before-swap': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:after-swap': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:transition-ready': CustomEvent<LithonoTransitionEventDetail>;
    'lithono:transition-finished': CustomEvent<LithonoTransitionEventDetail>;
  }
}

type NavigationApiLike = {
  currentEntry?: { index?: number };
};

type ViewTransitionDocument = Document & {
  startViewTransition?: (
    callbackOrOptions:
      | (() => void | Promise<void>)
      | { update: () => void | Promise<void>; types?: string[] }
  ) => ViewTransition;
};

let navigateRoute: ((href: string, options?: NavigateOptions) => Promise<void>) | undefined;
export function isRouterActive(): boolean { return navigateRoute !== undefined; }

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
  const sessionObj = session && typeof session === 'object' ? (session as Record<string, unknown>) : null;
  const sessionId = typeof sessionObj?.id === 'string' ? sessionObj.id : '';
  const impersonatedBy = typeof sessionObj?.impersonatedBy === 'string' ? sessionObj.impersonatedBy : '';
  return `${userId}:${sessionId}:${impersonatedBy}`;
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
  const globalEnabled = config === true || (typeof config === 'object' && config !== null && config.enabled !== false);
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
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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
      const existingCss = [...document.head.querySelectorAll('style[data-lithono-css-href]')].find(
        (el) => el.getAttribute('data-lithono-css-href') === cssHref
      );
      if (existingCss) {
        if (existingCss.textContent !== style.textContent) {
          existingCss.textContent = style.textContent;
        }
        continue;
      }
    }
    if (
      ![...document.head.querySelectorAll('style, link[rel="stylesheet"]')].some((existing) =>
        href
          ? existing.getAttribute('href') === href
          : cssHref
            ? existing.getAttribute('data-lithono-css-href') === cssHref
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

export function startRouter(enhance: () => void): void {
  let pending: AbortController | undefined;
  let activeTransition: ViewTransition | undefined;
  let generation = 0;
  const scrollPositions = new Map<string, [number, number]>();
  let committedHref = location.href;
  let lastNavIndex = currentNavigationIndex();
  history.scrollRestoration = 'manual';
  const announce = () => window.dispatchEvent(new Event('lithono:url-change'));

  navigateRoute = async (href, options = {}) => {
    scrollPositions.set(committedHref, [window.scrollX, window.scrollY]);
    const savedWindowScroll: [number, number] = [window.scrollX, window.scrollY];
    const mainEl = document.getElementById('main-content');
    const savedMainScroll = mainEl ? ([mainEl.scrollLeft, mainEl.scrollTop] as const) : null;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const request = ++generation;
    const previous = getLithonoData();
    const fromHref = committedHref;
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
          window.scrollTo(...savedWindowScroll);
          const nextMain = document.getElementById('main-content');
          if (nextMain && savedMainScroll) {
            nextMain.scrollTo(savedMainScroll[0], savedMainScroll[1]);
          }
        };
        if (deferRestore) requestAnimationFrame(restore);
        else restore();
      } else if (options.popstate) {
        const position = scrollPositions.get(location.href);
        if (position) {
          const restore = () => {
            if (request === generation) window.scrollTo(...position);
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
        const target = hashId ? document.getElementById(hashId) : document.getElementById('main-content');
        target?.focus({ preventScroll: true });
        if (destinationHash) target?.scrollIntoView();
        else window.scrollTo(0, 0);
      }
    };

    const executeSwap = async (
      toHref: string,
      transitionConfig: ViewTransitionsConfig | undefined,
      performDomSwap: (usingViewTransition: boolean) => void | Promise<void>
    ): Promise<() => void> => {
      const resolved = resolveViewTransition(transitionConfig, options.viewTransition, samePage, directionType);
      const baseDetail: LithonoTransitionEventDetail = {
        from: fromHref,
        to: toHref,
        samePage,
        popstate: Boolean(options.popstate),
        types: [...resolved.types],
        triggerElement: options.triggerElement ?? null,
      };

      document.dispatchEvent(new CustomEvent<LithonoTransitionEventDetail>('lithono:before-swap', { detail: baseDetail }));

      const doc = document as ViewTransitionDocument;
      const canTransition =
        resolved.enabled &&
        !prefersReducedMotion() &&
        typeof doc.startViewTransition === 'function';

      activeTransition?.skipTransition();
      activeTransition = undefined;

      if (!canTransition) {
        await performDomSwap(false);
        document.dispatchEvent(new CustomEvent<LithonoTransitionEventDetail>('lithono:after-swap', { detail: baseDetail }));
        return () => {
          document.dispatchEvent(
            new CustomEvent<LithonoTransitionEventDetail>('lithono:transition-finished', {
              detail: { ...baseDetail, types: [], skipped: true },
            })
          );
        };
      }

      const finalTypes = [...new Set(baseDetail.types.filter(Boolean))];
      const transitionDetail: LithonoTransitionEventDetail = { ...baseDetail, types: finalTypes };
      let updateInvoked = false;
      const runUpdate = async () => {
        updateInvoked = true;
        await performDomSwap(true);
        document.dispatchEvent(
          new CustomEvent<LithonoTransitionEventDetail>('lithono:after-swap', { detail: transitionDetail })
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

      const readySettled = Promise.resolve(transition.ready).then(
        () => {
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

      let releaseFinished!: () => void;
      const afterNavigation = new Promise<void>((resolve) => {
        releaseFinished = resolve;
      });

      void Promise.all([readySettled, finishedSettled, afterNavigation]).then(([readySkipped, finishedFailed]) => {
        if (activeTransition === transition) {
          activeTransition = undefined;
          delete document.documentElement.dataset.lithonoTransition;
        }
        document.dispatchEvent(
          new CustomEvent<LithonoTransitionEventDetail>('lithono:transition-finished', {
            detail: { ...transitionDetail, transition, skipped: readySkipped || finishedFailed },
          })
        );
      });

      try {
        await transition.updateCallbackDone;
      } catch (error) {
        releaseFinished();
        throw error;
      }
      return releaseFinished;
    };

    try {
      const mountedLayouts = samePage
        ? []
        : [...document.querySelectorAll('[data-lithono-layout-id]')]
            .map((el) => el.getAttribute('data-lithono-layout-id'))
            .filter((id): id is string => Boolean(id));
      const response = await fetch(url, {
        signal: AbortSignal.any([controller.signal, stateSignal()]),
        headers: samePage
          ? { Accept: `${streamMediaType}, application/json`, 'X-Lithono-Revalidate': '1' }
          : {
              Accept: `${streamMediaType}, text/html`,
              ...(mountedLayouts.length
                ? {
                    'X-Lithono-Mounted-Layouts': mountedLayouts.join(','),
                    'X-Lithono-From': previous.path,
                    'X-Lithono-Auth-Key': computeAuthKey(previous.user, previous.session),
                  }
                : {}),
            },
      });
      if (!response.ok) throw new Error(`Navigation failed (${response.status})`);
      if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
      if (samePage && response.redirected && new URL(response.url).pathname !== url.pathname) {
        await navigate(response.url, options);
        return;
      }
      let finalizeTransition: () => void;
      if (samePage && (isStreamResponse(response) || response.headers.get('Content-Type')?.includes('application/json'))) {
        const commit = await readRefresh(response, url.href, stateRequest);
        if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
        let ranScrollInTransition = false;
        finalizeTransition = await executeSwap(url.href, previous.viewTransitions, async (usingViewTransition) => {
          if (!options.popstate) history[options.replace ? 'replaceState' : 'pushState'](history.state, '', url);
          commit();
          if (usingViewTransition) {
            const hosts = [...document.querySelectorAll('[data-lithono-layout], [data-lithono-page]')];
            await Promise.all(
              hosts.map((host) => (host as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete)
            );
            applyScroll(url.hash, false);
            ranScrollInTransition = true;
          }
        });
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
        if (Array.isArray(data.layouts)) {
          data.layouts = data.layouts.map((entry) => {
            if (!entry.retained) return entry;
            const prev = previous.layouts?.find((l) => l.id === entry.id);
            let mergedData = prev?.data;
            if (
              entry.patch &&
              prev?.data &&
              typeof prev.data === 'object' &&
              !Array.isArray(prev.data) &&
              entry.data &&
              typeof entry.data === 'object' &&
              !Array.isArray(entry.data)
            ) {
              mergedData = { ...(prev.data as Record<string, unknown>), ...(entry.data as Record<string, unknown>) };
            } else if (entry.patch && entry.data !== undefined) {
              mergedData = entry.data;
            }
            return { id: entry.id, data: mergedData };
          });
          data.layoutData = data.layouts.map((l) => l.data);
        }
        const currentLayouts = [...document.querySelectorAll('[data-lithono-layout-id]')];
        const nextLayouts = [...next.querySelectorAll('[data-lithono-layout-id]')];
        let common = 0;
        while (
          common < currentLayouts.length &&
          common < nextLayouts.length &&
          currentLayouts[common]!.getAttribute('data-lithono-layout-id') ===
            nextLayouts[common]!.getAttribute('data-lithono-layout-id')
        ) {
          common++;
        }
        const oldOutlet = currentLayouts[common] ?? document.querySelector(previous.pageTag);
        const newOutlet = nextLayouts[common] ?? next.querySelector(data.pageTag);
        if (!oldOutlet || !newOutlet) throw new Error('Missing route outlet');
        if (request !== generation || !isStateRequestCurrent(stateRequest)) return;
        const destination = new URL(response.url);
        destination.hash = url.hash;
        data.url = destination.href;
        data.path = destination.pathname;
        streamId = data.streamId;

        let ranScrollInTransition = false;
        finalizeTransition = await executeSwap(
          destination.href,
          data.viewTransitions ?? previous.viewTransitions,
          async (usingViewTransition) => {
            const pendingStyles = mergeRouteStylesheets(next.head);
            if (!options.popstate) {
              history[options.replace ? 'replaceState' : 'pushState'](history.state, '', destination);
            }
            setLithonoData(data, stateRequest);
            const fragment = document.createElement('template');
            // setHTMLUnsafe parses declarative shadow roots before custom elements upgrade.
            const container = document.createElement('div');
            if (typeof container.setHTMLUnsafe === 'function') container.setHTMLUnsafe(newOutlet.outerHTML);
            else {
              fragment.innerHTML = newOutlet.outerHTML;
              container.append(fragment.content);
              for (const template of container.querySelectorAll<HTMLTemplateElement>('template[shadowrootmode]')) {
                template.parentElement!.attachShadow({ mode: 'open' }).append(template.content);
                template.remove();
              }
            }
            oldOutlet.replaceWith(...container.childNodes);
            document.title = next.title;
            const description = next.head.querySelector('meta[name="description"]');
            document.head.querySelector('meta[name="description"]')?.remove();
            if (description) document.head.append(document.importNode(description, true));
            enhance();
            applyRevalidate(data, stateRequest);
            if (usingViewTransition) {
              if (pendingStyles.length) await Promise.all(pendingStyles);
              applyScroll(url.hash, false);
              ranScrollInTransition = true;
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
      document.dispatchEvent(new CustomEvent('lithono:navigation', { detail: { url: location.href } }));
      finalizeTransition();
      if (updates && streamId) {
        document.documentElement.removeAttribute('data-lithono-navigating');
        for await (const frame of updates) {
          if (!isStateRequestCurrent(stateRequest)) break;
          if ('region' in frame) appendRegion(streamId, frame);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && isStateRequestCurrent(stateRequest)) {
        document.dispatchEvent(new CustomEvent('lithono:navigation-error', { detail: { error, href } }));
        let notice = document.getElementById('lithono-navigation-error');
        if (!notice) {
          notice = document.createElement('p');
          notice.id = 'lithono-navigation-error';
          notice.className = 'notice';
          notice.setAttribute('role', 'alert');
          document.body.append(notice);
        }
        notice.replaceChildren('Unable to load this page. ', Object.assign(document.createElement('a'), { href, textContent: 'Retry' }));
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

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-lithono-native') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.searchParams.has('_action')) return;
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
    if (method.toLowerCase() !== 'get' || form.hasAttribute('data-lithono-native') || (target && target !== '_self')) return;
    const url = new URL(submitter?.getAttribute('formaction') ?? form.action, location.href);
    if (url.origin !== location.origin || url.searchParams.has('_action')) return;
    url.search = '';
    for (const [key, value] of new FormData(form, submitter)) url.searchParams.append(key, typeof value === 'string' ? value : value.name);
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
