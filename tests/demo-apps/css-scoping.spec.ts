import { test, expect } from '@playwright/test';

test('trio CSS scoping isolates components and fragments while preserving global utilities', async ({ page }) => {
  // 1. Visual guide page: page.css + lithono-visual-guide have data-lithono-scope;
  //    CSS-less lithono-visual-files does NOT, so parent scope continues styling it.
  await page.goto('/docs/visual-guide');
  await expect(page.locator('[data-lithono-page]')).toHaveCount(1);
  await page.waitForFunction(() => !!customElements.get('lithono-visual-guide'));

  await expect(page.locator('lithono-page-docs-visual-guide')).toHaveAttribute('data-lithono-scope', '');
  await expect(page.locator('lithono-visual-guide')).toHaveAttribute('data-lithono-scope', '');
  await expect(page.locator('lithono-visual-files').first()).not.toHaveAttribute('data-lithono-scope');

  // Verify :root[data-theme="dark"] <host-tag> still styles the host inside @scope
  const themeVars = await page.evaluate(() => {
    const guide = document.querySelector('lithono-visual-guide')!;
    const prevTheme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = 'light';
    const lightHtmlVar = getComputedStyle(guide).getPropertyValue('--lvg-html').trim();
    document.documentElement.dataset.theme = 'dark';
    const darkHtmlVar = getComputedStyle(guide).getPropertyValue('--lvg-html').trim();
    if (prevTheme === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = prevTheme;
    return { lightHtmlVar, darkHtmlVar };
  });
  expect(themeVars.lightHtmlVar).not.toBe('');
  expect(themeVars.darkHtmlVar).not.toBe('');
  expect(themeVars.darkHtmlVar).not.toBe(themeVars.lightHtmlVar);

  const filesGridDisplay = await page
    .locator('lithono-visual-files .lvg-files')
    .first()
    .evaluate((el) => getComputedStyle(el).display);
  expect(filesGridDisplay).toBe('grid');

  // Verify page-scoped CSS does NOT leak into nested [data-lithono-scope] components,
  // while unscoped global styles (layout.css) still apply inside them.
  const scopeResult = await page.evaluate(() => {
    const pageHost = document.querySelector('lithono-page-docs-visual-guide')!;
    const compHost = document.querySelector('lithono-visual-guide')!;
    const pageHeading = pageHost.querySelector('h1')!;
    const compBtn = compHost.querySelector('.lvg-pill')!;

    const probeStyle = document.createElement('style');
    probeStyle.textContent = `
      @scope (lithono-page-docs-visual-guide) to ([data-lithono-scope] > *) {
        h1, button { outline: 5px solid rgb(255, 0, 128); }
        lithono-visual-guide { margin-left: 13px; }
      }
      .global-test-utility { letter-spacing: 3px; }
    `;
    document.head.append(probeStyle);
    compBtn.classList.add('global-test-utility');

    try {
      return {
        pageH1Outline: getComputedStyle(pageHeading).outlineStyle,
        compBtnOutline: getComputedStyle(compBtn).outlineStyle,
        compHostMarginLeft: getComputedStyle(compHost).marginLeft,
        compBtnLetterSpacing: getComputedStyle(compBtn).letterSpacing,
      };
    } finally {
      probeStyle.remove();
      compBtn.classList.remove('global-test-utility');
    }
  });

  expect(scopeResult.pageH1Outline).toBe('solid');
  expect(scopeResult.compBtnOutline).toBe('none');
  expect(scopeResult.compHostMarginLeft).toBe('13px');
  expect(scopeResult.compBtnLetterSpacing).toBe('3px');

  // 2. Listings page: inline fragment page-header, property-filters, property-map.css, and .card img
  await page.goto('/listings');
  await page.waitForFunction(() => !!customElements.get('property-filters'));
  await expect(page.locator('.card img').first()).toBeVisible();

  const pageHeaderRoot = page.locator('[data-lithono-scope="page-header"]');
  await expect(pageHeaderRoot).toHaveCount(1);
  expect(
    await pageHeaderRoot.evaluate((el) => getComputedStyle(el).display)
  ).toBe('flex');

  await expect(page.locator('property-filters')).toHaveAttribute('data-lithono-scope', '');
  await expect(page.locator('property-map')).toHaveAttribute('data-lithono-scope', '');

  await page.getByRole('link', { name: 'Map view' }).click();
  const mapHeight = await page
    .locator('property-map [data-map-container]')
    .evaluate((el) => getComputedStyle(el).height);
  expect(mapHeight).toBe('380px');

  const cardImgRadius = await page
    .locator('.card img')
    .first()
    .evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  expect(cardImgRadius).toBe('8px');
});

test('task-card host carries data-lithono-scope without inner attribute clutter', async ({ page }) => {
  await page.goto('/lists');
  await expect(page.locator('[defer-hydration]')).toHaveCount(0);
  await page.getByLabel('New list').fill('Scoping check');
  await page.getByRole('button', { name: 'Add list', exact: true }).click();
  await expect(page).toHaveURL(/\/lists\/[^/]+$/);
  await page.getByLabel('New task').fill('Verify scoped card');
  await page.getByRole('button', { name: 'Add task', exact: true }).click();

  const card = page.locator('task-card').first();
  await expect(card).toHaveAttribute('data-lithono-scope', '');
  await expect(card.locator('[data-lithono-scope]')).toHaveCount(0);
  expect(await card.evaluate((el) => getComputedStyle(el).display)).toBe('flex');

  // Clean up test list
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete list', exact: true }).click();
  await expect(page).toHaveURL(/\/lists$/);
});
