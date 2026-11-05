/**
 * TASK-1150 — a provider that lists more models than a connection may declare. The OpenAI wire
 * through OpenRouter listed 418 against a limit of 100, and only Save said no.
 *
 * The connection row is real, so the card and its editor render as they do in production. The probe
 * listing and the save are stubbed: this spec declares nothing and contacts no vendor.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const LISTED = Array.from({ length: 150 }, (_, i) => `vendor/model-${i}`);
const PROVIDER = 'anthropic';
const TITLE = 'Anthropic';

async function tenantOf(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const session = (await (await fetch('/api/auth/session')).json()) as { effectiveTenantId: string };
    return session.effectiveTenantId;
  });
}

/** Creates the keyless row when this run needs it; answers whether it did, so cleanup leaves an existing one alone. */
async function ensureConnection(page: Page, tenantId: string): Promise<boolean> {
  return page.evaluate(
    async ({ tenant, provider }) => {
      const list = (await (await fetch(`/api/hope/admin/providers/llm?tenantId=${tenant}`)).json()) as { slug?: string; provider: string }[];
      if (list.some((row) => row.provider === provider)) return false;
      const response = await fetch(`/api/hope/admin/providers/llm/${provider}?tenantId=${tenant}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': '"0"' },
        body: JSON.stringify({ provider, enabled: false, expectedVersion: 0 }),
      });
      return response.ok;
    },
    { tenant: tenantId, provider: PROVIDER },
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  test.slow();
  await loginAsAdmin(page);
  await selectWorkingTenant(page);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Derive asks which models to add when the listing exceeds the limit (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const tenantId = await tenantOf(page);
    const created = await ensureConnection(page, tenantId);

    const saved: { wireModelId: string }[][] = [];
    await page.route(`**/api/hope/admin/providers/llm/${PROVIDER}/test**`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'Connected', discoveredModels: LISTED }),
      }),
    );
    await page.route(`**/api/hope/admin/providers/llm/${PROVIDER}/models**`, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      saved.push((route.request().postDataJSON() as { models: { wireModelId: string }[] }).models);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ provider: PROVIDER, models: [] }) });
    });

    try {
      await page.goto('/ai-providers?ptype=cloud');
      await expect(page.getByRole('heading', { level: 1, name: 'AI providers' })).toBeVisible();
      await page.getByRole('tab', { name: 'Text generation' }).click();

      const card = page
        .locator('[aria-labelledby]')
        .filter({ has: page.getByRole('heading', { level: 3, name: TITLE, exact: true }) })
        .last();
      // Test connection needs a typed key on a keyless row. The probe is stubbed, so it goes nowhere.
      await card.getByLabel(/^API key/).fill('e2e-probe-only');
      await card.getByRole('button', { name: `Test connection for ${TITLE}` }).click();
      await expect(card.getByText('150 listed by provider')).toBeVisible();

      await card.getByRole('button', { name: `Derive from provider for ${TITLE}` }).click();
      const dialog = page.getByRole('dialog', { name: `Choose models from ${TITLE}` });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/150 models listed/)).toBeVisible();
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `test-results/task-1150-derive-${colorScheme}.png` });

      await dialog.getByRole('textbox', { name: 'Search models' }).fill('model-149');
      await dialog.getByRole('checkbox', { name: 'vendor/model-149' }).click();
      await dialog.getByRole('button', { name: 'Add 1 model' }).click();
      await expect(dialog).toHaveCount(0);

      await expect(card.getByRole('textbox', { name: 'Model / deployment id' }).last()).toHaveValue('vendor/model-149');
      await card.getByRole('button', { name: `Save model list for ${TITLE}` }).click();
      await expect.poll(() => saved.length).toBe(1);
      expect(saved[0]!.at(-1)!.wireModelId).toBe('vendor/model-149');
      expect(saved[0]!.length).toBeLessThanOrEqual(100);
    } finally {
      if (created) {
        await page.evaluate(
          async ({ tenant, provider }) => {
            await fetch(`/api/hope/admin/providers/llm/${provider}?tenantId=${tenant}`, { method: 'DELETE' });
          },
          { tenant: tenantId, provider: PROVIDER },
        );
      }
    }
  });
}
