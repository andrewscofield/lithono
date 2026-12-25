import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBuilder } from 'vite';
import { CustomElementRegistry } from '@lit-labs/ssr-dom-shim';
import { clientAssetStem } from '../src/framework/compiler/tags.ts';
import { compileHtmlModule } from '../src/framework/compiler/html.ts';
import { discoverUsedUiSdkEntries } from '../src/framework/ui-sdk.ts';
import { lithonoViteConfig } from '../src/framework/vite.ts';

test('clientAssetStem strips host filesystem prefixes and produces clean dependency chunk names', () => {
  assert.equal(
    clientAssetStem(
      '/home/developer/project/node_modules/.pnpm/better-auth@1.7.31/node_modules/better-auth/dist/client/index.mjs'
    ),
    'better-auth-client'
  );
  assert.equal(
    clientAssetStem('/Users/alice/app/node_modules/@ui-sdk/web/dist/entries/dialog.js'),
    'ui-sdk-web-entries-dialog'
  );
  assert.equal(
    clientAssetStem('/home/developer/project/src/pages/lists/[id]/page.html'),
    'lists-id-page'
  );
  assert.equal(
    clientAssetStem('/home/developer/project/src/components/vw-media-card/vw-media-card.ts'),
    'vw-media-card'
  );
});

test('compiler stamps AST data-lithono-bind, keeps redirecting actions non-hydrated, and prunes server-only loader keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase6-ast-'));
  try {
    const pageDir = join(root, 'src/pages/profile');
    const compDir = join(root, 'src/components/profile-editor');
    const cardDir = join(root, 'src/components/card-shell');
    mkdirSync(pageDir, { recursive: true });
    mkdirSync(compDir, { recursive: true });
    mkdirSync(cardDir, { recursive: true });

    writeFileSync(join(cardDir, 'card-shell.html'), '<section class="card">${children}</section>');
    writeFileSync(
      join(compDir, 'profile-editor.ts'),
      'import { LithonoElement } from "lithono/client"; export default class ProfileEditor extends LithonoElement { profiles = []; }'
    );
    writeFileSync(
      join(pageDir, 'page.ts'),
      [
        'import { redirect } from "lithono";',
        'export async function loader() {',
        '  return { title: "Account", profiles: [{ id: 1 }], internalSecret: "do-not-ship" };',
        '}',
        'export const actions = {',
        '  logout() { return redirect("/login"); },',
        '};',
      ].join('\n')
    );
    const pageHtml = join(pageDir, 'page.html');
    const htmlSource = [
      '<h1>${data.title}</h1>',
      '<card-shell><profile-editor .profiles="${data.profiles ?? []}"></profile-editor></card-shell>',
      '<form method="post" action="${actions.logout.url}"><button type="submit">Sign out</button></form>',
    ].join('\n');
    writeFileSync(pageHtml, htmlSource);

    const compiled = compileHtmlModule(pageHtml, htmlSource);
    assert.equal(
      compiled.hydrate,
      false,
      'redirect-only actions and static-path island props should stay non-hydrated'
    );
    assert.deepEqual(compiled.clientDataKeys, ['profiles']);
    assert.match(compiled.code, /data-lithono-bind='/);
    assert.match(compiled.code, /data\.profiles/);
    assert.doesNotMatch(compiled.code, /const params = this\.params;/);
    assert.doesNotMatch(compiled.code, /const url = this\.pageUrl;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverUsedUiSdkEntries scans templates, createElement calls, and direct @ui-sdk/web subpaths', () => {
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase6-uisdk-'));
  try {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/lib'), { recursive: true });
    writeFileSync(
      join(root, 'src/pages/page.html'),
      '<ui-dialog><ui-dialog-content><ui-tabs><ui-tabs-tab value="a">A</ui-tabs-tab></ui-tabs></ui-dialog-content></ui-dialog>'
    );
    writeFileSync(
      join(root, 'src/lib/toast.ts'),
      'export async function show() { await import("@ui-sdk/web/toast"); return document.createElement("ui-popover"); }'
    );
    assert.deepEqual(discoverUsedUiSdkEntries(root), ['dialog', 'popover', 'tabs', 'toast']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production build applies hybrid CSS, UI-SDK pruning, server-only data pruning, modulePreload=false, and speculationRules', async () => {
  const repoRoot = fileURLToPath(new URL('../', import.meta.url));
  const fixtureSrc = fileURLToPath(new URL('./phase5-production/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'lithono-phase6-prod-'));
  const previousCwd = process.cwd();
  try {
    cpSync(join(fixtureSrc, 'src'), join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'src/components/island-list'), { recursive: true });
    writeFileSync(
      join(root, 'src/components/island-list/island-list.ts'),
      [
        'import { LithonoElement, html } from "lithono/client";',
        'export default class IslandList extends LithonoElement {',
        '  items: string[] = [];',
        '  render() { return html`<ul>${this.items.map((x) => html`<li>${x}</li>`)}</ul>`; }',
        '}',
      ].join('\n')
    );
    writeFileSync(
      join(root, 'src/pages/layout.css'),
      ':root { --shell-pad: 16px; } main { padding: var(--shell-pad); }'
    );
    writeFileSync(join(root, 'src/pages/layout.html'), '<div class="shell"><slot></slot></div>');
    writeFileSync(join(root, 'src/pages/page.css'), 'h1 { font-size: 2rem; }');
    writeFileSync(
      join(root, 'src/pages/page.ts'),
      [
        'export function loader() {',
        '  return {',
        '    heading: "Hybrid SSR",',
        '    items: ["Alpha", "Beta"],',
        '    serverOnlyDatabaseSecret: "classified-value-999",',
        '  };',
        '}',
      ].join('\n')
    );
    writeFileSync(
      join(root, 'src/pages/page.html'),
      [
        '<h1>${data.heading}</h1>',
        '<island-list .items="${data.items}"></island-list>',
        '<ui-dialog><ui-dialog-content>Modal</ui-dialog-content></ui-dialog>',
      ].join('\n')
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'phase6-prod', type: 'module' })
    );
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), 'dir');
    writeFileSync(
      join(root, 'lithono.config.ts'),
      [
        `import { edge, defineConfig } from '${join(repoRoot, 'src/framework/config.ts')}';`,
        `export default defineConfig({`,
        `  uiSdk: true,`,
        `  inline: 'hybrid',`,
        `  speculationRules: { eagerness: 'conservative', excludePaths: ['/admin/*'] },`,
        `  adapter: edge(),`,
        `});`,
      ].join('\n')
    );

    process.chdir(root);
    const resolvedConfig = await lithonoViteConfig({ logLevel: 'silent' })({
      command: 'build',
      mode: 'production',
    });
    assert.equal(resolvedConfig.environments?.client?.build?.modulePreload, false);
    const builder = await createBuilder(resolvedConfig);
    await builder.buildApp();

    const manifest = JSON.parse(
      readFileSync(join(root, 'dist/client/.vite/manifest.json'), 'utf8')
    ) as Record<string, { file: string }>;
    const jsFiles = Object.values(manifest)
      .map((entry) => entry.file)
      .filter((file) => file.endsWith('.js'));

    // UI-SDK pruning: dialog is bundled, unused entries like calendar/carousel/combobox are not
    assert.equal(
      jsFiles.some((file) => file.includes('dialog')),
      true,
      `expected dialog chunk in ${jsFiles.join(', ')}`
    );
    assert.equal(
      jsFiles.some((file) => file.includes('calendar') || file.includes('carousel')),
      false,
      `unused @ui-sdk entries must be pruned: ${jsFiles.join(', ')}`
    );

    // Bootstrap omits JS entries from __vite__mapDeps preload map (retaining only JS-imported CSS if any)
    const bootstrapFile = jsFiles.find((file) => file.includes('bootstrap'))!;
    const bootstrapCode = readFileSync(join(root, 'dist/client', bootstrapFile), 'utf8');
    const mapDepsMatch = bootstrapCode.match(
      /const __vite__mapDeps[\s\S]*?m\.f\s*\|\|\s*\(m\.f\s*=\s*(\[[^\]]*\])\)/
    );
    if (mapDepsMatch) {
      assert.doesNotMatch(
        mapDepsMatch[1]!,
        /\.js"/,
        'JS dependencies must be omitted from __vite__mapDeps when modulePreload is false'
      );
    }
    assert.equal(existsSync(join(root, 'dist/inspect/manifest.json')), true);

    // Verify runtime SSR HTML output
    (globalThis as { customElements?: CustomElementRegistry }).customElements =
      new CustomElementRegistry();
    const mod = await import(pathToFileURL(join(root, 'dist/server/index.js')).href);
    const app = mod.default as { fetch: (req: Request) => Promise<Response> };
    const res = await app.fetch(new Request('http://phase6.test/'));
    assert.equal(res.status, 200);
    const html = await res.text();

    // Hybrid CSS: layout.css is linked, small page.css (< 4 KB) is inlined with data-lithono-css-href
    assert.match(html, /<link rel="stylesheet" href="\/assets\/layout-[^"]+\.css">/);
    assert.match(
      html,
      /<style data-lithono-css data-lithono-css-href="\/assets\/page-[^"]+\.css">[\s\S]*font-size:\s*2rem/
    );

    // Speculation rules emitted cleanly
    assert.match(
      html,
      /<script type="speculationrules">[\s\S]*\/admin\/\*[\s\S]*"eagerness":"conservative"/
    );

    // Server-only loader key pruned from __LITHONO_DATA__ while bound data.items remains
    assert.doesNotMatch(html, /classified-value-999/);
    assert.doesNotMatch(html, /serverOnlyDatabaseSecret/);
    assert.match(html, /"items":\["Alpha","Beta"\]/);
    assert.match(html, /data-lithono-bind=/);
  } finally {
    process.chdir(previousCwd);
    rmSync(root, { recursive: true, force: true });
  }
});
