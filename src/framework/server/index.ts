import './dom-shim.ts';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import type { Context, ExecutionContext } from 'hono';
import { html, unsafeStatic } from 'lit/static-html.js';
import { renderLight } from '@lit-labs/ssr-client/directives/render-light.js';
import type {
  ActionFailureContext,
  HistoryCacheConfig,
  InlinePolicy,
  LithonoData,
  LithonoPlugin,
  Locals,
  PageMeta,
  PrefetchConfig,
  RequestContext,
  SchemaOptions,
  SpeculationRulesConfig,
  ViewTransitionsConfig,
} from '../types.ts';
import { HttpError } from '../define.ts';
import { setJsonSchemaProvider } from '../fields.ts';
import {
  discoverLazyRoutes,
  discoverRoutes,
  resolveLazyRoute,
  type ResolvedRoute,
} from './routes.ts';
import {
  actionFailureResponse,
  dispatchAction,
  mapParams,
  pageUrlForRevalidate,
  readActionRequest,
  toActionDescriptors,
  toActionMeta,
  wantsJson,
} from './actions.ts';
import {
  buildElementRegistry,
  ensureServerElements,
  registerServerElements,
  toPublicModulePath,
} from './elements.ts';
import { renderPageTemplate } from './render.ts';
import { resolvePageAssets } from './assets.ts';
import { extractRegions, regionFrames, type RegionJob } from './regions.ts';
import type { RegionFrame } from '../streaming.ts';
import { streamMediaType } from '../streaming.ts';
import { escapeHtml } from './document.ts';
import { frameResponse, streamPageResponse } from './shell.ts';
import * as discover from './discover.ts';
import { productionDocument } from './production.ts';
import { jsonData, runWithSsrData } from './ssr-data.ts';

/** Select authentication data that may cross the server/browser boundary.
 * This does not configure an auth provider or replace server-side authorization.
 */
export interface LithonoAuthOptions {
  /** Defaults to null. Return only JSON-safe fields needed by the UI. */
  publicUser?: (ctx: RequestContext) => LithonoData['user'] | Promise<LithonoData['user']>;
  /** Defaults to null; authentication cookies and full server locals are unaffected. */
  publicSession?: (ctx: RequestContext) => unknown | Promise<unknown>;
}

export interface LithonoAppOptions {
  locals?: (c: Context) => Locals | Promise<Locals>;
  auth?: LithonoAuthOptions;
  head?: { lang?: string };
  plugins?: LithonoPlugin[];
  schema?: SchemaOptions;
  inline?: InlinePolicy;
  viewTransitions?: ViewTransitionsConfig;
  historyCache?: HistoryCacheConfig;
  prefetch?: PrefetchConfig;
  speculationRules?: SpeculationRulesConfig;
  /** Enable per-request HTTP logging middleware (defaults to `true` in development, `false` in production). */
  logging?: boolean;
  buildId?: string;
  /** Additional canonical origins accepted by same-origin action checks behind reverse proxies (e.g. `['https://app.example.com']`). */
  trustedOrigins?: string[];
}

async function collectLocals(
  c: Context,
  plugins: LithonoPlugin[],
  options: LithonoAppOptions
): Promise<Locals> {
  const merged: Locals = {} as Locals;
  for (const plugin of plugins) {
    if (plugin.locals) {
      Object.assign(merged, await plugin.locals(c));
    }
  }
  if (options.locals) {
    Object.assign(merged, await options.locals(c));
  }
  return merged;
}

function buildRequestContext(
  c: Context,
  params: Record<string, string>,
  locals: Locals,
  extra?: { error?: unknown; url?: URL }
): RequestContext {
  return {
    ...locals,
    params,
    url: extra?.url ?? new URL(c.req.url),
    request: c.req.raw,
    c,
    error: extra?.error,
  };
}

async function handleError(c: Context, error: unknown) {
  if (error instanceof Response) return error;
  if (error instanceof Error && error.cause instanceof Response) return error.cause;
  if (error instanceof HttpError) {
    return c.newResponse(error.expose ? error.message : 'Request failed', {
      status: error.status as never,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  console.error(error);
  c.header('X-Content-Type-Options', 'nosniff');
  return c.text('Internal Server Error', 500);
}

const EMPTY_ACTIONS = Object.freeze({}) as ReturnType<typeof toActionDescriptors>;
const EMPTY_ACTION_META = Object.freeze({}) as ReturnType<typeof toActionMeta>;

function candidateTagsForRegistry(registry: ReturnType<typeof buildElementRegistry>): string[] {
  const tags: string[] = [];
  for (const entry of registry.values()) {
    if (entry.tag.includes('-') && (entry.clientOnly || !customElements.get(entry.tag))) {
      tags.push(entry.tag);
    }
  }
  return tags;
}

async function runMiddlewareChain(
  middlewares: import('hono').MiddlewareHandler[],
  c: Context,
  finalHandler: () => Promise<Response>
): Promise<Response> {
  if (middlewares.length === 0) return finalHandler();
  let lastIndex = -1;
  async function dispatch(index: number): Promise<void> {
    if (index <= lastIndex) {
      throw new Error('next() called multiple times');
    }
    lastIndex = index;
    if (index === middlewares.length) {
      c.res = await finalHandler();
      return;
    }
    const mw = middlewares[index]!;
    const result = await mw(c, () => dispatch(index + 1));
    if (result instanceof Response) {
      c.res = result;
    }
  }
  await dispatch(0);
  return c.res;
}

const staticRouteTemplateTags = new WeakMap<ResolvedRoute, string[]>();
function cachedTemplateTags(route: ResolvedRoute): string[] {
  const cached = staticRouteTemplateTags.get(route);
  if (cached) return cached;
  const tags = collectTemplateTags(route);
  staticRouteTemplateTags.set(route, tags);
  return tags;
}

const lazyRouteCache = new WeakMap<ResolvedRoute, Promise<void>>();
async function ensureRouteElements(
  route: ResolvedRoute,
  registry: ReturnType<typeof buildElementRegistry>,
  lazyMode: boolean
): Promise<void> {
  if (!lazyMode) return;
  let pending = lazyRouteCache.get(route);
  if (!pending) {
    pending = ensureServerElements(cachedTemplateTags(route), registry).then(() => {});
    lazyRouteCache.set(route, pending);
  }
  await pending;
}

function collectStyles(
  route: ResolvedRoute,
  extra?: { tagName: string; lithonoStyles: string[] }[]
): string[] {
  const styles = new Set<string>();
  for (const layout of route.layouts) {
    for (const href of layout.element.lithonoStyles) styles.add(href);
  }
  for (const href of route.pageElement?.lithonoStyles ?? []) styles.add(href);
  for (const item of extra ?? []) {
    for (const href of item.lithonoStyles) styles.add(href);
  }
  return [...styles];
}

function collectTemplateTags(route: ResolvedRoute): string[] {
  const tags = new Set<string>();
  for (const tag of route.pageElement?.childTags ?? []) tags.add(tag);
  for (const layout of route.layouts) {
    for (const tag of layout.element.childTags ?? []) tags.add(tag);
  }
  return [...tags];
}

function expandHydratedElementTags(
  tags: Iterable<string>,
  routeShellTags?: ReadonlySet<string>
): string[] {
  const seen = new Set<string>();
  const queue = [...tags];
  while (queue.length) {
    const tag = queue.pop();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    if (routeShellTags?.has(tag)) continue;
    const ctor = customElements.get(tag) as
      { hydrate?: boolean; lithonoChildTags?: string[] } | undefined;
    if (ctor?.hydrate === false) continue;
    for (const child of ctor?.lithonoChildTags ?? []) queue.push(child);
  }
  return [...seen];
}

function collectHydrateModules(
  route: ResolvedRoute,
  renderedTags: string[],
  registry: ReturnType<typeof buildElementRegistry>
) {
  const shellTags = new Set<string>([
    ...(route.pageElement ? [route.pageElement.tagName] : []),
    ...route.layouts.map((l) => l.element.tagName),
  ]);
  const tags = expandHydratedElementTags(
    [
      ...renderedTags,
      ...(route.hydrate ? (route.pageElement?.childTags ?? []) : []),
      ...route.layouts.filter((l) => l.element.hydrate).flatMap((l) => l.element.childTags ?? []),
    ],
    shellTags
  );
  const modules: string[] = [];
  if (route.hydrate && route.pageElement) {
    modules.push(toPublicModulePath(route.pageElement.moduleId));
  }
  for (const layout of route.layouts) {
    if (layout.element.hydrate) {
      modules.push(toPublicModulePath(layout.element.moduleId));
    }
  }
  for (const tag of tags) {
    const entry = registry.get(tag);
    const ctor = customElements.get(tag) as { hydrate?: boolean } | undefined;
    const isPageHtml = Boolean(
      entry && entry.id.endsWith('.html') && entry.id.includes('/src/pages/')
    );
    if (entry && !isPageHtml && (entry.clientOnly || ctor?.hydrate !== false))
      modules.push(toPublicModulePath(entry.id));
  }
  return [...new Set(modules)];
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

interface LayoutNavigationContext {
  mountedLayouts: string[];
  fromPath?: string;
  clientAuthKey?: string;
}

function buildTree(
  route: ResolvedRoute,
  pageData: unknown,
  layoutData: unknown[],
  params: Record<string, string>,
  ctx: RequestContext,
  actions: ReturnType<typeof toActionDescriptors>,
  publicData: Pick<LithonoData, 'user' | 'session'>,
  failure?: ActionFailureContext,
  element = route.pageElement,
  retainedLayouts?: boolean[]
) {
  if (!element) {
    throw new Error(`Lithono: ${route.filePath} is missing a page.html`);
  }
  const pageTag = unsafeStatic(element.tagName);
  let tree = html`<${pageTag} .data=${pageData} .params=${params} .url=${ctx.url} .descriptors=${actions} .failure=${failure} .path=${ctx.url.pathname} .session=${publicData.session}>${renderLight()}</${pageTag}>`;

  for (let i = route.layouts.length - 1; i >= 0; i--) {
    const layout = route.layouts[i];
    if (!layout) continue;
    const id = layoutIdentity(layout.filePath);
    if (retainedLayouts?.[i]) {
      tree = html`
        <div data-lithono-layout-id=${id}>${tree}</div>
      `;
      continue;
    }
    const tag = unsafeStatic(layout.element.tagName);
    tree = html`<${tag} data-lithono-layout-id=${id} .data=${layoutData[i]} .params=${params} .url=${ctx.url} .path=${ctx.url.pathname} .pageChildren=${tree}>${renderLight()}</${tag}>`;
  }
  return tree;
}

function layoutIdentity(filePath: string): string {
  const path = filePath.replaceAll('\\', '/');
  return path
    .split('/src/pages/')
    .at(-1)!
    .replace(/\.(html|ts)$/, '');
}

async function loadState(
  route: ResolvedRoute,
  ctx: RequestContext,
  options: LithonoAppOptions,
  failure?: ActionFailureContext,
  jobs: RegionJob[] = [],
  navOpts?: LayoutNavigationContext
) {
  const user = jsonData((await options.auth?.publicUser?.(ctx)) ?? null, 'auth.publicUser');
  const session = jsonData(
    (await options.auth?.publicSession?.(ctx)) ?? null,
    'auth.publicSession'
  );
  const currentAuthKey = computeAuthKey(user, session);

  const retainedFlags = route.layouts.map(() => false);
  if (navOpts && navOpts.mountedLayouts.length > 0 && navOpts.clientAuthKey === currentAuthKey) {
    for (let i = 0; i < route.layouts.length; i++) {
      const layout = route.layouts[i];
      if (!layout) break;
      if (layoutIdentity(layout.filePath) !== navOpts.mountedLayouts[i]) break;
      if (layout.module.revalidate === 'always') break;
      if (layout.module.shouldRevalidate) {
        const should = await layout.module.shouldRevalidate({
          ...ctx,
          fromPath: navOpts.fromPath,
          toPath: ctx.url.pathname,
        });
        if (should) break;
      }
      retainedFlags[i] = true;
    }
  }

  const layoutPromises = route.layouts.map((layout, index) => {
    if (retainedFlags[index]) {
      return layout.module.refresh ? layout.module.refresh(ctx) : Promise.resolve(undefined);
    }
    return layout.module.loader?.(ctx);
  });

  const loaded = await Promise.all([...layoutPromises, route.page.loader?.(ctx)]);
  const layoutData = jsonData(loaded.slice(0, -1), 'layout loaders');
  const actions = route.page.actions
    ? toActionMeta(route.page.actions, route.page.mcp)
    : EMPTY_ACTION_META;
  return {
    data: jsonData(extractRegions(loaded.at(-1), route.page.regions, jobs), 'page loader'),
    layoutData,
    retainedFlags,
    ...(jobs.length ? { streamId: crypto.randomUUID() } : {}),
    layouts: route.layouts.map((layout, index) => {
      const id = layoutIdentity(layout.filePath);
      if (retainedFlags[index]) {
        return layout.module.refresh
          ? { id, data: layoutData[index], retained: true, patch: true }
          : { id, data: undefined, retained: true };
      }
      return { id };
    }),
    params: ctx.params,
    path: ctx.url.pathname,
    url: ctx.url.href,
    failure: failure ? jsonData(failure, 'action failure') : null,
    actions,
    ...(route.page.mcp !== undefined ? { mcp: route.page.mcp } : {}),
    ...(options.buildId ? { buildId: options.buildId } : {}),
    user,
    session,
  };
}

async function collectRefresh<T>(state: T, updates?: ReturnType<typeof regionFrames>) {
  if (!updates) return state;
  const regionUpdates: RegionFrame[] = [];
  for await (const frame of updates.frames) regionUpdates.push(frame);
  return { ...state, regionUpdates };
}

function createRegionRenderer(
  state: Awaited<ReturnType<typeof loadState>>,
  registry: ReturnType<typeof buildElementRegistry>,
  knownTags = new Set<string>()
) {
  return async function renderRegion(template: unknown) {
    const rendered = await runWithSsrData({ ...state, failure: state.failure ?? undefined }, () =>
      renderPageTemplate(template)
    );
    const added = expandHydratedElementTags(rendered.elements).filter((tag) => !knownTags.has(tag));
    for (const tag of added) knownTags.add(tag);
    const modules: Record<string, string> = {};
    const styles = new Set<string>();
    for (const tag of added) {
      const ctor = customElements.get(tag) as
        { hydrate?: boolean; lithonoStyles?: string[] } | undefined;
      for (const style of ctor?.lithonoStyles ?? []) styles.add(style);
      const entry = registry.get(tag);
      if (entry && ctor?.hydrate !== false) modules[tag] = toPublicModulePath(entry.id);
    }
    const moduleIds = Object.values(modules);
    if (!moduleIds.length && !styles.size) return rendered.chunks.join('');
    const assets = resolvePageAssets(moduleIds, registry, [...styles]);
    const links = assets.stylesheets
      .map((href) => `<link data-lithono-region-style rel="stylesheet" href="${escapeHtml(href)}">`)
      .join('');
    const imports = moduleIds.length
      ? `<template data-lithono-modules="${escapeHtml(JSON.stringify(modules))}"></template>`
      : '';
    return links + imports + rendered.chunks.join('');
  };
}

async function renderRoute(
  c: Context,
  route: ResolvedRoute,
  params: Record<string, string>,
  locals: Locals,
  registry: ReturnType<typeof buildElementRegistry>,
  options: LithonoAppOptions,
  failure?: ActionFailureContext,
  status = 200,
  error?: unknown,
  lazyElements = false
) {
  const ctx = buildRequestContext(c, params, locals, {
    error,
    url: failure ? pageUrlForRevalidate(c) : undefined,
  });
  const isRevalidateRequest =
    c.req.header('X-Lithono-Revalidate') === '1' ||
    (wantsJson(c) && Boolean(c.req.header('X-Lithono-Revalidate')));
  const mountedHeader = c.req.header('X-Lithono-Mounted-Layouts');
  const navOpts: LayoutNavigationContext | undefined =
    !isRevalidateRequest && !failure && mountedHeader
      ? {
          mountedLayouts: mountedHeader
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          fromPath: c.req.header('X-Lithono-From') || undefined,
          clientAuthKey: c.req.header('X-Lithono-Auth-Key') ?? '',
        }
      : undefined;

  const jobs: RegionJob[] = [];
  const state = await loadState(route, ctx, options, failure, jobs, navOpts);
  const knownTags = new Set<string>();
  const renderRegion = createRegionRenderer(state, registry, knownTags);
  const updates = jobs.length ? regionFrames(jobs, c.req.raw.signal, renderRegion) : undefined;

  const existingVary = c.res.headers.get('Vary');
  const varyValues = new Set(
    (existingVary ? existingVary.split(',') : []).map((v) => v.trim()).filter(Boolean)
  );
  varyValues.add('X-Lithono-Mounted-Layouts');
  varyValues.add('X-Lithono-Auth-Key');

  if (isRevalidateRequest) {
    varyValues.add('Accept');
    varyValues.add('X-Lithono-Revalidate');
    c.header('Vary', [...varyValues].join(', '));
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    if (updates && c.req.header('Accept')?.includes(streamMediaType)) {
      return frameResponse(c, { state }, updates);
    }
    return c.json(await collectRefresh(state, updates));
  }

  c.header('Vary', [...varyValues].join(', '));

  const pageData = state.data;
  const layoutData = state.layoutData;

  const meta: PageMeta = route.page.meta
    ? (
        route.page.meta as (ctx: {
          data: unknown;
          params: Record<string, string>;
          url: URL;
          error?: unknown;
        }) => PageMeta
      )({
        data: pageData,
        params,
        url: ctx.url,
        ...(error !== undefined ? { error } : {}),
      })
    : { title: 'Lithono' };

  const actions = route.page.actions
    ? toActionDescriptors(ctx.url.pathname, route.page.actions, route.page.mcp)
    : EMPTY_ACTIONS;
  const publicData = { user: state.user, session: state.session };
  const template = buildTree(
    route,
    pageData,
    layoutData,
    params,
    ctx,
    actions,
    publicData,
    state.failure ?? undefined,
    route.pageElement,
    state.retainedFlags
  );
  const ssrState = {
    ...state,
    failure: state.failure ?? undefined,
    route: route.pattern,
    pageTag: route.pageElement?.tagName ?? '',
    layoutTags: route.layouts.map((layout) => layout.element.tagName),
    hydrate: route.hydrate,
  };
  let rendered = await runWithSsrData(ssrState, () =>
    renderPageTemplate(template, { candidateTags: candidateTagsForRegistry(registry) })
  );
  if (lazyElements) {
    const newlyLoaded = await ensureServerElements(rendered.elements, registry);
    if (newlyLoaded) {
      rendered = await runWithSsrData(ssrState, () =>
        renderPageTemplate(template, { candidateTags: candidateTagsForRegistry(registry) })
      );
    }
  }
  const shellTags = new Set<string>([
    ...(route.pageElement ? [route.pageElement.tagName] : []),
    ...route.layouts.map((l) => l.element.tagName),
  ]);
  const elementTags = expandHydratedElementTags(
    [
      ...rendered.elements,
      ...(route.hydrate ? (route.pageElement?.childTags ?? []) : []),
      ...route.layouts.filter((l) => l.element.hydrate).flatMap((l) => l.element.childTags ?? []),
    ],
    shellTags
  );
  for (const tag of elementTags) knownTags.add(tag);
  const styles = collectStyles(
    route,
    elementTags.map((tag) => {
      const ctor = customElements.get(tag) as { lithonoStyles?: string[] } | undefined;
      return { tagName: tag, lithonoStyles: ctor?.lithonoStyles ?? [] };
    })
  );
  const hydrateModules = collectHydrateModules(route, rendered.elements, registry);
  const assets = resolvePageAssets(hydrateModules, registry, styles);

  const anyRenderedUsesPageData = elementTags.some((tag) => {
    const ctor = customElements.get(tag) as { lithonoUsesPageData?: boolean } | undefined;
    return Boolean(ctor?.lithonoUsesPageData);
  });
  let serializedPageData = pageData;
  const clientDataKeys = route.pageElement?.clientDataKeys;
  if (
    !route.hydrate &&
    Array.isArray(clientDataKeys) &&
    !anyRenderedUsesPageData &&
    pageData !== null &&
    typeof pageData === 'object' &&
    !Array.isArray(pageData)
  ) {
    if (clientDataKeys.length === 0) {
      serializedPageData = null;
    } else {
      const record = pageData as Record<string, unknown>;
      const pruned: Record<string, unknown> = {};
      for (const key of clientDataKeys) {
        if (key in record) pruned[key] = record[key];
      }
      serializedPageData = pruned;
    }
  }

  const data: LithonoData = {
    streamId: state.streamId,
    route: route.pattern,
    path: ctx.url.pathname,
    params,
    data: serializedPageData,
    layoutData,
    actions: state.actions,
    elements: hydrateModules,
    hydrationTags: [
      ...new Set([
        ...(route.hydrate && route.pageElement ? [route.pageElement.tagName] : []),
        ...route.layouts
          .filter((layout) => layout.element.hydrate)
          .map((layout) => layout.element.tagName),
        ...elementTags.filter((tag) => {
          const entry = registry.get(tag);
          return entry && hydrateModules.includes(toPublicModulePath(entry.id));
        }),
      ]),
    ],
    pageTag: route.pageElement?.tagName ?? '',
    layoutTags: route.layouts.map((layout) => layout.element.tagName),
    hydrate: route.hydrate,
    ...(route.page.mcp !== undefined ? { mcp: route.page.mcp } : {}),
    ...(options.viewTransitions !== undefined ? { viewTransitions: options.viewTransitions } : {}),
    ...(options.historyCache !== undefined ? { historyCache: options.historyCache } : {}),
    ...(options.prefetch !== undefined ? { prefetch: options.prefetch } : {}),
    ...(route.page.cache === false ? { routeCache: false } : {}),
    ...(options.buildId ? { buildId: options.buildId } : {}),
    ...publicData,
    url: state.url,
    layouts: state.layouts,
    failure: state.failure ?? undefined,
  };

  c.status(status as never);
  return streamPageResponse(c, {
    meta,
    chunks: rendered.chunks,
    updates,
    assets,
    lang: options.head?.lang,
    inline: options.inline,
    viewTransitions: options.viewTransitions,
    speculationRules: options.speculationRules,
    data,
  });
}

async function renderSpecial(
  c: Context,
  route: ResolvedRoute,
  params: Record<string, string>,
  locals: Locals,
  registry: ReturnType<typeof buildElementRegistry>,
  options: LithonoAppOptions,
  which: 'notFound' | 'error',
  status: number,
  error?: unknown
) {
  const special = route[which];
  if (!special?.element) {
    return which === 'notFound'
      ? c.text('Not Found', 404)
      : handleError(c, error ?? new Error('Error'));
  }
  const ghost: ResolvedRoute = {
    ...route,
    page: special.module,
    pageElement: special.element,
    filePath: special.filePath,
    hydrate: special.element.hydrate,
  };
  try {
    return await renderRoute(c, ghost, params, locals, registry, options, undefined, status, error);
  } catch (next) {
    return handleError(c, next);
  }
}

export function createLithonoApp(options: LithonoAppOptions = {}) {
  const app = new Hono();
  const inner = new Hono();
  const plugins = options.plugins ?? [];

  const ready = (async () => {
    setJsonSchemaProvider(options.schema?.toJSONSchema);
    if (
      options.inline === undefined ||
      options.viewTransitions === undefined ||
      options.historyCache === undefined ||
      options.prefetch === undefined ||
      options.speculationRules === undefined ||
      options.logging === undefined ||
      options.buildId === undefined
    ) {
      const config = import.meta.env?.DEV
        ? await (await import('../config.ts')).loadLithonoConfig()
        : productionDocument;
      options.inline ??= config.inline ?? 'hybrid';
      if (options.viewTransitions === undefined && config.viewTransitions !== undefined) {
        options.viewTransitions = config.viewTransitions;
      }
      if (options.historyCache === undefined && config.historyCache !== undefined) {
        options.historyCache = config.historyCache;
      }
      if (options.prefetch === undefined && config.prefetch !== undefined) {
        options.prefetch = config.prefetch;
      }
      if (options.speculationRules === undefined && config.speculationRules !== undefined) {
        options.speculationRules = config.speculationRules;
      }
      if (options.logging === undefined && config.logging !== undefined) {
        options.logging = config.logging;
      }
      if (options.buildId === undefined && productionDocument.buildId) {
        options.buildId = productionDocument.buildId;
      }
    }

    const enableLogging = options.logging ?? Boolean(import.meta.env?.DEV);
    if (enableLogging) {
      inner.use('*', logger());
    }

    for (const plugin of plugins) {
      await plugin.ready?.();
      await plugin.configure?.(inner);
    }

    const loadLazy = (
      discover as {
        loadLazyPageModules?: () => Record<
          string,
          () => Promise<import('./routes.ts').GraphModule>
        >;
      }
    ).loadLazyPageModules;
    const elementModules = discover.loadElementModules();
    const registry = buildElementRegistry(elementModules);

    const handleResolvedRoute = async (
      c: Context,
      route: ResolvedRoute,
      lazyElements: boolean
    ): Promise<Response> => {
      const locals = await collectLocals(c, plugins, options);
      const params = mapParams(c.req.param(), route.paramNames);
      const method = c.req.method;
      const actionRequest =
        (method === 'GET' || method === 'HEAD') && !c.req.url.includes('_action=')
          ? { name: undefined, bodyConsumed: false }
          : await readActionRequest(c);

      try {
        if (route.resource && !actionRequest.name) {
          if (method === 'GET' && route.page.loader) {
            const ctx = buildRequestContext(c, params, locals);
            return c.json(await route.page.loader(ctx));
          }
          return c.text('Not Found', 404);
        }

        if (actionRequest.name) {
          const dispatched = await dispatchAction({
            c,
            actionName: actionRequest.name,
            actions: route.page.actions,
            params,
            locals,
            request: actionRequest,
            trustedOrigins: options.trustedOrigins,
            loaders: async () => {
              const ctx = buildRequestContext(c, params, locals, { url: pageUrlForRevalidate(c) });
              const jobs: RegionJob[] = [];
              const state = await loadState(route, ctx, options, undefined, jobs);
              const updates = jobs.length
                ? regionFrames(jobs, c.req.raw.signal, createRegionRenderer(state, registry))
                : undefined;
              return collectRefresh(state, updates);
            },
          });
          if (dispatched.type === 'failure') {
            if (route.resource || !route.pageElement) {
              return actionFailureResponse(c, dispatched.failure);
            }
            return await renderRoute(
              c,
              route,
              params,
              locals,
              registry,
              options,
              dispatched.failure,
              dispatched.failure.status,
              undefined,
              lazyElements
            );
          }
          return dispatched.response;
        }

        if (route.resource) {
          return c.text('Not Found', 404);
        }

        return await renderRoute(
          c,
          route,
          params,
          locals,
          registry,
          options,
          undefined,
          200,
          undefined,
          lazyElements
        );
      } catch (error) {
        if (error instanceof Response) return error;
        if (error instanceof HttpError && error.status === 404) {
          return renderSpecial(c, route, params, locals, registry, options, 'notFound', 404, error);
        }
        console.error(`Lithono: ${c.req.method} ${c.req.path} failed`, error);
        if (route.error) {
          return renderSpecial(
            c,
            route,
            params,
            locals,
            registry,
            options,
            'error',
            error instanceof HttpError ? error.status : 500,
            error
          );
        }
        return handleError(c, error);
      }
    };

    if (typeof loadLazy === 'function') {
      const lazyRoutes = discoverLazyRoutes(loadLazy());
      const rootDesc = lazyRoutes.find((route) => route.pattern === '/');
      inner.notFound(async (c) => {
        if (rootDesc) {
          const root = await resolveLazyRoute(rootDesc);
          if (root.notFound) {
            await ensureRouteElements(root, registry, true);
            const locals = await collectLocals(c, plugins, options);
            return renderSpecial(c, root, {}, locals, registry, options, 'notFound', 404);
          }
        }
        return c.text('Not Found', 404);
      });
      inner.onError((error, c) => handleError(c, error));

      for (const desc of lazyRoutes) {
        inner.all(desc.honoPath, async (c) => {
          const route = await resolveLazyRoute(desc);
          await ensureRouteElements(route, registry, true);
          return runMiddlewareChain(route.middlewares, c, () =>
            handleResolvedRoute(c, route, true)
          );
        });
      }
    } else {
      const pageModules = await discover.loadPageModules();
      const routes = discoverRoutes(pageModules);
      await registerServerElements(registry);

      inner.notFound(async (c) => {
        const root = routes.find((route) => route.pattern === '/');
        if (root?.notFound) {
          const locals = await collectLocals(c, plugins, options);
          return renderSpecial(c, root, {}, locals, registry, options, 'notFound', 404);
        }
        return c.text('Not Found', 404);
      });
      inner.onError((error, c) => handleError(c, error));

      for (const route of routes) {
        for (const middleware of route.middlewares) {
          inner.all(route.honoPath, middleware);
        }
        inner.all(route.honoPath, (c) => handleResolvedRoute(c, route, false));
      }
    }
  })();

  app.all('*', async (c) => {
    await ready;
    let execCtx: ExecutionContext | undefined;
    try {
      execCtx = c.executionCtx;
    } catch {
      execCtx = undefined;
    }
    return inner.fetch(c.req.raw, c.env, execCtx);
  });

  return app;
}

export type { LithonoPlugin } from '../types.ts';
export { discoverRoutes, fileToRoute } from './routes.ts';
export { buildElementRegistry, tagFromModuleId } from './elements.ts';
export { streamPageResponse } from './shell.ts';
export { installGlobalDomShim } from './dom-shim.ts';
export {
  deriveFields,
  deriveInputSchema,
  deriveSchemaDescription,
  inputSchemaFromFields,
} from '../fields.ts';
