import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { html } from 'lit';
import { LitElement } from 'lit';
import {
  LITHONO_SCOPE_ATTR,
  LITHONO_SCOPE_LIMIT,
  resolveCssScopeTarget,
  scopeCss,
  scopeCssForTarget,
} from '../src/framework/compiler/css-scope.ts';
import { compileHtml, compileHtmlModule } from '../src/framework/compiler/html.ts';
import { injectComponentTrioResult } from '../src/framework/compiler/inject.ts';
import { readCssFiles } from '../src/framework/server/document.ts';
import { renderPageTemplate } from '../src/framework/server/render.ts';
import { LithonoElement } from '../src/framework/client/lithono.ts';

function memoryFs(files: Record<string, string>) {
  return {
    exists: (path: string) => Object.hasOwn(files, path.replaceAll('\\', '/')),
    read: (path: string) => files[path.replaceAll('\\', '/')] ?? '',
  };
}

test('scopeCss wraps rules in native @scope donut and handles lexical edge cases', () => {
  const input = [
    '@charset "UTF-8";',
    "@import '../styles/theme.css';",
    '@namespace svg url(http://www.w3.org/2000/svg);',
    '',
    '/* comment with @scope { } and ; inside */',
    ':scope { display: grid; }',
    '.card::before { content: "{;}; /* not a comment */"; background: url(data:image/svg+xml;utf8,<svg></svg>); }',
    '@media (min-width: 40rem) { .card { gap: 1rem; &:hover { opacity: 0.9; } } }',
    '@layer utilities { .box { padding: 1rem; } }',
    '@layer base, utilities;',
    '@keyframes pulse { from { opacity: 0.4; } to { opacity: 1; } }',
    '@font-face { font-family: Demo; src: url(/demo.woff2); }',
    '@property --accent { syntax: "<color>"; inherits: true; initial-value: #000; }',
    '@scope (:root) { body.modal-open { overflow: hidden; } }',
    '.after-escape { color: var(--accent); }',
    '@scope (task-card) { button { font: inherit; } }',
  ].join('\n');

  const result = scopeCss(input, 'task-card');
  assert.equal(result.changed, true);

  const expectedPreamble = [
    '@charset "UTF-8";',
    "@import '../styles/theme.css';",
    '@namespace svg url(http://www.w3.org/2000/svg);',
  ].join('\n');
  assert.ok(result.code.startsWith(expectedPreamble), 'preamble at-rules must hoist before @scope');

  const scopeMatches = result.code.match(
    /@scope \(task-card\) to \(\[data-lithono-scope\] > \*\) \{/g
  );
  assert.equal(scopeMatches?.length, 2, 'contiguously groups rules around passthrough blocks');

  assert.match(result.code, /content: "\{;\}; \/\* not a comment \*\/"/);
  assert.match(result.code, /background: url\(data:image\/svg\+xml;utf8,<svg><\/svg>\);/);
  assert.match(result.code, /@media \(min-width: 40rem\)/);
  assert.match(result.code, /@layer utilities \{/);

  // Passthrough at-rules must remain top-level and unwrapped
  assert.match(result.code, /\n@layer base, utilities;\n/);
  assert.match(result.code, /\n@keyframes pulse \{ from \{ opacity: 0\.4; \} to \{ opacity: 1; \} \}\n/);
  assert.match(result.code, /\n@font-face \{ font-family: Demo; src: url\(\/demo\.woff2\); \}\n/);
  assert.match(result.code, /\n@property --accent \{/);
  assert.match(result.code, /\n@scope \(:root\) \{ body\.modal-open \{ overflow: hidden; \} \}\n/);
  assert.match(result.code, /\n@scope \(task-card\) \{ button \{ font: inherit; \} \}/);

  // Ordering preserved: .after-escape sits between the two author @scope blocks
  const rootScopeAt = result.code.indexOf('@scope (:root)');
  const afterEscapeAt = result.code.indexOf('.after-escape');
  const cardScopeAt = result.code.indexOf('@scope (task-card) { button');
  assert.ok(rootScopeAt < afterEscapeAt && afterEscapeAt < cardScopeAt);
});

test('scopeCss is a no-op for empty, comment-only, or passthrough-only stylesheets', () => {
  for (const css of [
    '',
    '  /* just a comment with @scope { } */\n',
    '@import "../styles/base.css";\n@scope (:root) { body { margin: 0; } }\n',
    '@keyframes spin { to { transform: rotate(360deg); } }',
  ]) {
    const res = scopeCss(css, 'task-card');
    assert.equal(res.changed, false);
    assert.equal(res.code, css);
  }
});

test('scopeCssForTarget rewrites host-tag selectors to :where(:scope) without touching classes or properties', () => {
  const compCss = [
    'task-card { display: flex; }',
    'task-card.task-card--done .task-card__title a { text-decoration: line-through; }',
    'lithono-visual-guide:defined .lvg-noscript { display: none; }',
    '@media (prefers-color-scheme: dark) {',
    '  :root:not([data-theme="light"]) task-card { --card-bg: #111; }',
    '}',
    '.task-card { color: red; }',
    '#task-card, [data-tag="task-card"], task-card-extra { margin: 0; }',
    '.label::after { content: "task-card"; }',
  ].join('\n');

  const res = scopeCssForTarget(compCss, {
    kind: 'component',
    tag: 'task-card',
    rootSelector: 'task-card',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.equal(res.changed, true);
  assert.match(res.code, /:where\(:scope\) \{ display: flex; \}/);
  assert.match(res.code, /:where\(:scope\)\.task-card--done \.task-card__title a \{/);
  assert.match(res.code, /:root:not\(\[data-theme="light"\]\) :where\(:scope\) \{ --card-bg: #111; \}/);
  assert.match(res.code, /\.task-card \{ color: red; \}/);
  assert.match(res.code, /#task-card, \[data-tag="task-card"\], task-card-extra \{ margin: 0; \}/);
  assert.match(res.code, /content: "task-card";/);

  const vlgRes = scopeCssForTarget('lithono-visual-guide:defined .lvg-noscript { display: none; }', {
    kind: 'component',
    tag: 'lithono-visual-guide',
    rootSelector: 'lithono-visual-guide',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.match(vlgRes.code, /:where\(:scope\):defined \.lvg-noscript \{ display: none; \}/);
});

test('scopeCssForTarget expands fragment selectors to match the fragment root as well as descendants', () => {
  const fragCss = [
    ':scope { color: inherit; }',
    '.page-header { display: flex; }',
    '.page-header .hero { flex: 1; }',
    'header.banner h1 { font-size: 2rem; }',
    '@media (max-width: 40rem) { .page-header { display: grid; } }',
  ].join('\n');

  const res = scopeCssForTarget(fragCss, {
    kind: 'fragment',
    tag: 'page-header',
    rootSelector: `[${LITHONO_SCOPE_ATTR}="page-header"]`,
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.equal(res.changed, true);
  assert.match(res.code, /\n  :scope \{ color: inherit; \}\n/);
  assert.match(res.code, /:where\(:scope\)\.page-header, \.page-header \{ display: flex; \}/);
  assert.match(res.code, /:where\(:scope\)\.page-header \.hero, \.page-header \.hero \{ flex: 1; \}/);
  assert.match(res.code, /header:where\(:scope\)\.banner h1, header\.banner h1 \{ font-size: 2rem; \}/);
  assert.match(res.code, /@media \(max-width: 40rem\) \{ :where\(:scope\)\.page-header, \.page-header \{ display: grid; \} \}/);
});

test('resolveCssScopeTarget distinguishes pages, layouts, components, fragments, and global sheets', () => {
  const fs = memoryFs({
    '/app/src/components/task-card/task-card.ts': 'export default class TaskCard {}',
    '/app/src/components/listing-price/listing-price.client.ts': 'export default class ListingPrice {}',
    '/app/src/components/html-el/html-el.html': '<button @click="${this.onClick}">${this.label}</button>',
    '/app/src/components/page-header/page-header.html': '<div class="page-header"><h1>${title}</h1></div>',
  });

  assert.deepEqual(resolveCssScopeTarget('/app/src/pages/page.css', fs), {
    kind: 'page',
    tag: 'lithono-page',
    rootSelector: 'lithono-page',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.deepEqual(resolveCssScopeTarget('/app/src/pages/docs/[slug]/page.css?direct', fs), {
    kind: 'page',
    tag: 'lithono-page-docs-slug',
    rootSelector: 'lithono-page-docs-slug',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.deepEqual(resolveCssScopeTarget('/app/src/pages/error.css', fs), {
    kind: 'page',
    tag: 'lithono-error',
    rootSelector: 'lithono-error',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.deepEqual(resolveCssScopeTarget('/app/src/pages/not-found.css', fs), {
    kind: 'page',
    tag: 'lithono-not-found',
    rootSelector: 'lithono-not-found',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });

  // Layouts and shared styles stay global
  assert.equal(resolveCssScopeTarget('/app/src/pages/layout.css', fs), null);
  assert.equal(resolveCssScopeTarget('/app/src/pages/docs/layout.css', fs), null);
  assert.equal(resolveCssScopeTarget('/app/src/styles/theme.css', fs), null);
  assert.equal(resolveCssScopeTarget('/app/src/framework/animate/elements/lithono-animate.css', fs), null);

  // Components (trio/ts, client-only, html-only element)
  assert.deepEqual(resolveCssScopeTarget('/app/src/components/task-card/task-card.css', fs), {
    kind: 'component',
    tag: 'task-card',
    rootSelector: 'task-card',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.deepEqual(resolveCssScopeTarget('/app/src/components/listing-price/listing-price.css', fs), {
    kind: 'component',
    tag: 'listing-price',
    rootSelector: 'listing-price',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });
  assert.deepEqual(resolveCssScopeTarget('/app/src/components/html-el/html-el.css', fs), {
    kind: 'component',
    tag: 'html-el',
    rootSelector: 'html-el',
    limitSelector: LITHONO_SCOPE_LIMIT,
  });

  // Inline HTML+CSS fragment
  assert.deepEqual(resolveCssScopeTarget('/app/src/components/page-header/page-header.css', fs), {
    kind: 'fragment',
    tag: 'page-header',
    rootSelector: `[${LITHONO_SCOPE_ATTR}="page-header"]`,
    limitSelector: LITHONO_SCOPE_LIMIT,
  });

  // Orphan CSS without sibling ts/html
  assert.equal(resolveCssScopeTarget('/app/src/components/orphan-sheet/orphan-sheet.css', fs), null);
});

test('compiler emits lithonoScope, stamps fragment roots without touching children, and scopes dev inline CSS', () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-css-scope-'));
  try {
    mkdirSync(join(root, 'src/styles'), { recursive: true });
    mkdirSync(join(root, 'src/pages/demo'), { recursive: true });
    mkdirSync(join(root, 'src/components/my-box'), { recursive: true });
    mkdirSync(join(root, 'src/components/my-card'), { recursive: true });
    mkdirSync(join(root, 'src/components/frag-only'), { recursive: true });

    writeFileSync(join(root, 'src/styles/tokens.css'), ':root { --brand: #123456; }\n');
    writeFileSync(join(root, 'src/pages/layout.css'), "@import '../styles/tokens.css';\n.relative { position: relative; }\n");
    writeFileSync(join(root, 'src/pages/demo/page.css'), "@import '../../styles/tokens.css';\nh1 { color: red; }\n");
    writeFileSync(
      join(root, 'src/pages/demo/page.html'),
      '<my-box title="Hi"><span class="slot-child">Inner</span></my-box>'
    );

    writeFileSync(
      join(root, 'src/components/my-box/my-box.html'),
      '<div class="box"><h2>${title}</h2>${children}</div>'
    );
    writeFileSync(join(root, 'src/components/my-box/my-box.css'), '.box { padding: 1rem; }\n');

    writeFileSync(join(root, 'src/components/my-card/my-card.ts'), 'export default class MyCard {}');
    writeFileSync(join(root, 'src/components/my-card/my-card.html'), '<div><my-box title="Sub"></my-box></div>');
    writeFileSync(join(root, 'src/components/my-card/my-card.css'), ':scope { display: block; }\n');

    writeFileSync(join(root, 'src/components/frag-only/frag-only.ts'), 'export default class FragOnly {}');
    writeFileSync(join(root, 'src/components/frag-only/frag-only.html'), '<my-box title="Only"></my-box>');

    // Page with CSS emits lithonoScope = true, and fragment root gets data-lithono-scope="my-box" while children do not
    const pageResult = compileHtmlModule(
      join(root, 'src/pages/demo/page.html'),
      '<my-box title="Hi"><span class="slot-child">Inner</span></my-box>'
    );
    assert.match(pageResult.code, /export const lithonoScope = true;/);
    assert.match(pageResult.code, /<div class="box" data-lithono-scope="my-box">/);
    assert.match(pageResult.code, /<span class="slot-child">Inner<\/span>/);
    assert.doesNotMatch(pageResult.code, /<span class="slot-child"[^>]*data-lithono-scope/);

    // Layout never emits lithonoScope = true even with layout.css present
    const layoutResult = compileHtml('<main><slot></slot></main>', {
      file: join(root, 'src/pages/layout.html'),
      kind: 'layout',
      cssUrl: '/src/pages/layout.css',
    });
    assert.match(layoutResult.code, /export const lithonoScope = false;/);

    // Component with own CSS sets lithonoScope = true; component inheriting only fragment styles does NOT
    const cardInjected = injectComponentTrioResult(
      join(root, 'src/components/my-card/my-card.ts'),
      'export default class MyCard {}'
    );
    assert.ok(cardInjected);
    assert.match(cardInjected.code, /MyCard\.lithonoScope = true;/);

    const fragOnlyInjected = injectComponentTrioResult(
      join(root, 'src/components/frag-only/frag-only.ts'),
      'export default class FragOnly {}'
    );
    assert.ok(fragOnlyInjected);
    assert.doesNotMatch(fragOnlyInjected.code, /lithonoScope = true/);

    // readCssFiles scopes page.css + my-box.css before inlining @import tokens.css, leaving layout.css unscoped
    const combinedCss = readCssFiles(
      ['/src/pages/layout.css', '/src/pages/demo/page.css', '/src/components/my-box/my-box.css'],
      root
    );
    assert.match(combinedCss, /:root \{ --brand: #123456; \}/);
    assert.match(combinedCss, /\.relative \{ position: relative; \}/);
    assert.match(combinedCss, /@scope \(lithono-page-demo\) to \(\[data-lithono-scope\] > \*\) \{\n  h1 \{ color: red; \}\n\}/);
    assert.match(combinedCss, /@scope \(\[data-lithono-scope="my-box"\]\) to \(\[data-lithono-scope\] > \*\) \{\n  :where\(:scope\)\.box, \.box \{ padding: 1rem; \}\n\}/);
    assert.doesNotMatch(combinedCss, /@scope[\s\S]*:root \{ --brand/);
    assert.doesNotMatch(combinedCss, /@scope[\s\S]*\.relative \{ position: relative/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SSR emits data-lithono-scope for scoped Lithono and plain custom elements without duplicating', async () => {
  const scopedTag = 'test-scoped-el';
  const unscopedTag = 'test-unscoped-el';
  const plainScopedTag = 'test-plain-scoped';

  if (!customElements.get(scopedTag)) {
    customElements.define(
      scopedTag,
      class extends LithonoElement {
        static override root = 'light' as const;
        static override lithonoScope = true;
        override render() {
          return html`<p>Scoped</p>`;
        }
      }
    );
  }

  if (!customElements.get(unscopedTag)) {
    customElements.define(
      unscopedTag,
      class extends LithonoElement {
        static override root = 'light' as const;
        static override lithonoScope = false;
        override render() {
          return html`<p>Unscoped</p>`;
        }
      }
    );
  }

  if (!customElements.get(plainScopedTag)) {
    class PlainScoped extends (typeof HTMLElement === 'function' ? HTMLElement : (LitElement as unknown as typeof HTMLElement)) {
      static lithonoScope = true;
      render() {
        return '<span>Plain</span>';
      }
    }
    customElements.define(plainScopedTag, PlainScoped);
  }

  const rendered = await renderPageTemplate(
    html`<test-scoped-el></test-scoped-el><test-scoped-el data-lithono-scope></test-scoped-el><test-unscoped-el></test-unscoped-el><test-plain-scoped></test-plain-scoped>`
  );
  const markup = rendered.chunks.join('');

  assert.match(markup, /<test-scoped-el\b[^>]*\bdata-lithono-scope(?:=""|(?=[\s>]))/);
  const duplicateMatches = markup.match(/<test-scoped-el\b[^>]*data-lithono-scope[^>]*data-lithono-scope/g);
  assert.equal(duplicateMatches, null, 'must not duplicate data-lithono-scope');
  assert.doesNotMatch(markup, /<test-unscoped-el\b[^>]*data-lithono-scope/);
  assert.match(markup, /<test-plain-scoped\b[^>]*\bdata-lithono-scope/);
});

test('scopeCss passes through view-transition rules and grouping blocks while scoping regular rules', () => {
  const input = [
    '@view-transition { navigation: auto; }',
    '.poster { view-transition-name: hero-poster; }',
    '::view-transition-old(hero-poster), ::view-transition-new(hero-poster) { animation-duration: 240ms; }',
    ':root::view-transition-group(hero-poster) { animation-timing-function: ease-out; }',
    'html:active-view-transition-type(slide)::view-transition-new(root) { animation: slide-in 200ms ease; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) {',
    '    animation: none;',
    '  }',
    '}',
    '[data-note="::view-transition-old(root)"] { color: red; }',
    ':active-view-transition-type(slide) .poster { opacity: 0.9; }',
  ].join('\n');

  const res = scopeCss(input, 'lithono-page-title');
  assert.equal(res.changed, true);

  // @view-transition, ::view-transition* rules, and pure view-transition @media stay unwrapped
  assert.match(res.code, /^@view-transition \{ navigation: auto; \}/);
  assert.match(
    res.code,
    /\n::view-transition-old\(hero-poster\), ::view-transition-new\(hero-poster\) \{ animation-duration: 240ms; \}\n/
  );
  assert.match(
    res.code,
    /\n:root::view-transition-group\(hero-poster\) \{ animation-timing-function: ease-out; \}\n/
  );
  assert.match(
    res.code,
    /\nhtml:active-view-transition-type\(slide\)::view-transition-new\(root\) \{ animation: slide-in 200ms ease; \}\n/
  );
  assert.match(
    res.code,
    /\n@media \(prefers-reduced-motion: reduce\) \{\n  ::view-transition-group\(\*\), ::view-transition-old\(\*\), ::view-transition-new\(\*\) \{\n    animation: none;\n  \}\n\}\n/
  );

  // Regular rules (including view-transition-name declarations, attribute strings, and page descendants) stay scoped
  assert.match(
    res.code,
    /@scope \(lithono-page-title\) to \(\[data-lithono-scope\] > \*\) \{\n  \.poster \{ view-transition-name: hero-poster; \}\n\}/
  );
  assert.match(
    res.code,
    /@scope \(lithono-page-title\) to \(\[data-lithono-scope\] > \*\) \{\n  \[data-note="::view-transition-old\(root\)"\] \{ color: red; \}\n  :active-view-transition-type\(slide\) \.poster \{ opacity: 0\.9; \}\n\}/
  );
});
