import { expect, test } from '@playwright/test';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';

test('listings insert direct cards by default and can group each yield on refresh', async ({ page }) => {
  await page.goto('/listings');
  const region = page.locator('[data-lithono-region="listings"]');
  await expect(region).toHaveAttribute('data-stream-status', 'done');
  await expect(region.locator(':scope > article.card').first()).toBeVisible();
  await expect(region.locator('[data-lithono-batch]')).toHaveCount(0);

  const oldId = await region.getAttribute('data-stream-id');
  await region.evaluate(target => target.setAttribute('data-lithono-batch-wrapper', ''));
  await page.getByLabel('Location or address').fill('Bend');
  await page.getByRole('button', { name: 'Search properties' }).click();
  await expect(region).not.toHaveAttribute('data-stream-id', oldId!);
  await expect(region).toHaveAttribute('data-stream-status', 'done');
  await expect(region.locator(':scope > div[data-lithono-batch] > article.card').first()).toBeVisible();
  await expect(region.locator(':scope > article.card')).toHaveCount(0);
});

test('measure visible content and first interaction on streamed showcase routes', async ({ page }, testInfo) => {
  await page.goto('/register');
  await page.getByLabel('Name', { exact: true }).fill('Stream measurements');
  await page.getByLabel('Email', { exact: true }).fill(`stream-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('stream-benchmark-password');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).not.toHaveURL(/\/register/);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  async function taskMs() {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return metrics.find(metric => metric.name === 'TaskDuration')!.value * 1000;
  }
  const results = [];
  for (const path of ['listings', 'dashboard', 'inventory']) {
    const cpu = await taskMs();
    const start = performance.now();
    const response = await page.goto('/' + path, { waitUntil: 'commit' });
    expect(response?.status()).toBe(200);
    const complete = page.waitForFunction(() => {
      const regions = [...document.querySelectorAll('[data-lithono-region]')];
      return regions.length > 0 && regions.every(region => region.getAttribute('data-stream-status') === 'done');
    }).then(() => performance.now() - start);
    const useful = path === 'listings' ? page.locator('.card h2 a').first()
      : path === 'dashboard' ? page.getByRole('heading', { name: 'Completed work' })
      : page.locator('inventory-editor summary').first();
    await expect(useful).toBeVisible();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const firstUsefulPaintMs = performance.now() - start;
    if (path === 'listings') {
      const search = page.getByLabel('Location or address');
      await search.fill('Bend');
      await expect(search).toHaveValue('Bend');
    } else if (path === 'dashboard') {
      await page.getByText('Native metric table', { exact: true }).click();
      await expect(page.locator('details table').first()).toBeHidden();
    } else {
      await useful.click();
      await expect(page.locator('inventory-editor input[name="stock"]').first()).toBeVisible();
    }
    const firstInteractionMs = performance.now() - start;
    const completionMs = await complete;
    const mainThreadMs = await taskMs() - cpu;
    const gzipBytes = gzipSync(await response!.body()).length;
    results.push({ path, firstUsefulPaintMs, firstInteractionMs, completionMs, mainThreadMs, gzipBytes });
  }
  await testInfo.attach('stream-measurements.json', {
    body: JSON.stringify(results, null, 2), contentType: 'application/json',
  });
});
