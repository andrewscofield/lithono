import { test, expect } from '@playwright/test';

interface RecordedTransitionEvent {
  name: string;
  from?: string;
  to?: string;
  samePage?: boolean;
  popstate?: boolean;
  types?: string[];
  hasTransition?: boolean;
  skipped?: boolean;
  triggerId?: string | null;
  attrDuringEvent?: string | null;
}

test('router runs view transitions and emits global lifecycle events including lithono:transition-finished', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  const result = await page.evaluate(async () => {
    const events: RecordedTransitionEvent[] = [];
    const finishPromises: Array<() => void> = [];
    const nextFinished = () =>
      new Promise<void>((resolve) => {
        finishPromises.push(resolve);
      });

    const record = (name: string) => (event: Event) => {
      const detail = (event as CustomEvent).detail as {
        from?: string;
        to?: string;
        samePage?: boolean;
        popstate?: boolean;
        types?: string[];
        transition?: ViewTransition;
        skipped?: boolean;
        triggerElement?: Element | null;
      };
      if (name === 'lithono:before-swap' && detail.types?.includes('slide')) {
        detail.types.push('custom-hook');
      }
      events.push({
        name,
        from: detail.from ? new URL(detail.from).pathname : undefined,
        to: detail.to ? new URL(detail.to).pathname : undefined,
        samePage: detail.samePage,
        popstate: detail.popstate,
        types: detail.types ? [...detail.types] : undefined,
        hasTransition: Boolean(detail.transition),
        skipped: detail.skipped,
        triggerId: detail.triggerElement?.id ?? null,
        attrDuringEvent: document.documentElement.getAttribute('data-lithono-transition'),
      });
      if (name === 'lithono:transition-finished') {
        finishPromises.shift()?.();
      }
    };

    document.addEventListener('lithono:before-swap', record('lithono:before-swap'));
    document.addEventListener('lithono:after-swap', record('lithono:after-swap'));
    document.addEventListener('lithono:navigation', (event) => {
      const detail = (event as CustomEvent<{ url: string }>).detail;
      events.push({ name: 'lithono:navigation', to: new URL(detail.url).pathname });
    });
    document.addEventListener('lithono:transition-ready', record('lithono:transition-ready'));
    document.addEventListener('lithono:transition-finished', record('lithono:transition-finished'));

    // 1. Declarative link click with data-lithono-transition="slide"
    const link = document.createElement('a');
    link.id = 'slide-link';
    link.href = '/phase2/beta?rev=1';
    link.setAttribute('data-lithono-transition', 'slide');
    link.textContent = 'Go Beta';
    document.body.append(link);

    const firstDone = nextFinished();
    link.click();
    await firstDone;

    const afterFirst = [...events];
    const attrAfterFirst = document.documentElement.getAttribute('data-lithono-transition');
    events.length = 0;

    // 2. Programmatic navigate with viewTransition: false (opt-out still emits lithono:transition-finished with skipped: true)
    const { navigate } = await import('/src/framework/client/router.ts' as string);
    const secondDone = nextFinished();
    await navigate('/phase2/gamma?rev=2', { viewTransition: false });
    await secondDone;

    const afterSecond = [...events];
    events.length = 0;

    // 3. Same-page navigation with explicit viewTransition: true
    const thirdDone = nextFinished();
    await navigate('/phase2/gamma?rev=3', { viewTransition: true });
    await thirdDone;

    const afterThird = [...events];

    return {
      afterFirst,
      attrAfterFirst,
      afterSecond,
      afterThird,
      finalPath: location.pathname,
      finalHeading: document.querySelector('phase2-page h1')?.textContent,
    };
  });

  // 1. Cross-route view transition
  expect(result.afterFirst.map((e) => e.name)).toEqual([
    'lithono:before-swap',
    'lithono:after-swap',
    'lithono:navigation',
    'lithono:transition-ready',
    'lithono:transition-finished',
  ]);
  expect(result.afterFirst[0]).toMatchObject({
    name: 'lithono:before-swap',
    from: '/phase2/alpha',
    to: '/phase2/beta',
    samePage: false,
    triggerId: 'slide-link',
    types: ['slide', 'custom-hook'],
  });
  expect(result.afterFirst[4]).toMatchObject({
    name: 'lithono:transition-finished',
    from: '/phase2/alpha',
    to: '/phase2/beta',
    types: ['slide', 'custom-hook'],
    hasTransition: true,
    skipped: false,
    attrDuringEvent: null,
  });
  expect(result.attrAfterFirst).toBeNull();

  // 2. Opt-out navigation
  expect(result.afterSecond.map((e) => e.name)).toEqual([
    'lithono:before-swap',
    'lithono:after-swap',
    'lithono:navigation',
    'lithono:transition-finished',
  ]);
  expect(result.afterSecond[3]).toMatchObject({
    name: 'lithono:transition-finished',
    hasTransition: false,
    skipped: true,
  });

  // 3. Same-page view transition
  expect(result.afterThird.map((e) => e.name)).toEqual([
    'lithono:before-swap',
    'lithono:after-swap',
    'lithono:navigation',
    'lithono:transition-ready',
    'lithono:transition-finished',
  ]);
  expect(result.afterThird[4]).toMatchObject({
    name: 'lithono:transition-finished',
    samePage: true,
    hasTransition: true,
    skipped: false,
    types: ['same-page'],
  });
  expect(result.finalPath).toBe('/phase2/gamma');
  expect(result.finalHeading).toBe('revision 3');
  expect(errors).toEqual([]);
});

test('router skips view transition under prefers-reduced-motion while still firing lithono:transition-finished', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  const finished = await page.evaluate(async () => {
    let startCalled = false;
    const orig = document.startViewTransition;
    if (orig) {
      document.startViewTransition = ((...args: Parameters<typeof orig>) => {
        startCalled = true;
        return orig.apply(document, args);
      }) as typeof orig;
    }

    const done = new Promise<{ skipped?: boolean; hasTransition: boolean }>((resolve) => {
      document.addEventListener(
        'lithono:transition-finished',
        (event) => {
          const detail = (event as CustomEvent).detail as { skipped?: boolean; transition?: ViewTransition };
          resolve({ skipped: detail.skipped, hasTransition: Boolean(detail.transition) });
        },
        { once: true }
      );
    });

    const { navigate } = await import('/src/framework/client/router.ts' as string);
    await navigate('/phase2/beta?rev=1', { viewTransition: true });
    return { ...(await done), startCalled };
  });

  expect(finished).toEqual({ skipped: true, hasTransition: false, startCalled: false });
});

test('router hover and tap prefetch warm responses once and reuse them on navigation', async ({ page }) => {
  await page.goto('/phase2/alpha?rev=0');
  await page.waitForFunction(() => !!customElements.get('phase2-page') && !document.querySelector('[defer-hydration]'));

  const requests: Array<{ url: string; prefetch: string | null }> = [];
  page.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname === '/phase2/beta' || pathname === '/phase2/gamma') {
      requests.push({ url: req.url(), prefetch: req.headers()['x-lithono-prefetch'] ?? null });
    }
  });

  await page.evaluate(() => {
    const hoverLink = document.createElement('a');
    hoverLink.id = 'hover-prefetch-link';
    hoverLink.href = '/phase2/beta?rev=10';
    hoverLink.setAttribute('data-lithono-prefetch', 'hover');
    hoverLink.textContent = 'Hover Beta';
    document.body.append(hoverLink);

    const tapLink = document.createElement('a');
    tapLink.id = 'tap-prefetch-link';
    tapLink.href = '/phase2/gamma?rev=20';
    tapLink.setAttribute('data-lithono-prefetch', 'tap');
    tapLink.textContent = 'Tap Gamma';
    document.body.append(tapLink);
  });

  // Hovering triggers one debounced prefetch request.
  await page.locator('#hover-prefetch-link').hover();
  await page.waitForTimeout(180);
  expect(requests.filter((r) => r.url.includes('/phase2/beta'))).toHaveLength(1);
  expect(requests.find((r) => r.url.includes('/phase2/beta'))?.prefetch).toBe('1');

  // Clicking reuses the prefetched response without issuing a duplicate fetch.
  await page.locator('#hover-prefetch-link').click();
  await page.waitForURL('**/phase2/beta?rev=10');
  await expect(page.locator('phase2-page h1')).toHaveText('revision 10');
  expect(requests.filter((r) => r.url.includes('/phase2/beta'))).toHaveLength(1);

  // Hovering a tap-only link does NOT prefetch, while clicking (pointerdown) prefetches & reuses once.
  await page.locator('#tap-prefetch-link').hover();
  await page.waitForTimeout(180);
  expect(requests.filter((r) => r.url.includes('/phase2/gamma'))).toHaveLength(0);

  await page.locator('#tap-prefetch-link').click();
  await page.waitForURL('**/phase2/gamma?rev=20');
  await expect(page.locator('phase2-page h1')).toHaveText('revision 20');
  expect(requests.filter((r) => r.url.includes('/phase2/gamma'))).toHaveLength(1);
});
