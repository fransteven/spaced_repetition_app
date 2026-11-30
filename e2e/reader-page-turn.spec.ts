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

test('a margin tap never paints the page beyond the destination as the turn lands', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !isTouch(page), 'mobile page-turn animation');
  // Samples every frame right before paint (ResizeObserver runs after animation frames and layout):
  // a bad frame has the book already scrolled while the slide transform is still applied, which put
  // the page after the destination on screen for a moment.
  const turnFrames = async (testId: 'page-next' | 'page-prev'): Promise<{ moved: number; bad: number }> => {
    await page.evaluate(() => {
      document.querySelector('[data-testid="turn-frame-probe"]')?.remove();
      const element = document.querySelector<HTMLElement>('.epub-container');
      const start = element?.scrollLeft ?? 0;
      const probeEl = document.createElement('div');
      probeEl.dataset.testid = 'turn-frame-probe';
      probeEl.dataset.start = String(start);
      probeEl.dataset.bad = '0';
      probeEl.style.cssText = 'position:fixed;width:1px;height:1px;pointer-events:none;opacity:0';
      document.body.append(probeEl);
      new ResizeObserver(() => {
        const view = document.querySelector<HTMLElement>('.epub-view');
        const moved = Math.abs((element?.scrollLeft ?? start) - start) >= 1;
        if (moved && (view?.style.transform ?? '').includes('translate3d(')) {
          probeEl.dataset.bad = String(Number(probeEl.dataset.bad) + 1);
        }
      }).observe(probeEl);
      const poke = (): void => {
        if (!probeEl.isConnected) return;
        probeEl.style.width = probeEl.style.width === '1px' ? '2px' : '1px';
        requestAnimationFrame(poke);
      };
      requestAnimationFrame(poke);
    });
    await page.getByTestId(testId).click();
    await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.epub-view')?.style.transform ?? '')).toBe('');
    await page.waitForTimeout(300);
    return page.evaluate(() => {
      const probeEl = document.querySelector<HTMLElement>('[data-testid="turn-frame-probe"]');
      const start = Number(probeEl?.dataset.start ?? 0);
      const bad = Number(probeEl?.dataset.bad ?? 0);
      probeEl?.remove();
      const left = document.querySelector<HTMLElement>('.epub-container')?.scrollLeft ?? start;
      return { moved: left - start, bad };
    });
  };

  const forward = await turnFrames('page-next');
  expect(forward.moved).toBeGreaterThan(0);
  expect(forward.bad).toBe(0);
  const backward = await turnFrames('page-prev');
  expect(backward.moved).toBe(-forward.moved);
  expect(backward.bad).toBe(0);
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
