import type { Auth } from 'better-auth';
import type { Context, Hono } from 'hono';
import { HttpError, redirect, safeRedirectPath } from '../define.ts';
export { safeRedirectPath };
import { wantsJson } from '../server/actions.ts';
import type { LithonoPlugin, RequestContext } from '../types.ts';

export interface LithonoUser {
  id: string;
  email: string;
  name: string;
  [key: string]: unknown;
}

export interface LithonoSession {
  id: string;
  userId: string;
  [key: string]: unknown;
}

export interface LithonoAuthApi {
  signInEmail(
    ctx: RequestContext,
    input: { email: string; password: string; rememberMe?: boolean }
  ): Promise<unknown>;
  signUpEmail(
    ctx: RequestContext,
    input: { email: string; password: string; name: string; [key: string]: unknown }
  ): Promise<unknown>;
  signOut(ctx: RequestContext): Promise<unknown>;
  /**
   * Invoke any Better Auth server API operation while forwarding request headers,
   * copying Set-Cookie headers onto the Hono response, and mapping APIError to HttpError.
   */
  call<TResult = unknown>(
    ctx: RequestContext,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fn: (api: Auth<any>['api'], headers: Headers) => Promise<TResult>
  ): Promise<unknown>;
  /** Underlying Better Auth API for plugin/provider methods (e.g. admin, password reset). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly api: Auth<any>['api'];
}

declare module 'lithono' {
  interface Locals {
    user?: LithonoUser | null;
    session?: LithonoSession | null;
    auth?: LithonoAuthApi;
  }
}

export type AuthProvider =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | Auth<any>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | ((c: Context) => Auth<any> | Promise<Auth<any>>);

export interface AuthPluginOptions {
  /** Static Better Auth instance, or a per-request factory for edge/D1 bindings. */
  auth: AuthProvider;
  basePath?: string;
  migrate?: boolean;
  /** Optional wrapper around Better Auth's HTTP handler on `basePath` and `basePath/*`. */
  aroundHandler?: (
    c: Context,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    auth: Auth<any>,
    next: () => Promise<Response>
  ) => Response | Promise<Response>;
}

function applyHeaders(c: Context, headers?: Headers) {
  if (!headers) return;
  const cookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (cookies.length) {
    for (const cookie of cookies) {
      c.header('Set-Cookie', cookie, { append: true });
    }
    return;
  }
  const single = headers.get('set-cookie');
  if (single) c.header('Set-Cookie', single, { append: true });
}

interface BetterAuthApiErrorLike {
  statusCode?: number;
  status?: number | string;
  message?: string;
  body?: { message?: string };
}

function isAuthApiError(value: unknown): value is BetterAuthApiErrorLike {
  if (!value || typeof value !== 'object') return false;
  const err = value as { name?: unknown; statusCode?: unknown; body?: unknown };
  if (err.name === 'APIError') return true;
  return value instanceof Error && typeof err.statusCode === 'number';
}

function authErrorStatus(err: BetterAuthApiErrorLike): number {
  if (typeof err.statusCode === 'number') return err.statusCode;
  if (typeof err.status === 'number') return err.status;
  return 400;
}

function authErrorMessage(err: BetterAuthApiErrorLike): string {
  return err.body?.message || err.message || 'Auth failed';
}

function unwrapAuthResult(c: Context, result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const record = result as { headers?: Headers; response?: unknown };
  if (record.headers instanceof Headers) applyHeaders(c, record.headers);
  if ('response' in record) {
    if (isAuthApiError(record.response)) {
      throw new HttpError(authErrorStatus(record.response), authErrorMessage(record.response));
    }
    return record.response;
  }
  return result;
}

function rethrowAuth(error: unknown): never {
  if (isAuthApiError(error)) {
    throw new HttpError(authErrorStatus(error), authErrorMessage(error));
  }
  throw error;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function createAuthApi(auth: Auth<any>): LithonoAuthApi {
  return {
    api: auth.api,
    async signInEmail(ctx, input) {
      try {
        const result = await auth.api.signInEmail({
          body: input,
          headers: ctx.request.headers,
          returnHeaders: true,
        });
        return unwrapAuthResult(ctx.c, result);
      } catch (error) {
        rethrowAuth(error);
      }
    },
    async signUpEmail(ctx, input) {
      try {
        const result = await auth.api.signUpEmail({
          body: input,
          headers: ctx.request.headers,
          returnHeaders: true,
        });
        return unwrapAuthResult(ctx.c, result);
      } catch (error) {
        rethrowAuth(error);
      }
    },
    async signOut(ctx) {
      try {
        const result = await auth.api.signOut({
          headers: ctx.request.headers,
          returnHeaders: true,
        });
        return unwrapAuthResult(ctx.c, result);
      } catch (error) {
        rethrowAuth(error);
      }
    },
    async call(ctx, fn) {
      try {
        const result = await fn(auth.api, ctx.request.headers);
        return unwrapAuthResult(ctx.c, result);
      } catch (error) {
        rethrowAuth(error);
      }
    },
  };
}

export function requireUser(
  ctx: Pick<RequestContext, 'user' | 'c' | 'url'>,
  options?: { redirectTo?: string }
) {
  if (ctx.user) return ctx.user;
  if (wantsJson(ctx.c)) {
    throw new HttpError(401, 'Unauthorized');
  }
  const next = encodeURIComponent(`${ctx.url.pathname}${ctx.url.search}`);
  const target = options?.redirectTo ?? `/login?next=${next}`;
  redirect(target);
}

export function authPlugin(options: AuthPluginOptions): LithonoPlugin {
  const { auth: authProvider, basePath = '/api/auth', migrate = false } = options;
  const staticAuth = typeof authProvider === 'function' ? undefined : authProvider;
  const staticHelpers = staticAuth ? createAuthApi(staticAuth) : undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requestCache = new WeakMap<Request, Promise<Auth<any>>>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function resolveAuth(c: Context): Promise<Auth<any>> | Auth<any> {
    if (staticAuth) return staticAuth;
    const cached = requestCache.get(c.req.raw);
    if (cached) return cached;
    const pending = Promise.resolve(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (authProvider as (ctx: Context) => Auth<any> | Promise<Auth<any>>)(c)
    );
    requestCache.set(c.req.raw, pending);
    return pending;
  }

  async function handleAuthRoute(c: Context): Promise<Response> {
    const auth = await resolveAuth(c);
    const invoke = () => Promise.resolve(auth.handler(c.req.raw));

    if (options.aroundHandler) {
      return options.aroundHandler(c, auth, invoke);
    }

    return invoke();
  }

  return {
    name: 'lithono-auth',
    async ready() {
      if (!migrate) return;
      if (!staticAuth) {
        throw new Error(
          'Lithono: authPlugin({ migrate: true }) requires a static auth instance; run migrations externally (e.g. wrangler d1 migrations apply) for per-request auth factories.'
        );
      }
      const migrationModuleId = ['better-auth', 'db', 'migration'].join('/');
      const { getMigrations } = (await import(/* @vite-ignore */ migrationModuleId)) as {
        getMigrations: (opts: unknown) => Promise<{ runMigrations: () => Promise<void> }>;
      };
      const { runMigrations } = await getMigrations(staticAuth.options);
      await runMigrations();
    },
    configure(app: Hono) {
      app.all(basePath, handleAuthRoute);
      app.all(`${basePath}/*`, handleAuthRoute);
    },
    async locals(c) {
      const auth = await resolveAuth(c);
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      return {
        user: (session?.user as LithonoUser | undefined) ?? null,
        session: (session?.session as LithonoSession | undefined) ?? null,
        auth: staticHelpers ?? createAuthApi(auth),
      };
    },
  };
}
