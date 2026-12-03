import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { z } from 'zod';
import { compileComponentRender, compileHtml } from '../src/framework/compiler/html.ts';
import { compileIconModule } from '../src/framework/compiler/icons.ts';
import { parseModule } from '../src/framework/compiler/parser.ts';
import { checkProjectConventions } from '../src/framework/cli/check-conventions.ts';
import { post, redirect, safeRedirectPath } from '../src/framework/define.ts';
import { cssForStyleTag, readCssFiles } from '../src/framework/server/document.ts';
import { dispatchAction, isSameOriginActionRequest } from '../src/framework/server/actions.ts';
import { jsonData } from '../src/framework/server/ssr-data.ts';
import { streamPageResponse } from '../src/framework/server/shell.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cliPath = join(repoRoot, 'cli/index.ts');
const tsxBin = join(repoRoot, 'node_modules/.bin/tsx');

function withTempDir(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'lithono-sec-tpl-'));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('recursive html`` expressions compile boolean attrs, events, child tags, renderLight, icons, and Lit directives', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });
    mkdirSync(join(root, 'src/components/item-card'), { recursive: true });
    mkdirSync(join(root, 'src/pages/demo'), { recursive: true });
    writeFileSync(join(root, 'src/assets/icons/star.svg'), '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>');
    writeFileSync(
      join(root, 'src/components/item-card/item-card.ts'),
      'import { LithonoElement } from "lithono/client"; export default class ItemCard extends LithonoElement {}'
    );

    const file = join(root, 'src/pages/demo/page.html');
    const source = [
      '<section class="${classMap({ active: data.live })}">',
      "  <p>${live ? 'On Air' : 'Offline'}</p>",
      '  ${when(',
      '    data.user,',
      '    () => html`',
      '      <button disabled="${data.busy}" @click="${() => actions.save()}">',
      '        <lithono-icon name="star"></lithono-icon>',
      '        Save',
      '      </button>',
      '    `,',
      '    () => html`<a href="/login">Sign in</a>`',
      '  )}',
      '  <ul>',
      '    ${repeat(',
      '      data.items,',
      '      (item) => item.id,',
      '      (item) => html`<li><item-card .item="${item}"></item-card></li>`',
      '    )}',
      '  </ul>',
      '</section>',
    ].join('\n');

    const compiled = compileHtml(source, { file, kind: 'page' });
    parseModule(compiled.code);

    assert.equal(compiled.hydrate, true, 'nested @click inside html`` must enable hydration');
    assert.ok(compiled.childTags.includes('item-card'), 'nested custom element must be tracked');
    assert.match(compiled.code, /\?disabled=\$\{data\.busy\}/, 'nested boolean attr must compile to ?disabled');
    assert.match(compiled.code, /<item-card \.item=\$\{item\}>\$\{renderLight\(\)\}<\/item-card>/);
    assert.match(compiled.code, /virtual:lithono-icon\/star/);
    assert.match(compiled.code, /import \{[^}]*\bclassMap\b[^}]*\brepeat\b[^}]*\bwhen\b[^}]*\} from 'lithono\/client'/);
    // `live` used as a bare value (not called as live(...)) must remain a loader key, not auto-imported.
    assert.ok(compiled.loaderKeys.includes('live'));
    assert.ok(!compiled.loaderKeys.includes('when'));
    assert.ok(!compiled.loaderKeys.includes('repeat'));
    assert.ok(!compiled.loaderKeys.includes('classMap'));

    // Literal backticks appearing after ${...} interpolations must not break template scanning.
    const withTrailingTicks = compileHtml('<p>${data.title}</p><code>html``</code>', { file, kind: 'page' });
    parseModule(withTrailingTicks.code);
  });
});

test('compileComponentRender auto-imports called Lit directives from lit/directives/*', () => {
  const rendered = compileComponentRender(
    '/fixture/src/components/demo-list/demo-list.html',
    [
      '<ul>',
      '  ${when(',
      '    this.items.length > 0,',
      '    () => html`${repeat(this.items, (i) => i.id, (i) => html`<li class="${classMap({ on: i.on })}">${i.label}</li>`)}`,',
      '    () => html`<li>Empty</li>`',
      '  )}',
      '</ul>',
    ].join('\n')
  );
  assert.ok(rendered.imports.some((line) => line.includes("from 'lit/directives/when.js'")));
  assert.ok(rendered.imports.some((line) => line.includes("from 'lit/directives/repeat.js'")));
  assert.ok(rendered.imports.some((line) => line.includes("from 'lit/directives/class-map.js'")));
});

test('checkProjectConventions flags deprecated tags, falsy && html``, bare loader shorthand, and missing component this.', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/stock-counter'), { recursive: true });
    writeFileSync(
      join(root, 'src/pages/page.html'),
      `<main>
        <lithono-if when="${'${show}'}"><p>Old</p></lithono-if>
        ${'${count && html`<p>${count}</p>`}'}
      </main>`
    );
    writeFileSync(
      join(root, 'src/components/stock-counter/stock-counter.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class StockCounter extends LithonoElement {
  quantity = 1;
  increment = () => { this.quantity++; };
}
`
    );
    writeFileSync(
      join(root, 'src/components/stock-counter/stock-counter.html'),
      `<p>${'${quantity}'}</p><button @click="${'${increment}'}">Add</button>`
    );
    const warnings = checkProjectConventions(root);
    const rules = warnings.map((w) => w.rule);
    assert.ok(rules.includes('deprecated-control-tag'));
    assert.ok(rules.includes('falsy-and-template'));
    assert.ok(rules.includes('deprecated-loader-shorthand'));
    assert.ok(rules.includes('missing-component-this'));
  });
});

test('checkProjectConventions does not warn on explicit data.* pages or this.* components', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/stock-counter'), { recursive: true });
    writeFileSync(
      join(root, 'src/pages/page.html'),
      `<main>${'${when(data.ready, () => html`<p>${data.title}</p>`)}'}</main>`
    );
    writeFileSync(
      join(root, 'src/components/stock-counter/stock-counter.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class StockCounter extends LithonoElement {
  quantity = 1;
  increment = () => { this.quantity++; };
}
`
    );
    writeFileSync(
      join(root, 'src/components/stock-counter/stock-counter.html'),
      `<p>${'${this.quantity}'}</p><button @click="${'${this.increment}'}">Add</button>`
    );
    assert.deepEqual(checkProjectConventions(root), []);
  });
});

test('redirect() blocks unsafe protocols & CRLF, and safeRedirectPath() constrains local paths', () => {
  assert.throws(() => redirect('javascript:alert(1)'), /unsafe redirect protocol/i);
  assert.throws(() => redirect('data:text/html,<b>x</b>'), /unsafe redirect protocol/i);
  assert.throws(() => redirect('/ok\r\nSet-Cookie: evil=1'), /control characters/i);

  assert.throws(
    () => redirect('/dashboard'),
    (err) => err instanceof Response && err.status === 303 && err.headers.get('Location') === '/dashboard'
  );
  assert.throws(
    () => redirect('https://example.com/callback'),
    (err) => err instanceof Response && err.headers.get('Location') === 'https://example.com/callback'
  );

  assert.equal(safeRedirectPath('/listings?page=2#top'), '/listings?page=2#top');
  assert.equal(safeRedirectPath('//evil.example/phish', '/home'), '/home');
  assert.equal(safeRedirectPath('https://evil.example', '/home'), '/home');
  assert.equal(safeRedirectPath('/\\evil.example', '/home'), '/home');
  assert.equal(safeRedirectPath('javascript:alert(1)', '/home'), '/home');
  assert.equal(safeRedirectPath(null, '/home'), '/home');
});

test('cssForStyleTag neutralizes </style> breakout and readCssFiles blocks traversal outside root', () => {
  const escaped = cssForStyleTag('body::after { content: "</style><script>x</script></STYLE>"; }');
  assert.doesNotMatch(escaped, /<\/style/i);
  assert.match(escaped, /<\\\/style/i);

  withTempDir((root) => {
    const appDir = join(root, 'app');
    mkdirSync(join(appDir, 'src'), { recursive: true });
    writeFileSync(join(root, 'secret.css'), '/* TOP_SECRET */');
    writeFileSync(join(appDir, 'src/page.css'), '@import "../../secret.css";\nbody { color: red; }');
    const inlined = readCssFiles(['/src/page.css'], appDir);
    assert.ok(!inlined.includes('TOP_SECRET'), 'must not inline CSS outside project root');
    assert.ok(inlined.includes('color: red'));
  });
});

test('compileIconModule sanitizes descendant SVG XSS vectors and dynamic color style breakout', () => {
  const maliciousSvg = `
    <svg viewBox="0 0 24 24" onclick="evil()">
      <path d="M0 0" onmouseover="evil()"/>
      <image href="x" onerror="evil()"/>
      <foreignObject><iframe srcdoc="x"></iframe></foreignObject>
      <a href="javascript:alert(1)"><circle r="5"/></a>
      <script>evil()</script>
    </svg>
  `;
  const code = compileIconModule(maliciousSvg, 'evil');
  assert.doesNotMatch(code, /onclick|onmouseover|onerror/i);
  assert.doesNotMatch(code, /foreignObject|iframe|javascript:|<script/i);
  assert.match(code, /safeColor/);
});

test('dispatchAction scrubs passwords & File instances on validation failure and blocks prototype action lookups', async () => {
  const app = new Hono();
  const actions = {
    signIn: post(
      z.object({ email: z.string().email(), password: z.string().min(8) }),
      () => ({ ok: true })
    ),
  };

  app.post('/login', async (c) => {
    const actionName = c.req.query('_action') ?? '';
    const result = await dispatchAction({
      c,
      actionName,
      actions: actions as never,
      params: {},
      locals: {},
    });
    if (result.type === 'failure') {
      // Must pass strict jsonData() even with multipart File upload + sensitive fields.
      const normalized = jsonData(result.failure, 'action failure');
      return c.json(normalized, 400);
    }
    return result.response;
  });

  // Prototype-chain action name must 404, never 405 with Allow: undefined.
  const protoRes = await app.fetch(
    new Request('https://example.test/login?_action=toString', {
      method: 'POST',
      headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
      body: '{}',
    })
  );
  assert.equal(protoRes.status, 404);

  // Multipart form failure with password + File must omit password and File from failure.values.
  const form = new FormData();
  form.set('email', 'not-an-email');
  form.set('password', 'SuperSecret123!');
  form.set('avatar', new File(['hello'], 'avatar.png', { type: 'image/png' }));

  const failRes = await app.fetch(
    new Request('https://example.test/login?_action=signIn', {
      method: 'POST',
      headers: { Origin: 'https://example.test', Accept: 'text/html' },
      body: form,
    })
  );
  assert.equal(failRes.status, 400);
  const body = (await failRes.json()) as { values: Record<string, unknown> };
  assert.equal(body.values.email, 'not-an-email');
  assert.equal('password' in body.values, false, 'password must never be echoed into __LITHONO_DATA__');
  assert.equal('avatar' in body.values, false, 'File instances must be stripped before jsonData()');
});

test('isSameOriginActionRequest rejects headerless cookie-bearing form POSTs and honors trustedOrigins', () => {
  const headerlessForm = new Request('https://example.test/page?_action=save', {
    method: 'POST',
    headers: {
      Cookie: 'session=abc',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'name=test',
  });
  assert.equal(isSameOriginActionRequest(headerlessForm), false);

  const headerlessText = new Request('https://example.test/page?_action=save', {
    method: 'POST',
    headers: {
      Cookie: 'session=abc',
      'Content-Type': 'text/plain',
    },
    body: 'name=test',
  });
  assert.equal(isSameOriginActionRequest(headerlessText), false);

  const proxyReq = new Request('http://127.0.0.1:5173/page?_action=save', {
    method: 'POST',
    headers: { Origin: 'https://app.example.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'name=test',
  });
  assert.equal(isSameOriginActionRequest(proxyReq), false);
  assert.equal(isSameOriginActionRequest(proxyReq, ['https://app.example.com']), true);
});

test('streamPageResponse emits Vary and X-Content-Type-Options headers', async () => {
  const app = new Hono();
  app.get('/', (c) =>
    streamPageResponse(c, {
      meta: { title: 'Test' },
      chunks: ['<p>ok</p>'],
      inline: 'none',
      assets: { bootstrap: '/@lithono/bootstrap', scripts: [], stylesheets: [], modulePreloads: [] },
      data: {
        route: '/',
        path: '/',
        params: {},
        data: null,
        layoutData: [],
        actions: {},
        elements: [],
        pageTag: 'lithono-page',
        layoutTags: [],
        hydrate: false,
        user: null,
        session: null,
      },
    })
  );
  const res = await app.fetch(new Request('https://example.test/'));
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Vary'), 'Accept, X-Lithono-Revalidate');
});

test('CLI generate rejects path traversal and invalid tag names', () => {
  withTempDir((root) => {
    const res = spawnSync(tsxBin, [cliPath, 'generate', '../../evil-tag'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /lowercase hyphenated custom element tag/i);
  });
});
