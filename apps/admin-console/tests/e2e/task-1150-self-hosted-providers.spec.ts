/**
 * TASK-1150 AC-34 to AC-36 — `/ai-providers` for a tenant admin, on the TASK-1166 redesign
 * (Built-in · Your endpoints, and the Add endpoint page).
 *
 * What a unit test cannot prove: that a real tenant admin's session gets the platform built-ins
 * from the gateway as name-and-status rows (no address anywhere on the page), that the Add endpoint
 * page warns that a self-hosted server receives raw patient data, and that both pass axe in both
 * themes.
 *
 * READ-ONLY. Nothing is saved: the Add endpoint page is opened and cancelled, so no endpoint is
 * created and no inference server is contacted. The tenant tier is reached by impersonating
 * `arcaai_admin`, a real tenant admin.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { impersonateUser, loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

async function openAsTenantAdmin(page: Page, route = '/ai-providers'): Promise<void> {
  await selectWorkingTenant(page);
  await impersonateUser(page, 'arcaai_admin');
  await page.goto(route);
}

async function expectProvidersList(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Providers' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Built-in providers' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await loginAsAdmin(page);
});

test.describe('Providers — Built-in and Your endpoints (tenant admin)', () => {
  test('opens on Built-in, with Your endpoints one click away and Add endpoint in the header', async ({ page }) => {
    await openAsTenantAdmin(page);
    await expectProvidersList(page);

    await expect(page.getByRole('tab', { name: /^Built-in/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('link', { name: 'Add endpoint' }).first()).toHaveAttribute('href', '/ai-providers/new');

    await page.getByRole('tab', { name: /^Your endpoints/ }).click();
    await expect(page.getByRole('tab', { name: /^Your endpoints/ })).toHaveAttribute('aria-selected', 'true');
    // Only the chosen tab is mounted.
    await expect(page.getByRole('table', { name: 'Built-in providers' })).toHaveCount(0);
  });

  test('the built-in providers are read-only: a name and a status, no address, no form', async ({ page }) => {
    await openAsTenantAdmin(page);
    await expectProvidersList(page);

    const table = page.getByRole('table', { name: 'Built-in providers' });
    await expect(table.getByRole('textbox')).toHaveCount(0);
    await expect(table).not.toContainText(/https?:\/\//);
    await expect(table).not.toContainText(/hope-[a-z-]+:\d+/);
  });

  test('the Add endpoint page carries the raw patient data notice, and can be cancelled without saving', async ({ page }) => {
    await openAsTenantAdmin(page, '/ai-providers/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Add endpoint' })).toBeVisible();

    // A self-hosted server is the default choice, and it is the one that receives raw data.
    await expect(page.getByRole('radio', { name: /Your own model server/ })).toBeChecked();
    const notice = page.getByRole('note').filter({ hasText: 'This endpoint will receive raw patient data' });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Nothing is pseudonymized');
    await expect(page.getByRole('group', { name: 'Authentication' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'What will your team use it for?' })).toBeVisible();

    // A cloud account receives pseudonymized text, so the raw-data notice goes away.
    await page.getByRole('radio', { name: /Your own cloud account/ }).click();
    await expect(notice).toHaveCount(0);

    await page.getByRole('link', { name: 'Cancel' }).first().click();
    await expect(page).toHaveURL(/\/ai-providers$/);
    await expectProvidersList(page);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`passes axe on the Providers list and the Add endpoint page (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await openAsTenantAdmin(page);
      await expectProvidersList(page);
      await expectNoA11yViolations(page);

      await page.goto('/ai-providers/new');
      await expect(page.getByRole('heading', { level: 1, name: 'Add endpoint' })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }
});
