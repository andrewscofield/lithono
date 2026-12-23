import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { APIError } from 'better-auth';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { build, createBuilder, createServer } from 'vite';
import {
  buildCloudflareProxyOptions,
  cloudflare,
} from '../src/framework/adapters/index.ts';
import { authPlugin } from '../src/framework/auth/server.ts';
import { injectComponentTrioResult } from '../src/framework/compiler/inject.ts';
import { HttpError } from '../src/framework/define.ts';
import type { RequestContext } from '../src/framework/types.ts';
import { lithono, lithonoViteConfig } from '../src/framework/vite.ts';

test('authPlugin accepts a per-request factory and caches resolution per request', async () => {
  let factoryCalls = 0;

  const plugin = authPlugin({
    auth: (c: Context) => {
      factoryCalls += 1;
      const tenant = (c.env as { TENANT?: string } | undefined)?.TENANT ?? 'default';
      return {
        handler: async () => new Response(`auth-handler:${tenant}`),
        api: {
          getSession: async () => ({
            user: { id: `u-${tenant}`, email: `${tenant}@example.test`, name: tenant },
            session: { id: `s-${tenant}`, userId: `u-${tenant}` },
          }),
          signInEmail: async () => ({}),
          signUpEmail: async () => ({}),
          signOut: async () => ({}),
        },
        options: {},
      } as never;
    },
  });

  const app = new Hono();
  plugin.configure?.(app);
  app.get('/whoami', async (c) => {
    const locals = await plugin.locals?.(c);
    return c.json({
      user: locals?.user ?? null,
      hasApi: Boolean(locals?.auth?.api),
    });
  });

  const authRes = await app.fetch(new Request('http://edge.test/api/auth/session'), {
    TENANT: 'acme',
  });
  assert.equal(await authRes.text(), 'auth-handler:acme');
  assert.equal(factoryCalls, 1);

  const whoamiRes = await app.fetch(new Request('http://edge.test/whoami'), {
    TENANT: 'beta',
  });
  assert.deepEqual(await whoamiRes.json(), {
    user: { id: 'u-beta', email: 'beta@example.test', name: 'beta' },
    hasApi: true,
  });
  assert.equal(factoryCalls, 2);
});

test('createLithonoApp forwards Cloudflare executionCtx to plugin routes', async () => {
  const waitUntilPromises: Promise<unknown>[] = [];
  const fakeExecCtx = {
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {},
  };

  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
    plugins: [
      {
        name: 'cf-support-fixture-routes',
        enforce: 'pre',
        load(id) {
          if (id.endsWith('/framework/server/discover.ts')) {
            return `export async function loadPageModules() { return {}; }
              export function loadElementModules() { return {}; }`;
          }
        },
      },
    ],
  });

  try {
    const { createLithonoApp } = await vite.ssrLoadModule('/src/framework/server/index.ts');
    const app = createLithonoApp({
      inline: 'none',
      plugins: [
        {
          name: 'exec-ctx-check',
          configure(inner: Hono) {
            inner.get('/__test-exec-ctx', (c) => {
              c.executionCtx.waitUntil(Promise.resolve('done'));
              return c.json({ ok: true });
            });
          },
        },
      ],
    });

    const res = await app.fetch(
      new Request('http://edge.test/__test-exec-ctx'),
      {},
      fakeExecCtx as never
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(waitUntilPromises.length, 1);
  } finally {
    await vite.close();
  }
});

test('injectComponentTrioResult merges nested HTML/CSS fragment styles into component lithonoStyles', () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-trio-frag-styles-'));
  try {
    mkdirSync(join(root, 'src/components/x-badge'), { recursive: true });
    mkdirSync(join(root, 'src/components/x-card'), { recursive: true });

    writeFileSync(join(root, 'src/components/x-badge/x-badge.html'), '<span class="badge">${label}</span>');
    writeFileSync(join(root, 'src/components/x-badge/x-badge.css'), '.badge { color: red; }');

    const cardTs = join(root, 'src/components/x-card/x-card.ts');
    writeFileSync(
      join(root, 'src/components/x-card/x-card.html'),
      '<div class="card"><x-badge label="Hot"></x-badge></div>'
    );
    writeFileSync(join(root, 'src/components/x-card/x-card.css'), '.card { padding: 8px; }');

    const source = `import { LithonoElement } from 'lithono/client';
export default class XCard extends LithonoElement {
  static root = 'light' as const;
}
`;
    const result = injectComponentTrioResult(cardTs, source);
    assert.ok(result, 'expected compiled trio injection');
    assert.match(result.code, /x-card\.css/);
    assert.match(result.code, /x-badge\.css/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildCloudflareProxyOptions forwards envFiles and remoteBindings to getPlatformProxy', () => {
  const root = '/workspace/apps/app';

  const localOpts = buildCloudflareProxyOptions(root, {
    configPath: 'wrangler.local.jsonc',
    environment: 'local',
    persist: { path: '.wrangler/state' },
    envFiles: ['.env', '.env.local'],
    remoteBindings: false,
  });

  assert.deepEqual(localOpts, {
    configPath: resolve(root, 'wrangler.local.jsonc'),
    environment: 'local',
    persist: { path: '.wrangler/state' },
    envFiles: ['.env', '.env.local'],
    remoteBindings: false,
  });

  const remoteOpts = buildCloudflareProxyOptions(root, {
    configPath: 'wrangler.jsonc',
    remoteBindings: true,
  });

  assert.deepEqual(remoteOpts, {
    configPath: resolve(root, 'wrangler.jsonc'),
    remoteBindings: true,
  });

  assert.deepEqual(buildCloudflareProxyOptions(root, true), {});
});

test('authPlugin aroundHandler wraps auth routes and ctx.auth.call forwards Set-Cookie and APIError', async () => {
  const hooks: string[] = [];

  const plugin = authPlugin({
    auth: () =>
      ({
        handler: async () => {
          hooks.push('handler');
          return new Response('ok');
        },
        api: {
          getSession: async () => null,
          signInEmail: async () => ({}),
          signUpEmail: async () => ({}),
          signOut: async () => ({}),
          verifyPhoneNumber: async ({ body }: { body: { code: string } }) => {
            if (body.code === '000000') {
              throw new APIError('UNAUTHORIZED', { message: 'Invalid OTP' });
            }

            const headers = new Headers();
            headers.append('Set-Cookie', 'session=abc; Path=/; HttpOnly');
            headers.append('Set-Cookie', 'refresh=xyz; Path=/; HttpOnly');
            return {
              headers,
              response: { verified: true },
            };
          },
        },
        options: {},
      }) as never,
    async aroundHandler(c, _auth, next) {
      hooks.push(`before:${c.req.path}`);
      const res = await next();
      hooks.push(`after:${res.status}`);
      return res;
    },
  });

  const app = new Hono();
  plugin.configure?.(app);

  app.post('/verify', async (c) => {
    const locals = await plugin.locals?.(c);
    const body = (await c.req.json()) as { code: string };
    const ctx = {
      request: c.req.raw,
      url: new URL(c.req.url),
      params: {},
      c,
    } as RequestContext;

    try {
      const data = await locals?.auth?.call(ctx, (api, headers) =>
        (
          api as unknown as {
            verifyPhoneNumber: (args: {
              body: { code: string };
              headers: Headers;
            }) => Promise<unknown>;
          }
        ).verifyPhoneNumber({ body, headers })
      );
      return c.json({ data });
    } catch (error) {
      if (error instanceof HttpError) {
        return c.json({ error: error.message }, error.status as 401);
      }
      throw error;
    }
  });

  const authRes = await app.fetch(new Request('http://edge.test/api/auth/phone-number/verify'));
  assert.equal(await authRes.text(), 'ok');
  assert.deepEqual(hooks, [
    'before:/api/auth/phone-number/verify',
    'handler',
    'after:200',
  ]);

  const okRes = await app.fetch(
    new Request('http://edge.test/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '123456' }),
    })
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { data: { verified: true } });
  const cookies = okRes.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.match(cookies[0] ?? '', /session=abc/);
  assert.match(cookies[1] ?? '', /refresh=xyz/);

  const errRes = await app.fetch(
    new Request('http://edge.test/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    })
  );
  assert.equal(errRes.status, 401);
  assert.deepEqual(await errRes.json(), { error: 'Invalid OTP' });
});

test('cloudflare adapter stubs cloudflare:workers in dev and externalizes it in SSR build', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-cf-workers-'));
  const prevCwd = process.cwd();

  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src/workflow.ts'),
      `import { WorkflowEntrypoint, DurableObject } from 'cloudflare:workers';
export class DemoWorkflow extends WorkflowEntrypoint {
  async run() {
    return 'ran';
  }
}
export class DemoObject extends DurableObject {}
`
    );

    const devServer = await createServer({
      root,
      configFile: false,
      server: { middlewareMode: true, watch: null },
      appType: 'custom',
      plugins: [lithono({ adapter: cloudflare({ devProxy: false, wranglerConfig: false }) })],
    });

    try {
      const mod = await devServer.ssrLoadModule('/src/workflow.ts');
      assert.equal(typeof mod.DemoWorkflow, 'function');
      assert.equal(typeof mod.DemoObject, 'function');
      const instance = new mod.DemoWorkflow({}, {});
      assert.equal(await instance.run(), 'ran');
    } finally {
      await devServer.close();
    }

    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'cf-workflow-test', type: 'module' })
    );
    writeFileSync(
      join(root, 'src/index.ts'),
      `export { DemoWorkflow } from './workflow.ts';
export default {
  fetch() {
    return new Response('ok');
  },
};
`
    );
    const configImportPath = resolve(prevCwd, 'src/framework/config.ts').replaceAll('\\', '/');
    writeFileSync(
      join(root, 'lithono.config.ts'),
      `import { cloudflare, defineConfig } from ${JSON.stringify(configImportPath)};
export default defineConfig({
  adapter: cloudflare({ name: 'cf-workflow-test', wranglerConfig: false, devProxy: false }),
});
`
    );

    process.chdir(root);
    const configFn = lithonoViteConfig();
    const resolvedConfig = await configFn({ command: 'build', mode: 'production' });
    await build({
      ...resolvedConfig,
      configFile: false,
      logLevel: 'silent',
      build: {
        ...resolvedConfig.environments?.ssr?.build,
        ssr: true,
      },
      resolve: {
        ...resolvedConfig.resolve,
        ...resolvedConfig.environments?.ssr?.resolve,
      },
    });

    const emitted = readFileSync(join(root, 'dist/server/index.js'), 'utf8');
    assert.match(emitted, /from ['"]cloudflare:workers['"]/);
    assert.match(emitted, /DemoWorkflow/);
  } finally {
    process.chdir(prevCwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test('lithonoViteConfig allows parent monorepo workspace root in server.fs.allow', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'lithono-monorepo-'));
  const appRoot = join(workspaceRoot, 'apps/app');
  const prevCwd = process.cwd();

  try {
    mkdirSync(join(appRoot, 'src'), { recursive: true });
    writeFileSync(join(workspaceRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n');
    writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ name: 'test-app', type: 'module' }));

    process.chdir(appRoot);
    const configFn = lithonoViteConfig();
    const config = await configFn({ command: 'serve', mode: 'development' });
    const allow = config.server?.fs?.allow ?? [];

    assert.ok(
      allow.includes(appRoot),
      `expected server.fs.allow (${allow.join(', ')}) to include app root ${appRoot}`
    );
    assert.ok(
      allow.includes(workspaceRoot),
      `expected server.fs.allow (${allow.join(', ')}) to include workspace root ${workspaceRoot}`
    );
  } finally {
    process.chdir(prevCwd);
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('cloudflare adapter bundles createLithonoApp + Lit SSR with zero static node:* or node-server imports', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-cf-ssr-e2e-'));
  const prevCwd = process.cwd();
  const prevNodeEnv = process.env.NODE_ENV;

  try {
    process.env.NODE_ENV = 'production';
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/cf-greeting'), { recursive: true });
    symlinkSync(resolve(prevCwd, 'node_modules'), join(root, 'node_modules'));

    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'cf-ssr-e2e', type: 'module' })
    );
    const configImportPath = resolve(prevCwd, 'src/framework/config.ts').replaceAll('\\', '/');
    const serverImportPath = resolve(prevCwd, 'src/framework/server/index.ts').replaceAll('\\', '/');
    const clientImportPath = resolve(prevCwd, 'src/framework/client/index.ts').replaceAll('\\', '/');
    const rootImportPath = resolve(prevCwd, 'src/framework/index.ts').replaceAll('\\', '/');

    writeFileSync(
      join(root, 'lithono.config.ts'),
      `import { cloudflare, defineConfig } from ${JSON.stringify(configImportPath)};
export default defineConfig({
  adapter: cloudflare({ name: 'cf-ssr-e2e', wranglerConfig: true, devProxy: false }),
  inline: 'styles',
  vite: {
    resolve: {
      alias: {
        'lithono/server': ${JSON.stringify(serverImportPath)},
        'lithono/client': ${JSON.stringify(clientImportPath)},
        'lithono/config': ${JSON.stringify(configImportPath)},
        lithono: ${JSON.stringify(rootImportPath)},
      },
    },
  },
});
`
    );
    writeFileSync(
      join(root, 'src/index.ts'),
      `import { createLithonoApp } from 'lithono/server';
export default createLithonoApp({ inline: 'styles' });
`
    );
    writeFileSync(
      join(root, 'src/pages/page.ts'),
      `export function loader() {
  return { heading: 'Edge SSR Ready' };
}
`
    );
    writeFileSync(
      join(root, 'src/pages/page.html'),
      `<main><h1>\${this.data.heading}</h1><cf-greeting label="Workers OK"></cf-greeting></main>\n`
    );
    writeFileSync(
      join(root, 'src/components/cf-greeting/cf-greeting.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class CfGreeting extends LithonoElement {
  static properties = { label: { type: String } };
  label = '';
}
`
    );
    writeFileSync(
      join(root, 'src/components/cf-greeting/cf-greeting.html'),
      `<span>\${this.label}</span>\n`
    );

    process.chdir(root);
    const configFn = lithonoViteConfig();
    const resolvedConfig = await configFn({ command: 'build', mode: 'production' });
    const builder = await createBuilder({
      ...resolvedConfig,
      mode: 'production',
      configFile: false,
      logLevel: 'silent',
    });
    await builder.buildApp();

    const wrangler = JSON.parse(readFileSync(join(root, 'dist/wrangler.json'), 'utf8'));
    assert.equal(wrangler.name, 'cf-ssr-e2e');
    assert.equal(wrangler.main, './server/index.js');
    assert.ok(Array.isArray(wrangler.compatibility_flags) && wrangler.compatibility_flags.includes('nodejs_als'));
    assert.equal(wrangler.assets?.directory, './client');

    const emitted = readFileSync(join(root, 'dist/server/index.js'), 'utf8');
    assert.doesNotMatch(emitted, /\bfrom\s+['"]node:/);
    assert.doesNotMatch(emitted, /@hono\/node-server/);

    const worker = (await import(pathToFileURL(join(root, 'dist/server/index.js')).href)) as {
      default: { fetch: (req: Request) => Promise<Response> };
    };
    const response = await worker.default.fetch(new Request('http://edge.test/'));
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Edge SSR Ready/);
    assert.match(html, /<cf-greeting/);
    assert.match(html, /Workers OK/);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    process.chdir(prevCwd);
    rmSync(root, { recursive: true, force: true });
  }
});
