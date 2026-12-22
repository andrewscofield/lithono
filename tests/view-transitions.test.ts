import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { streamPageResponse } from '../src/framework/server/shell.ts';
import type { LithonoData } from '../src/framework/types.ts';

function baseData(overrides: Partial<LithonoData> = {}): LithonoData {
  return {
    route: '/demo',
    path: '/demo',
    url: 'http://lithono.local/demo',
    params: {},
    data: { ok: true },
    layoutData: [],
    layouts: [],
    actions: {},
    elements: [],
    pageTag: 'lithono-page-demo',
    layoutTags: [],
    hydrate: false,
    user: null,
    session: null,
    ...overrides,
  };
}

test('streamPageResponse serializes viewTransitions config and optionally emits cross-document @view-transition', async () => {
  const app = new Hono();
  const assets = { stylesheets: [], modulePreloads: [], scripts: [], bootstrap: '/@lithono/bootstrap' };

  app.get('/off', (c) =>
    streamPageResponse(c, {
      meta: { title: 'Off' },
      chunks: ['<lithono-page-demo>Off</lithono-page-demo>'],
      assets,
      data: baseData(),
    })
  );

  app.get('/spa', (c) =>
    streamPageResponse(c, {
      meta: { title: 'SPA' },
      chunks: ['<lithono-page-demo>SPA</lithono-page-demo>'],
      assets,
      viewTransitions: true,
      data: baseData({ viewTransitions: true }),
    })
  );

  app.get('/mpa', (c) =>
    streamPageResponse(c, {
      meta: { title: 'MPA' },
      chunks: ['<lithono-page-demo>MPA</lithono-page-demo>'],
      assets,
      viewTransitions: { enabled: true, crossDocument: true, samePage: true, types: ['fade'] },
      data: baseData({ viewTransitions: { enabled: true, crossDocument: true, samePage: true, types: ['fade'] } }),
    })
  );

  app.get('/disabled-mpa', (c) =>
    streamPageResponse(c, {
      meta: { title: 'Disabled' },
      chunks: ['<lithono-page-demo>Disabled</lithono-page-demo>'],
      assets,
      viewTransitions: { enabled: false, crossDocument: true },
      data: baseData({ viewTransitions: { enabled: false, crossDocument: true } }),
    })
  );

  const offHtml = await (await app.request('/off')).text();
  assert.doesNotMatch(offHtml, /data-lithono-view-transitions/);
  assert.doesNotMatch(offHtml, /"viewTransitions"/);

  const spaHtml = await (await app.request('/spa')).text();
  assert.doesNotMatch(spaHtml, /data-lithono-view-transitions/);
  assert.match(spaHtml, /"viewTransitions":true/);

  const mpaHtml = await (await app.request('/mpa')).text();
  assert.match(mpaHtml, /<style data-lithono-view-transitions>@view-transition\{navigation:auto\}<\/style>/);
  assert.match(mpaHtml, /"crossDocument":true/);
  assert.match(mpaHtml, /"samePage":true/);

  const disabledHtml = await (await app.request('/disabled-mpa')).text();
  assert.doesNotMatch(disabledHtml, /data-lithono-view-transitions/);
});
