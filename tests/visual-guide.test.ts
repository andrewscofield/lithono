import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildVisualGuideHref,
  parseExpandHref,
  parseFocus,
  parseLayers,
  parseView,
  parseVisualFenceMeta,
  parseZoom,
  visualSummaryMarkdown,
} from '../src/lib/visual-guide-model.ts';
import {
  componentGuideSummaryMarkdown,
  parseComponentGuideFenceMeta,
  parseComponentShape,
} from '../src/lib/component-guide-model.ts';
import { buildDocumentation } from '../tools/documentation.ts';
import { checkProjectConventions } from '../src/framework/cli/check-conventions.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

test('visual-guide-model strictly allowlists attributes and rejects unsafe expand-hrefs', () => {
  assert.equal(parseZoom('blocks'), 'blocks');
  assert.equal(parseZoom('evil'), 'blueprint');
  assert.equal(parseFocus('component'), 'component');
  assert.equal(parseFocus('unknown'), 'all');
  assert.equal(parseView('built'), 'built');
  assert.equal(parseView('other'), 'source');
  assert.deepEqual(parseLayers('html,ts,bogus,html'), ['html', 'ts']);
  assert.deepEqual(parseLayers('bogus'), ['html', 'css', 'ts']);
  assert.equal(parseExpandHref('javascript:alert(1)'), '/docs/visual-guide');
  assert.equal(parseExpandHref('//evil.example/x'), '/docs/visual-guide');
  assert.equal(parseExpandHref('/docs/visual-guide?focus=page'), '/docs/visual-guide?focus=page');

  const cfg = parseVisualFenceMeta('zoom="code" focus="component" view="built" layers="html,ts" compact');
  assert.equal(cfg.zoom, 'code');
  assert.equal(cfg.focus, 'component');
  assert.equal(cfg.view, 'built');
  assert.deepEqual(cfg.layers, ['html', 'ts']);
  assert.equal(cfg.compact, true);
  assert.equal(cfg.controls, 'minimal');
  assert.equal(
    cfg.expandHref,
    buildVisualGuideHref({ focus: 'component', zoom: 'code', view: 'built', layers: ['html', 'ts'] })
  );
  assert.match(visualSummaryMarkdown(cfg), /Component Trio/);
});

test('buildDocumentation renders lithono-visual fences safely into HTML and prose Markdown', async () => {
  const { articles } = await buildDocumentation(repoRoot);
  const guide = articles.find((a) => a.id === 'visual-guide');
  assert.ok(guide, 'visual-guide article must exist in docs navigation');

  const components = articles.find((a) => a.id === 'components');
  assert.ok(components);
  assert.match(components.html, /<lithono-visual-guide[^>]*focus="component"[^>]*compact/);
  assert.match(components.html, /<lithono-component-guide[^>]*shape="trio"[^>]*compact/);
  assert.match(components.html, /class="lvg-noscript"/);
  assert.match(components.html, /class="lcg-noscript"/);
  assert.doesNotMatch(components.markdown, /```lithono-visual/);
  assert.doesNotMatch(components.markdown, /```lithono-component-visual/);
  assert.match(components.markdown, /Visual architecture \(Component Trio\)/);
  assert.match(components.markdown, /Component compilation \(Full Component Trio\)/);

  assert.equal(parseComponentShape('html-only'), 'html-only');
  assert.equal(parseComponentShape('invalid'), 'trio');
  const compCfg = parseComponentGuideFenceMeta('shape="single-ts" compact');
  assert.equal(compCfg.shape, 'single-ts');
  assert.equal(compCfg.compact, true);
  assert.match(componentGuideSummaryMarkdown(compCfg), /Standard Lit \.ts Component/);

  const rendering = articles.find((a) => a.id === 'rendering');
  assert.ok(rendering);
  assert.match(rendering.html, /<lithono-visual-guide[^>]*view="built"/);
});

test('new visual-guide files pass convention checks with zero warnings', () => {
  const warnings = checkProjectConventions(repoRoot).filter(
    (w) =>
      w.file.includes('lithono-visual-guide') ||
      w.file.includes('lithono-visual-files') ||
      w.file.includes('lithono-component-guide') ||
      w.file.includes('docs/visual-guide')
  );
  assert.deepEqual(warnings, []);
});
