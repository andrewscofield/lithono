import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { StandardSchemaV1 } from './standard-schema.ts';
import type { WebMcpJsonSchema, WebMcpPageConfig, WebMcpToolConfig } from './webmcp/types.ts';

export type { WebMcpJsonSchema, WebMcpPageConfig, WebMcpToolConfig };

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type FieldInputType =
  'text' | 'number' | 'email' | 'url' | 'date' | 'checkbox' | 'password' | 'select' | 'radio';

export interface FieldConstraints {
  required?: boolean;
  type?: FieldInputType;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  step?: number | 'any';
  enum?: string[];
  description?: string;
}

export interface ActionMeta {
  method: HttpMethod;
  fields: Record<string, FieldConstraints>;
  description?: string;
  inputSchema?: WebMcpJsonSchema;
  mcp?: WebMcpToolConfig;
}

/**
 * Per-app request locals. Augment from application code:
 *
 * ```ts
 * declare module 'lithono' {
 *   interface Locals {
 *     db: Db;
 *   }
 * }
 * ```
 */
export interface Locals {}

export interface ActionFailureContext {
  action: string;
  values: Record<string, unknown>;
  issues?: readonly StandardSchemaV1.Issue[];
  error?: string;
  status: number;
}

export interface RequestContext extends Locals {
  params: Record<string, string>;
  url: URL;
  request: Request;
  c: Context;
  error?: unknown;
}

/** Loader/action argument bag. Same as `RequestContext`. */
export type Loader = RequestContext;

export interface ActionRunContext<TInput> extends RequestContext {
  input: TInput;
}

export interface ActionDefinition<
  TSchema extends StandardSchemaV1 | undefined = undefined,
  TOutput = unknown,
> {
  method: HttpMethod;
  input?: TSchema;
  description?: string;
  mcp?: WebMcpToolConfig;
  run: (ctx: ActionRunContext<InferActionInput<TSchema>>) => Promise<TOutput> | TOutput;
}

export type InferActionInput<TSchema> = TSchema extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<TSchema>
  : void;

export type InferActionClient<TActions> = {
  [K in keyof TActions]: TActions[K] extends ActionDefinition<infer TSchema, infer TOutput>
    ? InferActionInput<TSchema> extends void
      ? (input?: FormData) => Promise<TOutput>
      : (input: InferActionInput<TSchema> | FormData) => Promise<TOutput>
    : never;
};

export interface ActionDescriptor {
  name: string;
  method: HttpMethod;
  url: string;
  fields: Record<string, FieldConstraints>;
  description?: string;
  inputSchema?: WebMcpJsonSchema;
  mcp?: WebMcpToolConfig;
  /** Posted values when this action failed validation (SSR re-render). */
  values?: Record<string, unknown>;
  error?: string;
  issue?(name: string): string | undefined;
}

export type ActionView<TActions = Record<string, ActionDefinition>> = {
  [K in keyof TActions]: InferActionClient<TActions>[K] & ActionDescriptor;
};

export interface PageMeta {
  title: string;
  description?: string;
}

export interface PageModule<
  TLoaderData = unknown,
  TActions extends Record<string, ActionDefinition<StandardSchemaV1 | undefined, unknown>> = Record<
    string,
    never
  >,
> {
  loader?: (ctx: RequestContext) => Promise<TLoaderData> | TLoaderData;
  regions?: Record<string, import('./streaming.ts').StreamRegion<never>>;
  actions?: TActions;
  meta?: (ctx: { data: TLoaderData; params: Record<string, string>; url: URL }) => PageMeta;
  /** Experimental/unsupported: true is rejected at startup. Use Node SSR. */
  prerender?: boolean;
  hydrate?: boolean;
  /** Set `false` to opt this route out of the client Back/Forward DOM snapshot cache (`historyCache`). */
  cache?: boolean;
  mcp?: WebMcpPageConfig;
}

export interface LayoutRevalidateContext extends RequestContext {
  fromPath?: string;
  toPath: string;
}

export interface LayoutModule<TLoaderData = unknown> {
  loader?: (ctx: RequestContext) => Promise<TLoaderData> | TLoaderData;
  refresh?: (ctx: RequestContext) => Promise<Partial<TLoaderData>> | Partial<TLoaderData>;
  revalidate?: 'mount' | 'always';
  shouldRevalidate?: (ctx: LayoutRevalidateContext) => boolean | Promise<boolean>;
  hydrate?: boolean;
}

export interface ErrorModule {
  loader?: (ctx: RequestContext) => Promise<unknown> | unknown;
  meta?: (ctx: {
    data: unknown;
    params: Record<string, string>;
    url: URL;
    error?: unknown;
  }) => PageMeta;
}

export type MiddlewareModule = MiddlewareHandler | MiddlewareHandler[];

export interface LithonoElementClass {
  tagName: string;
  hydrate?: boolean;
  lithonoStyles?: string[];
  lithonoChildTags?: string[];
  lithonoClientDataKeys?: string[] | null;
  lithonoUsesPageData?: boolean;
  new (): HTMLElement;
}

export interface LithonoData {
  streamId?: string;
  route: string;
  path: string;
  /** Absolute page URL, including search and hash when supplied by the browser. */
  url?: string;
  failure?: ActionFailureContext;
  params: Record<string, string>;
  data: unknown;
  layoutData: unknown[];
  /** Stable route-relative layout module identities; tags are not identities. */
  layouts?: Array<{ id: string; data?: unknown; retained?: boolean; patch?: boolean }>;
  actions: Record<string, ActionMeta>;
  elements: string[];
  /** Tags with scheduled client definitions; static ancestors must not block enhancement. */
  hydrationTags?: string[];
  pageTag: string;
  layoutTags: string[];
  hydrate: boolean;
  mcp?: WebMcpPageConfig;
  viewTransitions?: ViewTransitionsConfig;
  historyCache?: HistoryCacheConfig;
  prefetch?: PrefetchConfig;
  routeCache?: boolean;
  buildId?: string;
  user?: { id: string; email: string; name: string } | null;
  session?: unknown;
}

export interface ActionFailure {
  error: string;
  message: string;
  issues?: readonly StandardSchemaV1.Issue[];
}

export type RootKind = 'light' | 'host' | 'shadow';

/**
 * CSS delivery policy:
 * - `'hybrid'` (default): links shared layout/library sheets and sheets >= 4 KB for HTTP caching,
 *   while inlining small (< 4 KB) route-specific sheets with `data-lithono-css-href` deduplication.
 * - `'styles'` / `'critical'` / `'all'`: inlines all route stylesheets into `<style data-lithono-css>`.
 * - `'none'`: emits `<link rel="stylesheet">` for all stylesheets.
 */
export type InlinePolicy = 'hybrid' | 'styles' | 'critical' | 'all' | 'none';

export interface ViewTransitionsOptions {
  /** Enable view transitions for client-side route navigation (default: true). */
  enabled?: boolean;
  /** Also wrap same-page revalidation navigations (e.g. query changes) in a view transition (default: false). */
  samePage?: boolean;
  /** Emit `@view-transition { navigation: auto; }` for native cross-document navigations (default: false). */
  crossDocument?: boolean;
  /** Default view transition types applied to navigations when not overridden per link or call. */
  types?: string[];
}

export type ViewTransitionsConfig = boolean | ViewTransitionsOptions;

export interface HistoryCacheOptions {
  /** Enable in-memory Back/Forward DOM snapshot cache (default: true). */
  enabled?: boolean;
  /** Maximum number of detached route snapshots kept in memory (default: 5). */
  maxEntries?: number;
  /** Maximum age in ms before a cached snapshot is treated as stale (default: 300_000 = 5 minutes). */
  maxAgeMs?: number;
}

export type HistoryCacheConfig = boolean | HistoryCacheOptions;

export type PrefetchStrategy = 'hover' | 'tap';

export interface PrefetchOptions {
  /** When to prefetch internal links (`'hover'` = debounced hover/focus + tap; `'tap'` = pointerdown only). Default: `'hover'`. */
  strategy?: PrefetchStrategy;
  /** Hover debounce delay in ms before starting a prefetch request (default: 80). */
  delayMs?: number;
  /** Maximum number of in-flight/cached prefetched responses kept in memory (default: 6). */
  maxEntries?: number;
  /** Maximum age in ms before an unused prefetched response expires and is aborted (default: 15_000). */
  maxAgeMs?: number;
}

export type PrefetchConfig = boolean | PrefetchStrategy | PrefetchOptions;

export interface SpeculationRulesOptions {
  /** Chromium speculation eagerness (default: `'moderate'` — prefetches on hover/pointerdown). */
  eagerness?: 'conservative' | 'moderate' | 'eager';
  /** Additional URL pathname patterns (`href_matches`) to exclude from speculation. */
  excludePaths?: string[];
}

export type SpeculationRulesConfig = boolean | SpeculationRulesOptions;

export interface LithonoPlugin {
  name: string;
  configure?(app: Hono): void | Promise<void>;
  locals?(c: Context): Partial<Locals> | Promise<Partial<Locals>>;
  ready?(): void | Promise<void>;
}

export interface SchemaOptions {
  toJSONSchema?: (schema: unknown) => unknown;
}
