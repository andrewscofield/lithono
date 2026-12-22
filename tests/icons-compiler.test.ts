import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import '../src/framework/server/dom-shim.ts';
import { render } from '@lit-labs/ssr';
import { collectResult } from '@lit-labs/ssr/lib/render-result.js';
import { html } from 'lit';
import { compileComponentRender, compileHtml } from '../src/framework/compiler/html.ts';
import {
  ICON_VIRTUAL_PREFIX,
  compileIconModule,
  resolveIconPath,
} from '../src/framework/compiler/icons.ts';
import { parseModule } from '../src/framework/compiler/parser.ts';

function withTempApp(run: (root: string) => void | Promise<void>): Promise<void> | void {
  const root = mkdtempSync(join(tmpdir(), 'lithono-icons-'));
  try {
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('compileHtml deduplicates <lithono-icon> imports, omits loaderKeys, and tracks watchFiles', () => {
  withTempApp((root) => {
    const iconFile = join(root, 'src/assets/icons/check.svg');
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    writeFileSync(
      iconFile,
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 12l5 5L20 7" /></svg>'
    );

    const compiled = compileHtml(
      '<button><lithono-icon name="check" size="18" color="var(--brand)"></lithono-icon><lithono-icon name="check" class="extra"></lithono-icon></button>',
      { file: join(root, 'src/pages/page.html'), kind: 'page', hydrateOverride: false }
    );

    const importMatches = compiled.code.match(/virtual:lithono-icon\/check/g) ?? [];
    assert.equal(importMatches.length, 1);
    assert.match(compiled.code, /import __lithonoIcon_0 from "virtual:lithono-icon\/check";/);
    assert.match(compiled.code, /__lithonoIcon_0\(\{ size: "18", color: "var\(--brand\)" \}\)/);
    assert.match(compiled.code, /__lithonoIcon_0\(\{ class: "extra" \}\)/);
    assert.deepEqual(compiled.loaderKeys, []);
    assert.ok(compiled.watchFiles.includes(iconFile));
    assert.ok(compiled.dependencies?.imports.includes(`${ICON_VIRTUAL_PREFIX}check`));
    parseModule(compiled.code);
  });
});

test('compileComponentRender emits virtual icon imports for component trios', () => {
  withTempApp((root) => {
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });
    mkdirSync(join(root, 'src/components/action-btn'), { recursive: true });
    writeFileSync(
      join(root, 'src/assets/icons/search.svg'),
      '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="8" /></svg>'
    );

    const rendered = compileComponentRender(
      join(root, 'src/components/action-btn/action-btn.html'),
      '<button><lithono-icon name="search" aria-label="${this.label}"></lithono-icon></button>'
    );

    assert.ok(rendered.imports.some((line) => line.includes('virtual:lithono-icon/search')));
    assert.match(rendered.renderMethod, /__lithonoIcon_0\(\{ ariaLabel: this\.label \}\)/);
  });
});

test('compileIconModule strips prolog/scripts, defaults fill=currentColor, and renders in Lit SSR', async () => {
  const source = `<?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
    <svg viewBox="0 0 24 24"><script>alert(1)</script><path d="M5 12h14" /></svg>`;

  const moduleCode = compileIconModule(source, 'arrow');
  assert.doesNotMatch(moduleCode, /<script|alert\(1\)|<\?xml|<!DOCTYPE/);
  assert.match(moduleCode, /fill="currentColor"/);
  assert.match(moduleCode, /const body = svg`<path d="M5 12h14" \/>`/);

  const resolvedModuleCode = moduleCode
    .replace("'lit'", JSON.stringify(import.meta.resolve('lit')))
    .replace(
      "'lit/directives/if-defined.js'",
      JSON.stringify(import.meta.resolve('lit/directives/if-defined.js'))
    );
  const dataUrl = `data:text/javascript;base64,${Buffer.from(resolvedModuleCode).toString('base64')}`;
  const mod = (await import(dataUrl)) as { default: (props?: Record<string, string>) => unknown };

  const decorativeHtml = await collectResult(
    render(html`${mod.default({ size: '18', color: 'var(--muted)', class: 'nav-icon' })}`)
  );
  assert.match(decorativeHtml, /class="lithono-icon nav-icon"/);
  assert.match(decorativeHtml, /width="18"/);
  assert.match(decorativeHtml, /height="18"/);
  assert.match(decorativeHtml, /style="color: var\(--muted\);"/);
  assert.match(decorativeHtml, /aria-hidden="true"/);
  assert.match(decorativeHtml, /<path d="M5 12h14"/);

  const labeledHtml = await collectResult(
    render(html`${mod.default({ ariaLabel: 'Next page' })}`)
  );
  assert.match(labeledHtml, /aria-label="Next page"/);
  assert.doesNotMatch(labeledHtml, /aria-hidden="true"/);
});

test('<lithono-icon> validates static icon names, missing files, path traversal, and closing tags', () => {
  withTempApp((root) => {
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    const pageFile = join(root, 'src/pages/page.html');

    assert.throws(
      () => resolveIconPath(root, '${iconName}'),
      /must be a static icon name/
    );
    assert.throws(
      () => resolveIconPath(root, '../secret'),
      /invalid <lithono-icon name/
    );
    assert.throws(
      () => resolveIconPath(root, 'missing-icon'),
      /not found at src\/assets\/icons\/missing-icon\.svg/
    );
    assert.throws(
      () =>
        compileHtml('<lithono-icon name="check" /><span>text</span>', {
          file: pageFile,
          kind: 'page',
        }),
      /closing tag/
    );
  });
});

test('<lithono-icon> supports statically-narrowed ternaries, sibling .ts getters, and hidden prop', async () => {
  await withTempApp(async (root) => {
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });
    mkdirSync(join(root, 'src/components/media-badge'), { recursive: true });
    writeFileSync(join(root, 'src/assets/icons/user.svg'), '<svg viewBox="0 0 24 24"><circle r="4" /></svg>');
    writeFileSync(join(root, 'src/assets/icons/film.svg'), '<svg viewBox="0 0 24 24"><rect width="12" height="12" /></svg>');
    writeFileSync(
      join(root, 'src/components/media-badge/media-badge.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class MediaBadge extends LithonoElement {
  mediaType: 'person' | 'movie' = 'movie';
  dynamicName: string = 'film';

  get typedIcon(): 'user' | 'film' {
    return this.mediaType === 'person' ? 'user' : 'film';
  }

  get inferredIcon() {
    if (this.mediaType === 'person') return 'user';
    return 'film';
  }
}
`
    );

    const htmlFile = join(root, 'src/components/media-badge/media-badge.html');

    // 1. Inline ternary
    const inline = compileComponentRender(
      htmlFile,
      `<lithono-icon name="\${this.mediaType === 'person' ? 'user' : 'film'}" size="32" hidden="\${!this.visible}"></lithono-icon>`
    );
    assert.ok(inline.imports.some((line) => line.includes('virtual:lithono-icon/user')));
    assert.ok(inline.imports.some((line) => line.includes('virtual:lithono-icon/film')));
    assert.match(inline.renderMethod, /hidden: !this\.visible/);
    assert.match(inline.renderMethod, /"user": __lithonoIcon_0, "film": __lithonoIcon_1/);

    // 2. Sibling .ts getter with literal union return type
    const fromTypedGetter = compileComponentRender(
      htmlFile,
      `<lithono-icon name="\${this.typedIcon}" size="24"></lithono-icon>`
    );
    assert.ok(fromTypedGetter.imports.some((line) => line.includes('virtual:lithono-icon/user')));
    assert.ok(fromTypedGetter.imports.some((line) => line.includes('virtual:lithono-icon/film')));
    assert.match(fromTypedGetter.renderMethod, /\[this\.typedIcon\]/);

    // 3. Sibling .ts getter with inferred literal return statements
    const fromInferredGetter = compileComponentRender(
      htmlFile,
      `<lithono-icon name="\${this.inferredIcon}"></lithono-icon>`
    );
    assert.ok(fromInferredGetter.imports.some((line) => line.includes('virtual:lithono-icon/user')));
    assert.ok(fromInferredGetter.imports.some((line) => line.includes('virtual:lithono-icon/film')));

    // 4. Unconstrained dynamic string fails at compile time with clear guidance
    assert.throws(
      () =>
        compileComponentRender(
          htmlFile,
          `<lithono-icon name="\${this.dynamicName}"></lithono-icon>`
        ),
      /could not be narrowed to static icon names/
    );

    // 5. Compiled icon module renders ?hidden when props.hidden is truthy and omits it when falsy
    const modCode = compileIconModule('<svg viewBox="0 0 24 24"><path d="M5 12h14" /></svg>', 'check')
      .replace("'lit'", JSON.stringify(import.meta.resolve('lit')))
      .replace(
        "'lit/directives/if-defined.js'",
        JSON.stringify(import.meta.resolve('lit/directives/if-defined.js'))
      );
    const mod = (await import(`data:text/javascript;base64,${Buffer.from(modCode).toString('base64')}`)) as {
      default: (props?: Record<string, unknown>) => unknown;
    };
    const visibleHtml = await collectResult(render(html`${mod.default({ hidden: false })}`));
    assert.doesNotMatch(visibleHtml, /(?<!-)hidden(?=[\s>=])/);
    const hiddenHtml = await collectResult(render(html`${mod.default({ hidden: true })}`));
    assert.match(hiddenHtml, /(?<!-)hidden(?=[\s>=])/);
  });
});
