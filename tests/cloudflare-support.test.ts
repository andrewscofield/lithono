import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { createServer } from 'vite';
import { authPlugin } from '../src/framework/auth/server.ts';
import { injectComponentTrioResult } from '../src/framework/compiler/inject.ts';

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
