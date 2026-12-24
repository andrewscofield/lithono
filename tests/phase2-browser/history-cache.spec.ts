import { test, expect } from '@playwright/test';

test('historyCache restores live DOM, component state, and #main-content scroll on Back/Forward without refetching', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  const fetchedUrls: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/phase2/') && req.resourceType() === 'fetch') {
      fetchedUrls.push(`${url.pathname}${url.search}`);
    }
  });

  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  // Enable historyCache on boot data, create a #main-content scroll container,
  // mutate component counter state, and scroll #main-content down.
  await page.evaluate(async () => {
    const { getLithonoData, setLithonoData } = await import('/src/framework/client/data.ts' as string);
    const data = getLithonoData();
    data.historyCache = { enabled: true, maxEntries: 5, maxAgeMs: 60_000 };
    setLithonoData(data);

    const layout = document.querySelector('phase2-layout') as HTMLElement;
    const outlet = layout.querySelector('.outlet') as HTMLElement;
    outlet.id = 'main-content';
    outlet.style.height = '180px';
    outlet.style.overflowY = 'auto';
    const spacer = document.createElement('div');
    spacer.style.height = '1200px';
    document.querySelector('phase2-page')?.append(spacer);

    // Tag the live page element to verify exact DOM node preservation on Back.
    (window as unknown as Record<string, unknown>).__alphaPageNode = document.querySelector('phase2-page');
  });

  // Increment an in-memory counter on alpha, then scroll #main-content down before navigating away.
  await page.locator('li[data-key="a"] button').click();
  await expect(page.locator('li[data-key="a"] button')).toHaveText('count 1');
  await page.evaluate(() => {
    const main = document.getElementById('main-content');
    if (main) main.scrollTop = 340;
  });

  // Navigate forward to beta (should fetch beta and reset #main-content scrollTop to 0).
  await page.evaluate(async () => {
    const { navigate } = await import('/src/framework/client/router.ts' as string);
    await navigate('/phase2/beta?rev=1');
  });
  await expect(page.locator('phase2-page h1')).toHaveText('revision 1');
  expect(fetchedUrls).toEqual(['/phase2/beta?rev=1']);
  expect(await page.evaluate(() => document.getElementById('main-content')?.scrollTop)).toBe(0);

  // Also enable historyCache on beta's boot data so Back checks cacheCfg.enabled.
  await page.evaluate(async () => {
    const { getLithonoData, setLithonoData } = await import('/src/framework/client/data.ts' as string);
    const data = getLithonoData();
    data.historyCache = { enabled: true, maxEntries: 5, maxAgeMs: 60_000 };
    setLithonoData(data);
  });

  // Press browser Back -> must restore alpha from cache with 0 additional fetches,
  // preserving exact DOM node, counter state, and #main-content scrollTop!
  fetchedUrls.length = 0;
  const restoredEvent = page.evaluate(
    () =>
      new Promise<{ url: string; restoredFromCache?: boolean }>((resolve) => {
        document.addEventListener(
          'lithono:navigation',
          (event) => resolve((event as CustomEvent<{ url: string; restoredFromCache?: boolean }>).detail),
          { once: true }
        );
      })
  );
  await page.goBack();
  const navDetail = await restoredEvent;

  expect(navDetail.restoredFromCache).toBe(true);
  expect(fetchedUrls).toEqual([]);
  await expect(page.locator('phase2-page h1')).toHaveText('revision 0');
  await expect(page.locator('li[data-key="a"] button')).toHaveText('count 1');
  expect(
    await page.evaluate(() => ({
      sameNode: document.querySelector('phase2-page') === (window as unknown as Record<string, unknown>).__alphaPageNode,
      scrollTop: document.getElementById('main-content')?.scrollTop,
    }))
  ).toEqual({ sameNode: true, scrollTop: 340 });

  // Pressing Forward should also restore beta from cache without refetching.
  const forwardEvent = page.evaluate(
    () =>
      new Promise<{ restoredFromCache?: boolean }>((resolve) => {
        document.addEventListener(
          'lithono:navigation',
          (event) => resolve((event as CustomEvent<{ restoredFromCache?: boolean }>).detail),
          { once: true }
        );
      })
  );
  await page.goForward();
  expect((await forwardEvent).restoredFromCache).toBe(true);
  expect(fetchedUrls).toEqual([]);
  await expect(page.locator('phase2-page h1')).toHaveText('revision 1');

  // Running a mutating POST action must automatically invalidate the history cache.
  await page.evaluate(async () => {
    const host = document.querySelector('phase2-page') as HTMLElement & { actionMap: { save(): Promise<unknown> } };
    await host.actionMap.save();
  });

  const afterActionBack = page.evaluate(
    () =>
      new Promise<{ restoredFromCache?: boolean }>((resolve) => {
        document.addEventListener(
          'lithono:navigation',
          (event) => resolve((event as CustomEvent<{ restoredFromCache?: boolean }>).detail),
          { once: true }
        );
      })
  );
  await page.goBack();
  expect((await afterActionBack).restoredFromCache).toBeUndefined();
  expect(fetchedUrls).toEqual(['/phase2/beta?rev=1&_action=save', '/phase2/alpha?rev=0']);

  expect(errors).toEqual([]);
});

test('router falls back to full navigation when server buildId changes across a deploy', async ({ page }) => {
  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  // Inject a mismatched buildId into the fetched HTML response for /phase2/beta.
  await page.route('**/phase2/beta*', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const patched = html.replace('"path":"/phase2/beta"', '"path":"/phase2/beta","buildId":"new-deploy-999"');
    await route.fulfill({ response, body: patched });
  });

  await page.evaluate(async () => {
    const { getLithonoData, setLithonoData } = await import('/src/framework/client/data.ts' as string);
    const data = getLithonoData();
    data.buildId = 'old-deploy-111';
    setLithonoData(data);
    (window as unknown as Record<string, unknown>).__sameDocumentMarker = true;
  });

  await Promise.all([
    page.waitForURL('**/phase2/beta?rev=1'),
    page.evaluate(async () => {
      const { navigate } = await import('/src/framework/client/router.ts' as string);
      void navigate('/phase2/beta?rev=1');
    }),
  ]);
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  // Full document reload happened, so the old window marker is gone.
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).__sameDocumentMarker)).toBeUndefined();
  await expect(page.locator('phase2-page h1')).toHaveText('revision 1');
});

test('historyCache still caches non-hydrated outlets that keep defer-hydration', async ({ page }) => {
  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  // Simulate a `hydrate: false` page (like a streaming HTML-only shell) where the page element
  // retains `defer-hydration` permanently and is NOT listed in `hydrationTags`.
  await page.evaluate(async () => {
    const { getLithonoData, setLithonoData } = await import('/src/framework/client/data.ts' as string);
    const data = getLithonoData();
    data.historyCache = { enabled: true, maxEntries: 5, maxAgeMs: 60_000 };
    data.hydrate = false;
    data.hydrationTags = ['phase2-layout'];
    setLithonoData(data);

    const pageEl = document.querySelector('phase2-page')!;
    pageEl.setAttribute('defer-hydration', '');
    (window as unknown as Record<string, unknown>).__staticPageNode = pageEl;
  });

  await page.evaluate(async () => {
    const { navigate } = await import('/src/framework/client/router.ts' as string);
    await navigate('/phase2/beta?rev=1');
  });
  await expect(page.locator('phase2-page h1')).toHaveText('revision 1');

  await page.evaluate(async () => {
    const { getLithonoData, setLithonoData } = await import('/src/framework/client/data.ts' as string);
    const data = getLithonoData();
    data.historyCache = { enabled: true, maxEntries: 5, maxAgeMs: 60_000 };
    setLithonoData(data);
  });

  const restoredEvent = page.evaluate(
    () =>
      new Promise<{ restoredFromCache?: boolean }>((resolve) => {
        document.addEventListener(
          'lithono:navigation',
          (event) => resolve((event as CustomEvent<{ restoredFromCache?: boolean }>).detail),
          { once: true }
        );
      })
  );
  await page.goBack();
  expect((await restoredEvent).restoredFromCache).toBe(true);
  expect(
    await page.evaluate(
      () => document.querySelector('phase2-page') === (window as unknown as Record<string, unknown>).__staticPageNode
    )
  ).toBe(true);
});
