import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyzeComponentForHmr, canPatchComponentUpdate } from '../src/framework/compiler/hmr-check.ts';
import { readCssFileEntries, readCssFileWithDeps } from '../src/framework/server/document.ts';

test('hmr-check allows safe method and getter edits on components without private fields', () => {
  const base = `
    import { property, state } from 'lit/decorators.js';
    import { LithonoElement } from 'lithono/client';
    export default class DemoCard extends LithonoElement {
      static root = 'light' as const;
      @property({ type: String }) title = 'A';
      @state() count = 0;
      increment() { this.count += 1; }
    }
  `;
  const edited = `
    import { property, state } from 'lit/decorators.js';
    import { LithonoElement } from 'lithono/client';
    export default class DemoCard extends LithonoElement {
      static root = 'light' as const;
      @property({ type: String }) title = 'A';
      @state() count = 0;
      get doubled() { return this.count * 2; }
      increment() { this.count += 2; }
    }
  `;
  const sig1 = analyzeComponentForHmr(base, 'src/components/demo-card/demo-card.ts');
  const sig2 = analyzeComponentForHmr(edited, 'src/components/demo-card/demo-card.ts');
  assert.equal(sig1.safeForPrototypePatch, true);
  assert.equal(canPatchComponentUpdate(sig1, sig2).ok, true);
});

test('hmr-check rejects components with #private fields or methods', () => {
  const code = `
    import { state } from 'lit/decorators.js';
    import { LithonoElement } from 'lithono/client';
    export default class DemoSecret extends LithonoElement {
      static root = 'light' as const;
      @state() count = 0;
      #secret = 42;
      readSecret() { return this.#secret; }
    }
  `;
  const sig = analyzeComponentForHmr(code, 'src/components/demo-secret/demo-secret.ts');
  assert.equal(sig.hasPrivateMembers, true);
  assert.equal(sig.safeForPrototypePatch, false);
  const check = canPatchComponentUpdate(sig, sig);
  assert.equal(check.ok, false);
  assert.match(check.reason ?? '', /#private/);
});

test('hmr-check rejects @property/@state, lifecycle, and @customElement changes', () => {
  const v1 = `
    import { property, state } from 'lit/decorators.js';
    import { LithonoElement } from 'lithono/client';
    export default class DemoBox extends LithonoElement {
      static root = 'light' as const;
      @property({ type: String }) label = 'Hi';
      @state() open = false;
      override connectedCallback() { super.connectedCallback(); }
    }
  `;
  const changedProp = v1.replace("label = 'Hi'", "label = 'Hi';\n@property({ type: Number }) size = 1");
  const changedLifecycle = v1.replace('super.connectedCallback();', 'super.connectedCallback(); console.log(1);');
  const withDeco = `
    import { customElement } from 'lit/decorators.js';
    import { LithonoElement } from 'lithono/client';
    @customElement('demo-box')
    export default class DemoBox extends LithonoElement {}
  `;

  const sig1 = analyzeComponentForHmr(v1, 'src/components/demo-box/demo-box.ts');
  const sigProp = analyzeComponentForHmr(changedProp, 'src/components/demo-box/demo-box.ts');
  const sigLife = analyzeComponentForHmr(changedLifecycle, 'src/components/demo-box/demo-box.ts');
  const sigDeco = analyzeComponentForHmr(withDeco, 'src/components/demo-box/demo-box.ts');

  assert.equal(canPatchComponentUpdate(sig1, sigProp).ok, false);
  assert.equal(canPatchComponentUpdate(sig1, sigLife).ok, false);
  assert.equal(canPatchComponentUpdate(sigDeco, sigDeco).ok, false);
});

test('readCssFileWithDeps resolves scoped CSS and tracks @import dependencies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lithono-css-deps-'));
  try {
    mkdirSync(join(dir, 'src/styles'), { recursive: true });
    mkdirSync(join(dir, 'src/components/demo-card'), { recursive: true });
    writeFileSync(join(dir, 'src/styles/tokens.css'), ':root { --brand: oklch(0.6 0.2 30); }\n');
    writeFileSync(
      join(dir, 'src/styles/base.css'),
      "@import './tokens.css';\nbody { color: var(--brand); }\n"
    );
    writeFileSync(
      join(dir, 'src/components/demo-card/demo-card.html'),
      '<div class="card">Hello</div>\n'
    );
    writeFileSync(
      join(dir, 'src/components/demo-card/demo-card.css'),
      '.card { padding: 8px; }\n'
    );

    const baseResult = readCssFileWithDeps('/src/styles/base.css', dir);
    assert.ok(baseResult);
    assert.equal(baseResult.href, '/src/styles/base.css');
    assert.match(baseResult.css, /--brand/);
    assert.equal(
      baseResult.deps.includes(join(dir, 'src/styles/tokens.css').replaceAll('\\', '/')),
      true
    );

    const entries = readCssFileEntries(
      ['/src/styles/base.css', '/src/components/demo-card/demo-card.css'],
      dir
    );
    assert.equal(entries.length, 2);
    assert.equal(entries[1]!.href, '/src/components/demo-card/demo-card.css');
    assert.match(entries[1]!.css, /@scope/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
