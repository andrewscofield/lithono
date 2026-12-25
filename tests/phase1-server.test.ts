import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type ViteDevServer } from 'vite';
import { LitElement, html } from 'lit';
import { defer, htmlRegion, streamMediaType } from '../src/framework/streaming.ts';
import type { MiddlewareHandler } from 'hono';
import type { GraphModule } from '../src/framework/server/routes.ts';
import type { LithonoAppOptions } from '../src/framework/server/index.ts';
import type { LithonoData } from '../src/framework/types.ts';

// Use Vite's server module loader, as production/dev do, but supply a controlled
// filesystem route graph. Requests exercise createLithonoApp and real Hono/SSR.
let vite: ViteDevServer;
let createApp: typeof import('../src/framework/server/index.ts').createLithonoApp;
let readSsrData: () => LithonoData;
let modules: Record<string, GraphModule>;
const fixtureKey = '__lithonoPhase1Routes';

before(async () => {
  Object.assign(globalThis, { [fixtureKey]: () => modules });
  vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    plugins: [{
      name: 'phase1-fixture-routes',
      enforce: 'pre',
      load(id) {
        if (id.endsWith('/framework/server/discover.ts')) {
          return `export async function loadPageModules() { return globalThis.${fixtureKey}(); }
            export function loadElementModules() { return {}; }`;
        }
      },
    }],
  });
  ({ createLithonoApp: createApp } = await vite.ssrLoadModule('/src/framework/server/index.ts'));
  ({ getLithonoData: readSsrData } = await vite.ssrLoadModule('/src/framework/client/data.ts'));
});

after(async () => {
  await vite?.close();
  Reflect.deleteProperty(globalThis, fixtureKey);
});

function resource(middleware: MiddlewareHandler[], page: GraphModule, options: LithonoAppOptions = {}) {
  modules = {
    '/src/pages/middleware.ts': { default: middleware },
    '/src/pages/page.ts': page,
  };
  return createApp({ inline: 'none', ...options });
}

test('middleware return and c.res short-circuit before locals, loaders or actions', async () => {
  for (const mode of ['return', 'c.res'] as const) {
    let calls = 0;
    const app = resource([async (c) => {
      const response = c.text('blocked', 401);
      if (mode === 'return') return response;
      c.res = response;
    }], {
      loader: () => { calls++; },
      actions: { save: { method: 'POST', run: () => { calls++; } } } as never,
    }, { locals: () => { calls++; return {}; } });
    for (const method of ['GET', 'POST']) {
      const response = await app.request(method === 'GET' ? '/' : '/?_action=save', { method });
      assert.equal(response.status, 401);
      assert.equal(await response.text(), 'blocked');
    }
    assert.equal(calls, 0);
  }
});

test('nested middleware next executes the loader once and unwinds in order', async () => {
  const order: string[] = [];
  const app = resource([
    async (_c, next) => { order.push('outer before'); await next(); order.push('outer after'); },
    async (_c, next) => { order.push('inner before'); await next(); order.push('inner after'); },
  ], { loader: () => { order.push('loader'); return { loaded: true }; } });
  const response = await app.request('/');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { loaded: true });
  assert.deepEqual(order, ['outer before', 'inner before', 'loader', 'inner after', 'outer after']);
});

test('Hono rejects a second next instead of running the loader twice', async () => {
  let loads = 0;
  const app = resource([async (_c, next) => { await next(); await next(); }], {
    loader: () => { loads++; return 'loaded'; },
  });
  const errors: unknown[] = [];
  const old = console.error;
  console.error = (error) => { errors.push(error); };
  try {
    assert.equal((await app.request('/')).status, 500);
    assert.equal(loads, 1);
    assert.match(String(errors[0]), /next\(\) called multiple times/);
  } finally { console.error = old; }
});

test('post-next middleware sees finalized response, adds headers and replaces response', async () => {
  let loads = 0;
  const app = resource([
    async (c, next) => {
      await next();
      c.header('X-After', 'outer');
      assert.equal(c.res.status, 202);
    },
    async (c, next) => {
      c.header('X-Before', 'prepared');
      await next();
      assert.equal(c.res.status, 200);
      assert.deepEqual(await c.res.json(), { loaded: true });
      c.res = c.text('replacement', 202);
    },
  ], { loader: () => { loads++; return { loaded: true }; } });
  const response = await app.request('/');
  assert.equal(response.status, 202);
  assert.equal(await response.text(), 'replacement');
  assert.equal(response.headers.get('X-Before'), 'prepared');
  assert.equal(response.headers.get('X-After'), 'outer');
  assert.equal(loads, 1);
});

test('auth middleware runs before plugin/app locals, actions and refresh loaders', async () => {
  const order: string[] = [];
  const user = { id: 'u1', email: 'test@example.test', name: 'Test' };
  const app = resource([async (c, next) => {
    order.push('auth');
    c.set('authenticatedUser', user);
    await next();
  }], {
    loader: (ctx) => { order.push('loader'); assert.equal(ctx.user, user); return { id: ctx.user?.id }; },
    actions: { save: { method: 'POST', run: (ctx: { user?: unknown }) => {
      order.push('action'); assert.equal(ctx.user, user); return 'saved';
    } } } as never,
  }, {
    plugins: [{ name: 'auth-locals', locals: (c) => {
      order.push('plugin locals'); return { user: c.get('authenticatedUser') };
    } }],
    locals: (c) => { order.push('app locals'); assert.equal(c.get('authenticatedUser'), user); return {}; },
  });
  const response = await app.request('/?_action=save', {
    method: 'POST', headers: { Accept: 'application/json' },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.result.value, 'saved');
  assert.deepEqual(body.meta.refresh.payload.data, { id: 'u1' });
  assert.deepEqual(order, ['auth', 'plugin locals', 'app locals', 'action', 'loader']);
  order.length = 0;
  assert.deepEqual(await (await app.request('/')).json(), { id: 'u1' });
  assert.deepEqual(order, ['auth', 'plugin locals', 'app locals', 'loader']);
});

class ProjectionPage extends LitElement {
  static tagName = 'phase1-projection-page';
  static root = 'light';
  session?: unknown;
  override render() {
    const { user, session } = readSsrData();
    return html`<pre id="ssr-projection">${JSON.stringify({ user, session, propertySession: this.session })}</pre>`;
  }
}

test('a route sends its rendered shell and ordinary data while the first deferred result is held', { timeout: 5000 }, async () => {
  class StreamingPage extends LitElement {
    static tagName = 'phase1-streaming-page';
    static root = 'light';
    data!: { heading: string };
    override render() {
      return html`<h1>${this.data.heading}</h1><div data-lithono-region="detail"></div>`;
    }
  }
  class StreamingLayout extends LitElement {
    static tagName = 'phase1-streaming-layout';
    static root = 'light';
    data!: { name: string };
    pageChildren?: unknown;
    override render() {
      return html`<nav>${this.data.name}</nav><main>${this.pageChildren}</main>`;
    }
  }
  customElements.define(StreamingPage.tagName, StreamingPage);
  customElements.define(StreamingLayout.tagName, StreamingLayout);
  for (const accept of ['text/html', streamMediaType]) {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    modules = {
      '/src/pages/layout.html': { default: StreamingLayout },
      '/src/pages/layout.ts': { loader: () => ({ name: 'Shared navigation' }) },
      '/src/pages/page.html': { default: StreamingPage },
      '/src/pages/page.ts': {
        loader: () => ({
          heading: 'Initial heading',
          detail: defer(async () => { await held; return 'Deferred detail'; }),
        }),
        regions: { detail: htmlRegion((detail: string) => html`<a href="/detail">${detail}</a>`) },
      },
    };
    const response = await createApp({ inline: 'none' }).request('/', { headers: { Accept: accept } });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    try {
      const first = decoder.decode((await reader.read()).value);
      const shell: string = accept === 'text/html' ? first : JSON.parse(first).shell;
      assert.match(shell, /<nav>.*Shared navigation.*<\/nav>/);
      assert.match(shell, /<h1>.*Initial heading.*<\/h1>/);
      assert.match(shell, /data-lithono-region="detail"/);
      const state = JSON.parse(shell.match(/id="__LITHONO_DATA__"[^>]*>([\s\S]*?)<\/script>/)![1]);
      assert.deepEqual(state.data, { heading: 'Initial heading' });
      assert.doesNotMatch(shell, /Deferred detail/);
      release();
      const next = decoder.decode((await reader.read()).value);
      const detail: string = accept === 'text/html' ? next : JSON.parse(next).html;
      assert.match(detail, /href="\/detail"/);
      assert.match(detail, /Deferred detail/);
    } finally {
      release();
      await reader.cancel();
    }
  }
});

test('custom error documents retain explicit loader HttpError status', async () => {
  const { HttpError } = await vite.ssrLoadModule('/src/framework/define.ts');
  class ErrorDocument extends LitElement {
    static tagName = 'phase1-http-error-document';
    static root = 'light';
    override render() { return html`<h1>Permission denied</h1>`; }
  }
  customElements.define(ErrorDocument.tagName, ErrorDocument);
  let metaError: unknown;
  modules = {
    '/src/pages/page.ts': { loader: () => { throw new HttpError(403, 'Editorial access required'); } },
    '/src/pages/page.html': { default: ErrorDocument },
    '/src/pages/error.ts': {
      meta: (ctx: { data: unknown; error?: unknown }) => {
        metaError = ctx.error;
        return { title: `Error: ${ctx.error instanceof Error ? ctx.error.message : 'unknown'}` };
      },
    },
    '/src/pages/error.html': { default: ErrorDocument },
  };
  const response = await createApp({ inline: 'none' }).request('/');
  assert.equal(response.status, 403);
  const body = await response.text();
  assert.match(body, /Permission denied/);
  assert.match(body, /<title>Error: Editorial access required<\/title>/);
  assert.ok(metaError instanceof Error);
});

test('auth public projections default to null and match SSR helpers, page property and boot JSON', async () => {
  customElements.define(ProjectionPage.tagName, ProjectionPage);
  const user = { id: 'u1', email: 'test@example.test', name: 'Test', privateUser: 'secret-user' };
  const session = { id: 's1', userId: 'u1', token: 'secret-session' };
  for (const projected of [false, true]) {
    let userCalls = 0;
    let sessionCalls = 0;
    modules = {
      '/src/pages/page.ts': { loader: (ctx) => {
        assert.equal(ctx.user, user); assert.equal(ctx.session, session); return {};
      } },
      '/src/pages/page.html': { default: ProjectionPage, hydrate: true },
    };
    const app = createApp({
      inline: 'none', locals: () => ({ user, session }),
      ...(projected ? {
        auth: {
          publicUser: (ctx) => { userCalls++; assert.equal(ctx.user, user); return { id: user.id, email: user.email, name: user.name }; },
          publicSession: async (ctx) => { sessionCalls++; assert.equal(ctx.session, session); return { signedIn: true }; },
        },
      } : {}),
    });
    const response = await app.request('/');
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(!body.includes('secret-user'));
    assert.ok(!body.includes('secret-session'));
    const boot = JSON.parse(body.match(/<script[^>]*id="__LITHONO_DATA__"[^>]*>([\s\S]*?)<\/script>/)![1]);
    const expectedUser = projected ? { id: user.id, email: user.email, name: user.name } : null;
    const expectedSession = projected ? { signedIn: true } : null;
    assert.deepEqual(boot.user, expectedUser);
    assert.deepEqual(boot.session, expectedSession);
    const ssr = body.match(/<pre id="ssr-projection">([\s\S]*?)<\/pre>/)![1]
      .replace(/<!--[\s\S]*?-->/g, '').replaceAll('&quot;', '"');
    assert.deepEqual(JSON.parse(ssr), { user: expectedUser, session: expectedSession, propertySession: expectedSession });
    assert.equal(userCalls, projected ? 1 : 0);
    assert.equal(sessionCalls, projected ? 1 : 0);
  }
});

test('mounted layouts skip loader() on SPA navigation by default, support refresh(), revalidate, shouldRevalidate, and auth changes', async () => {
  class CachedLayout extends LitElement {
    static tagName = 'phase1-cached-layout';
    static root = 'light';
    data!: { heavy: string; currentPath?: string };
    pageChildren?: unknown;
    override render() {
      return html`<aside data-heavy="${this.data.heavy}" data-path="${this.data.currentPath ?? ''}"></aside><main>${this.pageChildren}</main>`;
    }
  }
  class CachedPageA extends LitElement {
    static tagName = 'phase1-cached-page-a';
    static root = 'light';
    override render() { return html`<p>Page A</p>`; }
  }
  class CachedPageB extends LitElement {
    static tagName = 'phase1-cached-page-b';
    static root = 'light';
    override render() { return html`<p>Page B</p>`; }
  }
  customElements.define(CachedLayout.tagName, CachedLayout);
  customElements.define(CachedPageA.tagName, CachedPageA);
  customElements.define(CachedPageB.tagName, CachedPageB);

  let loaderCalls = 0;
  let refreshCalls = 0;
  let currentUser = { id: 'u1', email: 'u1@test.local', name: 'User 1' };
  const currentSession = { id: 's1' };
  let mode: 'default' | 'always' | 'should-true' | 'should-false' = 'default';

  modules = {
    '/src/pages/layout.html': { default: CachedLayout },
    '/src/pages/layout.ts': {
      loader: () => {
        loaderCalls++;
        return { heavy: `heavy-${loaderCalls}`, currentPath: '/a' };
      },
      refresh: (ctx) => {
        refreshCalls++;
        return { currentPath: ctx.url.pathname };
      },
      revalidate: 'mount',
      shouldRevalidate: (ctx) => {
        if (mode === 'should-true') return ctx.toPath === '/b';
        if (mode === 'should-false') return false;
        return false;
      },
    },
    '/src/pages/a/page.html': { default: CachedPageA },
    '/src/pages/a/page.ts': { loader: () => ({ ok: true }) },
    '/src/pages/b/page.html': { default: CachedPageB },
    '/src/pages/b/page.ts': {
      loader: () => ({ ok: true }),
      actions: { ping: { method: 'POST', run: () => 'pong' } } as never,
    },
  };

  const app = createApp({
    inline: 'none',
    locals: () => ({ user: currentUser, session: currentSession }),
    auth: {
      publicUser: (ctx) => ctx.user as { id: string; email: string; name: string },
      publicSession: (ctx) => ctx.session,
    },
  });

  // 1. Initial load runs layout loader
  const initialRes = await app.request('/a');
  assert.equal(initialRes.status, 200);
  assert.equal(loaderCalls, 1);
  assert.equal(refreshCalls, 0);

  // 2. SPA nav with matching mounted layout & auth key skips loader() and runs refresh()
  const navRes = await app.request('/b', {
    headers: {
      'X-Lithono-Mounted-Layouts': 'layout',
      'X-Lithono-From': '/a',
      'X-Lithono-Auth-Key': 'u1:s1:',
    },
  });
  assert.equal(navRes.status, 200);
  assert.equal(loaderCalls, 1);
  assert.equal(refreshCalls, 1);
  const navHtml = await navRes.text();
  assert.match(navHtml, /<div data-lithono-layout-id="layout">/);
  const navData = JSON.parse(navHtml.match(/<script[^>]*id="__LITHONO_DATA__"[^>]*>([\s\S]*?)<\/script>/)![1]);
  assert.deepEqual(navData.layouts, [{ id: 'layout', data: { currentPath: '/b' }, retained: true, patch: true }]);

  // 3. shouldRevalidate returning true forces loader()
  mode = 'should-true';
  const revalRes = await app.request('/b', {
    headers: {
      'X-Lithono-Mounted-Layouts': 'layout',
      'X-Lithono-From': '/a',
      'X-Lithono-Auth-Key': 'u1:s1:',
    },
  });
  assert.equal(revalRes.status, 200);
  assert.equal(loaderCalls, 2);
  mode = 'default';

  // 4. Auth key mismatch forces loader()
  currentUser = { id: 'u2', email: 'u2@test.local', name: 'User 2' };
  const authChangeRes = await app.request('/b', {
    headers: {
      'X-Lithono-Mounted-Layouts': 'layout',
      'X-Lithono-From': '/a',
      'X-Lithono-Auth-Key': 'u1:s1:',
    },
  });
  assert.equal(authChangeRes.status, 200);
  assert.equal(loaderCalls, 3);

  // 5. X-Lithono-Revalidate: 1 and POST actions always run loader()
  const revalHeaderRes = await app.request('/b', {
    headers: {
      'X-Lithono-Revalidate': '1',
      'X-Lithono-Mounted-Layouts': 'layout',
      'X-Lithono-Auth-Key': 'u2:s1:',
    },
  });
  assert.equal(revalHeaderRes.status, 200);
  assert.equal(loaderCalls, 4);

  const actionRes = await app.request('/b?_action=ping', {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  assert.equal(actionRes.status, 200);
  assert.equal(loaderCalls, 5);
});

test('Hono v5 wrapped Response thrown from route middleware is unwrapped and returned', async () => {
  const app = resource([async () => {
    throw new Response(null, { status: 302, headers: { Location: '/login' } });
  }], { loader: () => ({ ok: true }) });
  const response = await app.request('/');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), '/login');
});

test('request logging respects the logging option', async () => {
  const logs: string[] = [];
  const oldLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    const quietApp = resource([], { loader: () => ({ ok: true }) }, { logging: false });
    assert.equal((await quietApp.request('/?quiet=1')).status, 200);
    assert.equal(logs.length, 0, 'logging: false must suppress HTTP request logs');

    const verboseApp = resource([], { loader: () => ({ ok: true }) }, { logging: true });
    assert.equal((await verboseApp.request('/?verbose=1')).status, 200);
    assert.ok(logs.some((line) => line.includes('GET /?verbose=1')), 'logging: true must emit HTTP request logs');
  } finally {
    console.log = oldLog;
  }
});

test('hybrid renderPageTemplate handles sync, async, and textarea templates', async () => {
  const { renderPageTemplate } = await import('../src/framework/server/render.ts');
  const syncOut = await renderPageTemplate(html`<p>${'hello'}</p>`, { candidateTags: [] });
  assert.match(syncOut.chunks[0]!, /hello/);
  assert.deepEqual(syncOut.elements, []);

  const { until } = await import('lit/directives/until.js');
  const asyncOut = await renderPageTemplate(html`<p>${until(Promise.resolve('async-ok'), 'loading')}</p>`);
  assert.match(asyncOut.chunks[0]!, /loading|async-ok/);

  const taOut = await renderPageTemplate(
    html`<textarea data-lithono-textarea="saved text"></textarea>`,
    { candidateTags: [] }
  );
  assert.match(taOut.chunks[0]!, />saved text<\/textarea>/);
});

test('deliveryContexts skips parse5 for plain div regions and preserves table/svg carriers', async () => {
  const { deliveryContexts } = await import('../src/framework/server/region-context.ts');
  assert.equal(deliveryContexts('<div data-lithono-region="feed"></div>').size, 0);
  assert.deepEqual(
    deliveryContexts('<table><tbody data-lithono-region="rows"></tbody></table>').get('rows'),
    ['table', 'tbody']
  );
  assert.deepEqual(
    deliveryContexts('<svg><g data-lithono-region="marks"></g></svg>').get('marks'),
    ['svg']
  );
});

test('discoverLazyRoutes defers route module execution until resolveLazyRoute is called', async () => {
  const { discoverLazyRoutes, resolveLazyRoute } = await import('../src/framework/server/routes.ts');
  const loaded: string[] = [];
  const descriptors = discoverLazyRoutes({
    '/src/pages/a/page.ts': async () => {
      loaded.push('a');
      return { loader: () => ({ id: 'a' }) };
    },
    '/src/pages/b/page.ts': async () => {
      loaded.push('b');
      return { loader: () => ({ id: 'b' }) };
    },
  });
  assert.equal(descriptors.length, 2);
  assert.deepEqual(loaded, [], 'no route module should execute during discovery');
  const resolvedA = await resolveLazyRoute(descriptors.find((d) => d.pattern === '/a')!);
  assert.equal(resolvedA.pattern, '/a');
  assert.deepEqual(loaded, ['a'], 'only requested route module should load');
});
