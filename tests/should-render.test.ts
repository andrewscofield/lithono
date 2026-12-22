import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import '../src/framework/server/dom-shim.ts';
import { html } from 'lit';
import { renderLight } from '@lit-labs/ssr-client/directives/render-light.js';
import { LithonoElement } from '../src/framework/client/lithono.ts';
import { compileComponentRender } from '../src/framework/compiler/html.ts';
import { renderPageTemplate } from '../src/framework/server/render.ts';

test('compiled component render honors shouldRender() in SSR and returns nothing when false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-should-render-'));
  try {
    mkdirSync(join(root, 'src/components/guarded-card'), { recursive: true });
    const htmlFile = join(root, 'src/components/guarded-card/guarded-card.html');
    writeFileSync(htmlFile, '<article><h2>${this.title}</h2></article>');

    const compiled = compileComponentRender(htmlFile, '<article><h2>${this.title}</h2></article>');
    assert.match(compiled.renderMethod, /shouldRender/);

    const modCode = `${compiled.imports
      .map((line) => line.replace("'lit'", JSON.stringify(import.meta.resolve('lit'))))
      .join('\n')}
export const renderFn = ${compiled.renderMethod};
`;
    const { renderFn } = (await import(
      `data:text/javascript;base64,${Buffer.from(modCode).toString('base64')}`
    )) as { renderFn: () => unknown };

    const tag = 'test-guarded-card';
    if (!customElements.get(tag)) {
      class GuardedCard extends LithonoElement {
        static override root = 'light' as const;
        static override properties = {
          ready: { type: Boolean },
          title: { type: String },
        };
        ready = false;
        title = 'Visible Card';
        override shouldRender(): boolean {
          return this.ready;
        }
      }
      GuardedCard.prototype.render = renderFn;
      customElements.define(tag, GuardedCard);
    }

    const empty = await renderPageTemplate(html`<test-guarded-card .ready=${false}>${renderLight()}</test-guarded-card>`);
    assert.doesNotMatch(empty.chunks.join(''), /Visible Card/);
    assert.doesNotMatch(empty.chunks.join(''), /<article>/);

    const shown = await renderPageTemplate(html`<test-guarded-card .ready=${true}>${renderLight()}</test-guarded-card>`);
    assert.match(shown.chunks.join(''), /<article><h2><!--lit-part-->Visible Card<!--\/lit-part--><\/h2><\/article>/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
