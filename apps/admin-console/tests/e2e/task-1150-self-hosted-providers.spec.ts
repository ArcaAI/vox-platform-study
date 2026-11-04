/**
 * TASK-1150 AC-34 to AC-36 — `/ai-providers` for a tenant admin: Self-hosted or Cloud first.
 *
 * What a unit test cannot prove: that a real tenant admin's session gets the platform built-ins
 * from the gateway as name-and-status rows (no address anywhere on the page), that the Self-hosted
 * half is wired to the Cloud half through the `ptype` query, and that the screen passes axe in
 * both themes with the endpoint form open.
 *
 * READ-ONLY. Nothing is saved: the add-endpoint form is opened and cancelled, so no endpoint is
 * created and no inference server is contacted. The tenant tier is reached the way
 * task-932-ai-providers.spec.ts reaches it: a working tenant plus impersonating `arcaai_admin`.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { impersonateUser, loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

async function openAsTenantAdmin(page: Page): Promise<void> {
  await selectWorkingTenant(page);
  await impersonateUser(page, 'arcaai_admin');
  await page.goto('/ai-providers');
  await expect(page.getByRole('heading', { level: 1, name: 'AI providers' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await loginAsAdmin(page);
});

test.describe('AI providers — Self-hosted and Cloud (tenant admin)', () => {
  test('opens on Cloud, with Self-hosted one click away', async ({ page }) => {
    await openAsTenantAdmin(page);

    const kinds = page.getByRole('tablist', { name: 'Provider type' });
    await expect(kinds.getByRole('tab', { name: 'Self-hosted', exact: true })).toBeVisible();
    await expect(kinds.getByRole('tab', { name: 'Cloud', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { level: 3, name: 'Azure OpenAI' })).toBeVisible();

    await kinds.getByRole('tab', { name: 'Self-hosted', exact: true }).click();
    await expect(kinds.getByRole('tab', { name: 'Self-hosted', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { level: 3, name: 'Managed by platform' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Custom endpoints' })).toBeVisible();
    // Only the chosen half is mounted.
    await expect(page.getByRole('heading', { level: 3, name: 'Azure OpenAI' })).toHaveCount(0);
  });

  test('the built-in services are read-only: a name and a status, no address, no form', async ({ page }) => {
    await openAsTenantAdmin(page);
    await page.getByRole('tab', { name: 'Self-hosted', exact: true }).click();

    const section = page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: 'Managed by platform' }) }).last();
    await expect(section).toBeVisible();
    const items = section.getByRole('listitem');
    // Some environments seed no engine for the chosen service; the contract below holds for whatever is listed.
    for (const item of await items.all()) {
      await expect(item.getByText(/^(Available|Turned off)$/)).toBeVisible();
      await expect(item.getByRole('textbox')).toHaveCount(0);
      await expect(item.getByRole('button')).toHaveCount(0);
    }
    await expect(section).not.toContainText(/https?:\/\//);
    await expect(section).not.toContainText(/hope-[a-z-]+:\d+/);
  });

  test('the add-endpoint form carries the patient-data notice, and can be cancelled without saving', async ({ page }) => {
    await openAsTenantAdmin(page);
    await page.getByRole('tab', { name: 'Self-hosted', exact: true }).click();

    await page.getByRole('button', { name: 'Add custom endpoint' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add custom endpoint' });
    await expect(dialog).toBeVisible();

    const notice = dialog.getByRole('note');
    await expect(notice).toContainText('Patient data goes to this server');
    await expect(notice).toContainText('no redaction');
    await expect(dialog.getByRole('group', { name: 'Services this endpoint serves' })).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Authentication' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`passes axe on Self-hosted, and with the endpoint form open (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await openAsTenantAdmin(page);
      await page.getByRole('tab', { name: 'Self-hosted', exact: true }).click();
      await expect(page.getByRole('heading', { level: 3, name: 'Custom endpoints' })).toBeVisible();
      await expectNoA11yViolations(page);

      await page.getByRole('button', { name: 'Add custom endpoint' }).click();
      await expect(page.getByRole('dialog', { name: 'Add custom endpoint' })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }
});
