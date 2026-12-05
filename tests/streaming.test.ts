import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { html } from 'lit';
import {
  defer,
  streamValues,
  htmlRegion,
  valueRegion,
  streamMediaType,
} from '../src/framework/streaming.ts';
import { extractRegions, regionFrames, type RegionJob } from '../src/framework/server/regions.ts';
import { streamPageResponse } from '../src/framework/server/shell.ts';
import { readFrames } from '../src/framework/client/regions.ts';

function hold() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function responseFor(jobs: RegionJob[], accept: string,
  body = '<main data-lithono-page><div data-lithono-region="cards"></div></main>') {
  const app = new Hono();
  app.get('/', (c) =>
    streamPageResponse(c, {
      meta: { title: 'Stream test' },
      chunks: [body],
      data: {
        route: '/',
        path: '/',
        params: {},
        layoutData: [],
        layoutTags: [],
        actions: {},
        hydrate: true,
        elements: [],
        pageTag: 'main',
        data: {},
        streamId: 'test',
      },
      assets: { bootstrap: '/boot.js', stylesheets: [], modulePreloads: [], scripts: [] },
      updates: regionFrames(jobs, c.req.raw.signal),
    })
  );
  return app.request('/', { headers: { Accept: accept } });
}

for (const accept of ['text/html', streamMediaType]) {
  test(`shell and first links precede the held second batch (${accept})`, async () => {
    const gate = hold();
    const jobs: RegionJob[] = [];
    assert.deepEqual(
      extractRegions(
        {
          title: 'History',
          cards: streamValues(async function* () {
            yield 'first';
            await gate.wait;
            yield 'last';
          }),
        },
        {
          cards: htmlRegion(
            (name: string) => html`
              <a href=${'/' + name}>${name}</a>
            `
          ),
        },
        jobs
      ),
      { title: 'History' }
    );
    const response = await responseFor(jobs, accept);
    const reader = response.body!.getReader();
    const decode = (part: ReadableStreamReadResult<Uint8Array>) =>
      new TextDecoder().decode(part.value);
    assert.match(decode(await reader.read()), /__LITHONO_DATA__/);
    const first = decode(await reader.read());
    assert.match(accept === 'text/html' ? first : JSON.parse(first).html, /href="\/first"/);
    gate.release();
    const last = decode(await reader.read());
    assert.match(accept === 'text/html' ? last : JSON.parse(last).html, /href="\/last"/);
    await reader.cancel();
  });
}

test('native table deliveries preserve the parsing context and expose readable rows before enhancement', async () => {
  const jobs: RegionJob[] = [];
  extractRegions({ rows: defer(() => 'Oak') }, {
    rows: htmlRegion((tree: string) => html`<tr><td>${tree}</td></tr>`),
  }, jobs);
  const response = await responseFor(jobs, 'text/html',
    '<main data-lithono-page><table><tbody data-lithono-region="rows"></tbody></table></main>');
  const document = await response.text();
  assert.match(document, /data-kind="html" data-lithono-context><table><tbody data-lithono-delivery-content>[\s\S]*?<tr><td>[\s\S]*?Oak[\s\S]*?<\/tbody><\/table><\/div>/);
});

test('independent regions deliver ordered JSON and local errors while nested work is pending', async () => {
  const slow = hold();
  const jobs: RegionJob[] = [];
  const point = { id: 'a', coordinates: [1, 2], label: '</script>' };
  extractRegions(
    {
      detail: defer(async () => {
        await slow.wait;
        return { nested: { count: 3 } };
      }),
      map: streamValues(async function* () {
        yield point;
        yield { ...point, id: 'b' };
      }),
      summary: defer(() => 7),
      failed: defer(() => {
        throw new Error('private error');
      }),
    },
    {
      detail: valueRegion(),
      map: valueRegion(),
      summary: htmlRegion(
        (count: number) => html`
          <p>${count} total</p>
        `
      ),
      failed: valueRegion(
        () => html`
          <p role="alert">Section unavailable</p>
        `
      ),
    },
    jobs
  );
  const frames = readFrames(await responseFor(jobs, streamMediaType));
  const values: unknown[] = [];
  let summary = false;
  let failed = false;
  for await (const frame of frames) {
    if ('region' in frame && frame.region === 'map' && frame.type === 'value')
      values.push(frame.value);
    if ('region' in frame && frame.region === 'summary' && frame.type === 'html')
      summary = frame.html.includes(' total');
    if ('region' in frame && frame.type === 'error')
      failed = frame.html.includes('Section unavailable') && !frame.html.includes('private error');
    if (summary && failed && values.length === 2) slow.release();
    if ('region' in frame && frame.region === 'detail' && frame.type === 'value')
      assert.deepEqual(frame.value, { nested: { count: 3 } });
  }
  assert.deepEqual(values, [point, { ...point, id: 'b' }]);
  assert.ok(summary && failed);
});

test('slow readers bound producer advancement and cancellation interrupts an outstanding read', async () => {
  let pulls = 0;
  let closed = false;
  const waiting = hold();
  const jobs: RegionJob[] = [];
  extractRegions(
    {
      cards: streamValues(async function* (signal) {
        try {
          pulls++;
          yield 1;
          pulls++;
          waiting.release();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          );
        } finally {
          closed = true;
        }
      }),
    },
    { cards: valueRegion() },
    jobs
  );
  const reader = (await responseFor(jobs, streamMediaType)).body!.getReader();
  await reader.read();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(pulls, 0);
  await reader.read();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(pulls, 1);
  const pending = reader.read();
  await waiting.wait;
  await reader.cancel();
  assert.ok((await pending).done);
  assert.ok(closed);
});

test('frame decoder handles split Unicode, embedded newlines and multiple frames per chunk', async () => {
  const values = ['🌲\n雪', '</script>'];
  const wire = new TextEncoder().encode(
    values.map((value) => JSON.stringify({ type: 'value', region: 'map', value })).join('\n') + '\n'
  );
  const decoded = [];
  for await (const frame of readFrames(
    new Response(
      new ReadableStream({
        start(c) {
          for (const byte of wire) c.enqueue(Uint8Array.of(byte));
          c.close();
        },
      })
    )
  ))
    decoded.push(frame);
  assert.deepEqual(
    decoded,
    values.map((value) => ({ type: 'value', region: 'map', value }))
  );
});
