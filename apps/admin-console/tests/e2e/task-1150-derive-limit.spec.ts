/**
 * TASK-1150 — a provider that lists more models than a connection may declare. The OpenAI wire
 * through OpenRouter listed 418 against a limit of 100, and only Save said no.
 *
 * On the TASK-1166 redesign the editor lives on the endpoint's own page (`/ai-providers/<id>`,
 * Models tab), and "Derive from provider" fills from the ids the header's Test connection listed.
 *
 * The connection row is real, so the page and its editor render as they do in production. The probe
 * listing and the save are stubbed: this spec declares nothing and contacts no vendor.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { impersonateUser, loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const LISTED = Array.from({ length: 150 }, (_, i) => `vendor/model-${i}`);
const PROVIDER = 'openai';
/** The editor is labelled by capability on the endpoint page. */
const LABEL = 'LLM';

async function tenantOf(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const session = (await (await fetch('/api/auth/session')).json()) as { effectiveTenantId: string };
    return session.effectiveTenantId;
  });
}

/**
 * Creates the keyless, disabled row this spec renders. An account the tenant already holds is a real
 * one, so the spec skips rather than draw over it; a refused create fails loudly with its status.
 */
async function createConnection(page: Page, tenantId: string): Promise<'created' | 'exists'> {
  const result = await page.evaluate(
    async ({ tenant, provider }) => {
      const list = (await (await fetch(`/api/hope/admin/providers/llm?tenantId=${tenant}`)).json()) as { slug?: string; provider: string }[];
      if (list.some((row) => (row.slug ?? row.provider) === provider)) return 'exists';
      const response = await fetch(`/api/hope/admin/providers/llm/${provider}?tenantId=${tenant}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': '"0"' },
        body: JSON.stringify({ provider, enabled: false, expectedVersion: 0, name: 'E2E derive limit' }),
      });
      return response.ok ? 'created' : `PUT ${response.status}: ${await response.text()}`;
    },
    { tenant: tenantId, provider: PROVIDER },
  );
  if (result !== 'created' && result !== 'exists') throw new Error(`could not create the ${PROVIDER} test account — ${result}`);
  return result;
}

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  test.slow();
  await loginAsAdmin(page);
  // A real tenant admin, in a tenant whose plan lets it hold its own cloud accounts.
  await selectWorkingTenant(page);
  await impersonateUser(page, 'arcaai_admin');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Derive asks which models to add when the listing exceeds the limit (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const tenantId = await tenantOf(page);
    test.skip(
      (await createConnection(page, tenantId)) === 'exists',
      `the tenant already holds a real ${PROVIDER} account; this spec does not draw over it`,
    );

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
      await page.goto(`/ai-providers/${PROVIDER}`);
      await expect(page.getByText(/^Your provider · /)).toBeVisible();
      // The probe is stubbed, so it goes nowhere; a keyless row needs no typed key on this page.
      await page.getByRole('button', { name: 'Test connection' }).click();
      await expect(page.getByText('Connected').first()).toBeVisible();

      await page.getByRole('tab', { name: 'Models' }).click();
      await expect(page.getByText('150 listed by provider')).toBeVisible();

      await page.getByRole('button', { name: `Derive from provider for ${LABEL}` }).click();
      const dialog = page.getByRole('dialog', { name: `Choose models from ${LABEL}` });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/150 models listed/)).toBeVisible();
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `test-results/task-1150-derive-${colorScheme}.png` });

      await dialog.getByRole('textbox', { name: 'Search models' }).fill('model-149');
      await dialog.getByRole('checkbox', { name: 'vendor/model-149' }).click();
      await dialog.getByRole('button', { name: 'Add 1 model' }).click();
      await expect(dialog).toHaveCount(0);

      await expect(page.getByRole('textbox', { name: 'Model / deployment id' }).last()).toHaveValue('vendor/model-149');
      await page.getByRole('button', { name: `Save model list for ${LABEL}` }).click();
      await expect.poll(() => saved.length).toBe(1);
      expect(saved[0]!.at(-1)!.wireModelId).toBe('vendor/model-149');
      expect(saved[0]!.length).toBeLessThanOrEqual(100);
    } finally {
      // Only reached once this run created the account (an existing one skipped above).
      await page.evaluate(
        async ({ tenant, provider }) => {
          await fetch(`/api/hope/admin/providers/llm/${provider}?tenantId=${tenant}`, { method: 'DELETE' });
        },
        { tenant: tenantId, provider: PROVIDER },
      );
    }
  });
}
