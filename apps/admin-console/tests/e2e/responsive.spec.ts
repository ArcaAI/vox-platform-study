/**
 * TASK-1141 AC-3 / AC-10 — responsive gaps. Runs ONLY in the `responsive-*`
 * Playwright projects (320/390 touch, 820, 1440); the default projects ignore it.
 */

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { loginAsAdmin, selectWorkingTenant } from './helpers/auth';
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

test.describe('inner regions and touch (AC-1, AC-2, AC-10)', () => {
  for (const route of CORE_SCREENS) {
    test(`${route} has no clipped overflow inside the shell`, async ({ page }) => {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      // The shell inset is overflow-hidden, so the document width cannot see this.
      const clipped = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        return [...document.querySelectorAll('[data-slot="sidebar-inset"], [data-slot="sidebar-inset"] > *, header, footer')]
          .filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > width + 1)
          .map((el) => `${el.tagName}.${el.className}`.slice(0, 80));
      });
      expect(clipped).toEqual([]);
    });
  }

  test('top bar targets are 44px on touch', async ({ page, hasTouch }) => {
    test.skip(!hasTouch, 'touch projects only');
    await page.goto('/dashboard');
    for (const name of ['Toggle navigation', 'Account menu']) {
      const box = await page.getByRole('button', { name }).boundingBox();
      expect(box!.height, name).toBeGreaterThanOrEqual(44);
      expect(box!.width, name).toBeGreaterThanOrEqual(44);
    }
  });

  test('long tab lists scroll inside themselves', async ({ page }) => {
    await page.goto('/ai-providers/vllm');
    const list = page.getByRole('tablist').first();
    await expect(list).toBeVisible();
    const state = await list.evaluate((el) => ({ overflowX: getComputedStyle(el).overflowX }));
    expect(state.overflowX).toBe('auto');
    const last = page.getByRole('tab').last();
    await last.click();
    await expect(last).toBeInViewport();
  });

  test('form inputs are 44px on touch (TASK-1142 AC-2)', async ({ page, hasTouch }) => {
    test.skip(!hasTouch, 'touch projects only');
    await page.goto('/users');
    const search = page.getByRole('searchbox').or(page.getByPlaceholder(/search/i)).first();
    await expect(search).toBeVisible();
    const box = await search.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  });

  test('grid without filters keeps density and columns reachable (TASK-1142 AC-1)', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) >= 1024, 'sheet only applies to narrow containers');
    await page.goto('/entitlements');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Filters & view' }).getByText('Density')).toBeVisible();
  });

  test('/workflow-runs keeps filters, View and the grid reachable (TASK-1144 AC-1, AC-2)', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) >= 768, 'the bar stays inline from 768, covered by the next case');
    await selectWorkingTenant(page);
    await page.goto('/workflow-runs');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const grid = page.getByRole('grid', { name: 'Workflow runs' });
    await expect(grid).toBeInViewport();
    const view = page.getByRole('button', { name: 'View', exact: true });
    await expect(view).toBeInViewport({ ratio: 1 });
    const viewBox = (await view.boundingBox())!;
    const footerBox = (await page.locator('footer').last().boundingBox())!;
    expect(viewBox.y + viewBox.height).toBeLessThanOrEqual(footerBox.y);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Filters', exact: true });
    await expect(sheet.getByRole('combobox', { name: /Status/ })).toBeInViewport();
    await expect(sheet.getByLabel('Include sandbox runs')).toBeInViewport();
    const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    await view.click();
    await expect(page.getByRole('dialog', { name: 'Filters & view' }).getByText('Density')).toBeVisible();
  });

  test('/workflow-runs keeps its filters inline from 768 (TASK-1144 AC-4)', async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 768, 'the bar collapses below 768, covered by the previous case');
    await selectWorkingTenant(page);
    await page.goto('/workflow-runs');
    await expect(page.getByRole('combobox', { name: /Status/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Filters', exact: true })).toHaveCount(0);
  });

  test('tenant detail header stays inside the viewport (TASK-1142 AC-3)', async ({ page }) => {
    await page.goto('/tenants/50000000-0000-0000-0000-000000000000');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('main');
      return [...(main?.querySelectorAll('button') ?? [])].filter((b) => b.getBoundingClientRect().right > window.innerWidth + 1 && !b.closest('[role=grid],[role=tablist]')).length;
    });
    expect(overflow).toBe(0);
  });

  test('Scribe uses tabs only below md (TASK-1142 AC-7)', async ({ page, viewport }) => {
    await selectWorkingTenant(page);
    await page.goto('/playground/consultation');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const tabs = page.getByRole('tab', { name: 'Consultations' });
    if ((viewport?.width ?? 0) < 768) {
      await expect(tabs).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    } else {
      await expect(tabs).toHaveCount(0);
    }
  });

  for (const theme of ['light', 'dark']) {
    test(`/users has no axe violations in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
      await page.goto('/users');
      await page.evaluate((t) => {
        localStorage.setItem('theme', t);
        document.documentElement.classList.toggle('dark', t === 'dark');
      }, theme);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`)).toEqual([]);
    });
  }
});
