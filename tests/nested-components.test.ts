import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProjectConventions } from '../src/framework/cli/check-conventions.ts';
import {
  findComponentDirForTag,
  findDuplicateComponentTags,
  isHtmlCssFragment,
  isHtmlOnlyElement,
} from '../src/framework/compiler/fragments.ts';
import { compileHtmlModule, isTrioHtml } from '../src/framework/compiler/html.ts';
import { parseModule } from '../src/framework/compiler/parser.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cliPath = join(repoRoot, 'cli/index.ts');
const tsxBin = join(repoRoot, 'node_modules/.bin/tsx');

function withTempDir(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'lithono-nested-comp-'));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('HTML+CSS-only component in nested folder compiles to Light-DOM LithonoElement with 0 JS', () => {
  withTempDir((root) => {
    const inputDir = join(root, 'src/components/forms/input-field');
    const pageDir = join(root, 'src/pages/signup');
    mkdirSync(inputDir, { recursive: true });
    mkdirSync(pageDir, { recursive: true });

    const inputHtml = join(inputDir, 'input-field.html');
    const inputCss = join(inputDir, 'input-field.css');
    const inputSource = [
      '<label class="field">',
      '  <span>${this.label}</span>',
      '  <input name="${this.name}" value="${this.value ?? \'\'}" />',
      '  ${when(this.helpText, () => html`<small>${this.helpText}</small>`)}',
      '  ${when(this.error, () => html`<p class="err">${this.error}</p>`)}',
      '</label>',
    ].join('\n');
    writeFileSync(inputHtml, inputSource);
    writeFileSync(inputCss, '.field { display: grid; gap: 0.25rem; }');

    assert.equal(isHtmlOnlyElement(inputHtml), true);
    assert.equal(isHtmlCssFragment(inputHtml), false);
    assert.equal(isTrioHtml(inputHtml), true);

    const compiledComp = compileHtmlModule(inputHtml, inputSource);
    parseModule(compiledComp.code);

    assert.equal(compiledComp.tagName, 'input-field');
    assert.equal(compiledComp.hydrate, false);
    assert.match(compiledComp.code, /extends LithonoElement/);
    assert.doesNotMatch(compiledComp.code, /static root =/);
    assert.match(compiledComp.code, /label: \{ type: String \}/);
    assert.match(compiledComp.code, /helpText: \{ type: String, attribute: "help-text" \}/);
    assert.match(compiledComp.code, /error: \{ type: String \}/);
    assert.match(compiledComp.code, /redefineCustomElement\(tagName, GeneratedInputField\)/);
    assert.match(compiledComp.code, /\/src\/components\/forms\/input-field\/input-field\.css/);

    const pageHtml = join(pageDir, 'page.html');
    const pageSource =
      '<form><input-field label="Email" name="email" help-text="Work email"></input-field></form>';
    writeFileSync(pageHtml, pageSource);

    const compiledPage = compileHtmlModule(pageHtml, pageSource);
    parseModule(compiledPage.code);
    assert.ok(compiledPage.childTags.includes('input-field'));
    assert.match(
      compiledPage.code,
      /import "\/src\/components\/forms\/input-field\/input-field\.html";/
    );
    assert.match(
      compiledPage.code,
      /<input-field label="Email" name="email" help-text="Work email">\$\{renderLight\(\)\}<\/input-field>/
    );
  });
});

test('HTML+CSS-only component with @click sets hydrate = true', () => {
  withTempDir((root) => {
    const dir = join(root, 'src/components/ui/copy-chip');
    mkdirSync(dir, { recursive: true });
    const htmlFile = join(dir, 'copy-chip.html');
    const source =
      '<button @click="${() => navigator.clipboard?.writeText(this.value)}">${this.label}</button>';
    writeFileSync(htmlFile, source);

    const compiled = compileHtmlModule(htmlFile, source);
    parseModule(compiled.code);
    assert.equal(compiled.hydrate, true);
    assert.match(compiled.code, /export const hydrate = true;/);
  });
});

test('nested TS component resolves from page template', () => {
  withTempDir((root) => {
    const btnDir = join(root, 'src/components/ui/buttons/action-btn');
    const pageDir = join(root, 'src/pages/home');
    mkdirSync(btnDir, { recursive: true });
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(
      join(btnDir, 'action-btn.ts'),
      'import { LithonoElement } from "lithono/client"; export default class ActionBtn extends LithonoElement {}'
    );
    const pageHtml = join(pageDir, 'page.html');
    const pageSource = '<action-btn></action-btn>';
    writeFileSync(pageHtml, pageSource);

    const compiled = compileHtmlModule(pageHtml, pageSource);
    parseModule(compiled.code);
    assert.match(
      compiled.code,
      /import "\/src\/components\/ui\/buttons\/action-btn\/action-btn\.ts";/
    );
  });
});

test('legacy bare-identifier HTML+CSS fragment continues to inline for backwards compatibility', () => {
  withTempDir((root) => {
    const dir = join(root, 'src/components/partials/page-banner');
    const pageDir = join(root, 'src/pages/about');
    mkdirSync(dir, { recursive: true });
    mkdirSync(pageDir, { recursive: true });
    const fragHtml = join(dir, 'page-banner.html');
    writeFileSync(fragHtml, '<header class="banner"><h1>${title}</h1></header>');
    writeFileSync(join(dir, 'page-banner.css'), '.banner { padding: 1rem; }');

    assert.equal(isHtmlOnlyElement(fragHtml), false);
    assert.equal(isHtmlCssFragment(fragHtml), true);

    const pageHtml = join(pageDir, 'page.html');
    const pageSource = '<page-banner title="About Us"></page-banner>';
    writeFileSync(pageHtml, pageSource);

    const compiled = compileHtmlModule(pageHtml, pageSource);
    parseModule(compiled.code);
    assert.match(
      compiled.code,
      /<header class="banner" data-lithono-scope="page-banner"><h1>About Us<\/h1><\/header>/
    );
    assert.match(compiled.code, /\/src\/components\/partials\/page-banner\/page-banner\.css/);
  });
});

test('duplicate component tags fail in compiler, checkProjectConventions, and lithono check', () => {
  withTempDir((root) => {
    const dirA = join(root, 'src/components/forms/input-field');
    const dirB = join(root, 'src/components/ui/input-field');
    const pageDir = join(root, 'src/pages');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    mkdirSync(pageDir, { recursive: true });

    writeFileSync(join(dirA, 'input-field.html'), '<input name="${this.name}" />');
    writeFileSync(join(dirB, 'input-field.html'), '<input name="${this.name}" />');
    writeFileSync(
      join(pageDir, 'page.html'),
      '<main><input-field name="email"></input-field></main>'
    );

    const dups = findDuplicateComponentTags(root);
    assert.equal(dups.length, 1);
    assert.equal(dups[0]!.tag, 'input-field');
    assert.deepEqual(dups[0]!.dirs, [
      'src/components/forms/input-field',
      'src/components/ui/input-field',
    ]);

    assert.throws(
      () => findComponentDirForTag(root, 'input-field'),
      /duplicate component tag "?<input-field>"?/i
    );

    const warnings = checkProjectConventions(root);
    assert.ok(warnings.some((w) => w.rule === 'duplicate-component-tag'));

    // lithono check must hard-fail (exit 1) even without --strict.
    const checkRes = spawnSync(tsxBin, [cliPath, 'check'], { cwd: root, encoding: 'utf8' });
    assert.equal(checkRes.status, 1);
    assert.match(checkRes.stderr, /duplicate custom element tag <input-field>/i);
  });
});

test('lithono generate supports nested subfolders and blocks duplicate tag names', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'src/components'), { recursive: true });

    const first = spawnSync(tsxBin, [cliPath, 'generate', 'forms/input-field'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(first.status, 0, first.stderr);
    assert.ok(existsSync(join(root, 'src/components/forms/input-field/input-field.ts')));
    assert.ok(existsSync(join(root, 'src/components/forms/input-field/input-field.html')));
    assert.ok(existsSync(join(root, 'src/components/forms/input-field/input-field.css')));
    assert.match(first.stdout, /Generated <input-field> at src\/components\/forms\/input-field\//);

    const dup = spawnSync(tsxBin, [cliPath, 'generate', 'ui/input-field'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(dup.status, 1);
    assert.match(dup.stderr, /already exists at src\/components\/forms\/input-field\//);
  });
});
