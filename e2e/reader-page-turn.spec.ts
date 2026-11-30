import { expect, test, type Page } from '@playwright/test';

import { openReader, probe } from './reader-probe';

/**
 * Mobile Kindle-style page-turn animation & Print tactile paper theme checks.
 */

const isTouch = (page: Page): boolean => page.viewportSize() !== null && (page.viewportSize()?.width ?? 0) < 1000;

test.beforeEach(async ({ page }) => {
  await openReader(page);
});

test('interactive drag moves the page 1:1 with edge shadow and snaps back on short release', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !isTouch(page), 'interactive touch drag verified via Chromium CDP');
  const cdp = await page.context().newCDPSession(page);
  const box = (await page.locator('.epub-container').boundingBox())!;
  const startX = box.x + box.width * 0.72;
  const cy = box.y + box.height / 2;
  const before = await probe.scrollLeft(page);

  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: startX, y: cy }] });
  // Drag 32px left (past slop, below turn threshold) and verify live transform + shadow overlay.
  for (const delta of [12, 22, 32]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: startX - delta, y: cy }] });
    await page.waitForTimeout(20);
  }
  const midState = await page.evaluate(() => {
    const view = document.querySelector<HTMLElement>('.epub-view');
    const overlay = document.querySelector<HTMLElement>('[data-testid="page-turn-overlay"]');
    return {
      transform: view?.style.transform ?? '',
      active: overlay?.getAttribute('data-active') ?? null,
    };
  });
  expect(midState.transform).toContain('translate3d(-');
  expect(midState.active).toBe('true');

  // Release after a brief pause without crossing threshold: snaps back cleanly without changing page.
  await page.waitForTimeout(120);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.epub-view')?.style.transform ?? '')).toBe('');
  expect(await probe.scrollLeft(page)).toBe(before);
});

test('full swipe and margin tap animate smoothly and settle cleanly on the new page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !isTouch(page), 'interactive touch swipe verified via Chromium CDP');
  const cdp = await page.context().newCDPSession(page);
  const box = (await page.locator('.epub-container').boundingBox())!;
  const cy = box.y + box.height / 2;
  const start = await probe.scrollLeft(page);

  // Full swipe forward.
  const fromX = box.x + box.width * 0.8;
  const toX = box.x + box.width * 0.25;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y: cy }] });
  for (let step = 1; step <= 6; step += 1) {
    const x = fromX + ((toX - fromX) * step) / 6;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: cy }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await expect.poll(() => probe.scrollLeft(page)).toBeGreaterThan(start);
  await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.epub-view')?.style.transform ?? '')).toBe('');
  await expect(page.getByTestId('page-turn-overlay')).not.toHaveAttribute('data-active');

  // Margin tap back to start.
  await page.getByTestId('page-prev').click();
  await expect.poll(() => probe.scrollLeft(page)).toBe(start);
  await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.epub-view')?.style.transform ?? '')).toBe('');
});

test('reduced motion skips page-turn animation on mobile', async ({ page }) => {
  test.skip(!isTouch(page), 'mobile reduced-motion check');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const start = await probe.scrollLeft(page);
  await page.getByTestId('page-next').click();
  await expect.poll(() => probe.scrollLeft(page)).toBeGreaterThan(start);
  await expect(page.getByTestId('page-turn-overlay')).not.toHaveAttribute('data-active');
});

test('Print and Vintage themes apply tactile paper grain and vignette without blurring book text', async ({ page }, testInfo) => {
  for (const theme of ['Print', 'Vintage']) {
    await page.getByRole('button', { name: 'Reading settings', exact: true }).click();
    await page.getByRole('button', { name: `${theme} theme`, exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Preferences synced across devices');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    await expect(page.getByTestId('paper-vignette')).toBeVisible();
    expect(await probe.blurred(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${theme.toLowerCase()}-${testInfo.project.name}.png`) });
  }

  // Restore default Sepia for shared E2E user.
  await page.getByRole('button', { name: 'Reading settings', exact: true }).click();
  await page.getByRole('button', { name: 'Reset settings', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Preferences synced across devices');
  await page.keyboard.press('Escape');
});
