import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const REPO_ROOT = resolve(new URL('../../', import.meta.url).pathname);

let fixtureDir = '';
let viteProc: ChildProcess | undefined;
const baseUrl = 'http://127.0.0.1:4189';

function writeFixture(relPath: string, content: string): void {
  const full = join(fixtureDir, relPath);
  mkdirSync(resolve(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

async function waitForServer(url: string, getLogs: () => string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      lastStatus = res.status;
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url} (last status: ${lastStatus})\n${getLogs()}`);
}

test.describe('Lithono 4-Tier Dev HMR', () => {
  test.beforeAll(async () => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'lithono-hmr-e2e-'));
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(fixtureDir, 'node_modules'), 'dir');

    writeFixture(
      'package.json',
      JSON.stringify({ name: 'hmr-fixture', private: true, type: 'module' })
    );
    writeFixture(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          target: 'ESNext',
          module: 'ESNext',
          moduleResolution: 'bundler',
          experimentalDecorators: true,
          useDefineForClassFields: false,
        },
      })
    );
    writeFixture(
      'lithono.config.ts',
      `import { defineConfig } from 'lithono/config';\nexport default defineConfig({ inline: 'styles', server: { entry: 'src/server.ts' } });\n`
    );
    writeFixture(
      'src/server.ts',
      `import { createLithonoApp } from 'lithono/server';\nexport default createLithonoApp();\n`
    );
    writeFixture(
      'src/app.html',
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <!--lithono:meta-->
  <!--lithono:head-->
  <script>window.__hmrBootCount = (window.__hmrBootCount || 0) + 1;</script>
</head>
<body>
  <div id="app"><!--lithono:body--></div>
  <!--lithono:data-->
</body>
</html>
`
    );
    writeFixture(
      'src/pages/layout.ts',
      `export function loader() { return { shellTitle: 'Persistent Shell' }; }\n`
    );
    writeFixture(
      'src/pages/layout.html',
      `<div class="shell"><header>\${data.shellTitle}</header><main id="main-content">\${children}</main></div>\n`
    );
    writeFixture(
      'src/pages/page.ts',
      `export function loader() { return { heading: 'Initial Page Heading' }; }\n`
    );
    writeFixture(
      'src/pages/page.html',
      `<div class="page">
  <h1 id="page-heading">\${data.heading}</h1>
  <demo-counter></demo-counter>
  <demo-private></demo-private>
  <div style="block-size: 1600px;">Spacer</div>
</div>
`
    );

    // Component A: no #private fields -> safe for Tier 1 (CSS), Tier 2 (.html), Tier 3 (.ts)
    writeFixture(
      'src/components/demo-counter/demo-counter.css',
      `.box { color: rgb(255, 0, 0); }\n`
    );
    writeFixture(
      'src/components/demo-counter/demo-counter.html',
      `<div class="box">
  <span id="counter-label">Alpha</span>
  <span id="counter-value">\${this.displayValue}</span>
  <button id="counter-inc" type="button" @click="\${this.increment}">Inc</button>
</div>
`
    );
    writeFixture(
      'src/components/demo-counter/demo-counter.ts',
      `import { state } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';

export default class DemoCounter extends LithonoElement {
  static root = 'light' as const;
  @state() count = 0;

  get displayValue(): string {
    return \`Count:\${this.count}\`;
  }

  increment(): void {
    this.count += 1;
  }
}
`
    );

    // Component B: uses #private field -> Tier 2 (.html) still patches in-place, Tier 3 (.ts) safely falls back to soft refresh
    writeFixture(
      'src/components/demo-private/demo-private.html',
      `<div class="private-box">
  <span id="private-label">PrivOne</span>
  <span id="private-secret">\${this.readSecret()}</span>
  <span id="private-count">\${this.count}</span>
  <button id="private-inc" type="button" @click="\${this.inc}">PrivInc</button>
</div>
`
    );
    writeFixture(
      'src/components/demo-private/demo-private.ts',
      `import { state } from 'lit/decorators.js';
import { LithonoElement } from 'lithono/client';

export default class DemoPrivate extends LithonoElement {
  static root = 'light' as const;
  @state() count = 0;
  #secret = 42;

  readSecret(): string {
    return \`Secret:\${this.#secret}\`;
  }

  inc(): void {
    this.count += 1;
  }
}
`
    );

    writeFixture(
      'vite.config.ts',
      `import { lithonoViteConfig } from ${JSON.stringify(join(REPO_ROOT, 'src/framework/vite.ts'))};\nexport default lithonoViteConfig({\n  server: { host: '127.0.0.1', port: 4189, strictPort: true },\n  optimizeDeps: { noDiscovery: true, entries: [] },\n});\n`
    );

    const logs: string[] = [];
    const viteBin = join(REPO_ROOT, 'node_modules/.bin/vite');
    viteProc = spawn(viteBin, ['--host', '127.0.0.1', '--port', '4189'], {
      cwd: fixtureDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    viteProc.stdout?.on('data', (chunk) => logs.push(String(chunk)));
    viteProc.stderr?.on('data', (chunk) => logs.push(String(chunk)));
    await waitForServer(baseUrl, () => logs.join(''));
  });

  test.afterAll(async () => {
    if (viteProc && !viteProc.killed) {
      viteProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
    }
    if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true });
  });

  test('hot-swaps CSS, component templates, safe component TS, and soft-refreshes unsafe TS & pages without full reloads', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto(baseUrl);
    await expect(page.locator('#counter-label')).toHaveText('Alpha');
    await expect(page.locator('#private-secret')).toHaveText('Secret:42');

    // Wait for hydration
    await expect(async () => {
      await page.locator('#counter-inc').click();
      await expect(page.locator('#counter-value')).toHaveText('Count:1');
    }).toPass();
    await page.locator('#counter-inc').click();
    await page.locator('#counter-inc').click();
    await expect(page.locator('#counter-value')).toHaveText('Count:3');

    await page.locator('#private-inc').click();
    await page.locator('#private-inc').click();
    await expect(page.locator('#private-count')).toHaveText('2');

    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 1: CSS update (zero reload, preserves state)
    writeFixture('src/components/demo-counter/demo-counter.css', `.box { color: rgb(0, 128, 0); }\n`);
    await expect(page.locator('demo-counter .box')).toHaveCSS('color', 'rgb(0, 128, 0)');
    await expect(page.locator('#counter-value')).toHaveText('Count:3');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 2: Component .html update on standard component (preserves state)
    writeFixture(
      'src/components/demo-counter/demo-counter.html',
      readFileSync(join(fixtureDir, 'src/components/demo-counter/demo-counter.html'), 'utf8').replace(
        'Alpha',
        'Beta'
      )
    );
    await expect(page.locator('#counter-label')).toHaveText('Beta');
    await expect(page.locator('#counter-value')).toHaveText('Count:3');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 2: Component .html update on component WITH #private fields (preserves state & #secret!)
    writeFixture(
      'src/components/demo-private/demo-private.html',
      readFileSync(join(fixtureDir, 'src/components/demo-private/demo-private.html'), 'utf8').replace(
        'PrivOne',
        'PrivTwo'
      )
    );
    await expect(page.locator('#private-label')).toHaveText('PrivTwo');
    await expect(page.locator('#private-secret')).toHaveText('Secret:42');
    await expect(page.locator('#private-count')).toHaveText('2');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 3: Safe Component .ts method/getter update (preserves state!)
    writeFixture(
      'src/components/demo-counter/demo-counter.ts',
      readFileSync(join(fixtureDir, 'src/components/demo-counter/demo-counter.ts'), 'utf8').replace(
        'Count:${this.count}',
        'Total:${this.count * 10}'
      )
    );
    await expect(page.locator('#counter-value')).toHaveText('Total:30');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 3 -> Tier 4 fallback: #private component .ts edit soft-refreshes route cleanly (no TypeError, layout preserved!)
    writeFixture(
      'src/components/demo-private/demo-private.ts',
      readFileSync(join(fixtureDir, 'src/components/demo-private/demo-private.ts'), 'utf8').replace(
        'Secret:${this.#secret}',
        'Vault:${this.#secret}'
      )
    );
    await expect(page.locator('#private-secret')).toHaveText('Vault:42');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);

    // Tier 4: page.ts edit soft-refreshes route while preserving layout and scroll position
    await page.evaluate(() => window.scrollTo(0, 320));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(320);

    writeFixture(
      'src/pages/page.ts',
      `export function loader() { return { heading: 'Updated Page Heading' }; }\n`
    );
    await expect(page.locator('#page-heading')).toHaveText('Updated Page Heading');
    expect(await page.evaluate(() => (window as { __hmrBootCount?: number }).__hmrBootCount)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(320);

    expect(errors).toEqual([]);
  });
});
