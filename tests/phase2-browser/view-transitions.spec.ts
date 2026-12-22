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
