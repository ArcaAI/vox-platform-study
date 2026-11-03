/**
 * TASK-1141 AC-3 / AC-10 — responsive gaps. Runs ONLY in the `responsive-*`
 * Playwright projects (320/390 touch, 820, 1440); the default projects ignore it.
 */

import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const CORE_SCREENS = ['/dashboard', '/users', '/agents', '/consultations', '/account'];

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await loginAsAdmin(page);
});

test.describe('no page-level horizontal scroll (AC-10)', () => {
  for (const route of CORE_SCREENS) {
    test(`${route} fits the viewport width`, async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe('top bar controls stay reachable (AC-3)', () => {
  test('trigger, breadcrumb and account menu are inside the viewport without overflow', async ({ page }) => {
    await page.goto('/dashboard');
    const width = page.viewportSize()!.width;
    for (const locator of [
      page.getByRole('button', { name: 'Toggle navigation' }),
      page.getByRole('navigation', { name: 'breadcrumb' }),
      page.getByRole('button', { name: 'Account menu' }),
    ]) {
      await expect(locator).toBeVisible();
      const box = await locator.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    const header = page.locator('header').first();
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('below sm, theme toggle and working tenant move into the account menu', async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) >= 640, 'desktop keeps them in the bar');
    await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: 'Toggle theme' })).toBeHidden();
    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.getByRole('menuitem', { name: 'Toggle theme' })).toBeVisible();
    // The seeded admin is elevated, so the tenant control is offered too.
    await expect(page.getByRole('menuitem', { name: /Working tenant/ })).toBeVisible();
  });

  test('at sm and above, theme toggle stays in the bar', async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) < 640, 'covered by the below-sm case');
    await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: 'Toggle theme' })).toBeVisible();
  });
});
