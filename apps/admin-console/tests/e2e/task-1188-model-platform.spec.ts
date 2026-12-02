/**
 * TASK-1188 Phase 2–3 — the screens this ticket added or changed, loaded against a live gateway and
 * scanned with the rule 11 §11 axe gate in BOTH themes:
 *   - /inference-engines (C-1 registry, F3 register/edit/retire)
 *   - /ai-operations/consumption (G3 latency/errors, H6 BYO activity)
 *   - /billing (H5 OVERHEAD line)
 *   - /tenants/:id → Usage tab (C-4 spend caps, G3 panels)
 * Skips when the stack is not running.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { loginAsAdmin } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const GLOBAL_TENANT_ID = '50000000-0000-0000-0000-000000000000';

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await loginAsAdmin(page);
});

interface Screen {
  name: string;
  open: (page: Page) => Promise<void>;
}

const SCREENS: Screen[] = [
  {
    name: 'inference engines',
    open: async (page) => {
      await page.goto('/inference-engines');
      await expect(page.getByRole('heading', { level: 1, name: 'Inference engines' }).first()).toBeVisible();
      // A seeded engine row, not just the shell.
      await expect(page.getByText('lm-studio').first()).toBeVisible();
    },
  },
  {
    name: 'consumption & cost',
    open: async (page) => {
      await page.goto('/ai-operations/consumption');
      await expect(page.getByRole('heading', { level: 1, name: 'Consumption & Cost' }).first()).toBeVisible();
    },
  },
  {
    name: 'billing',
    open: async (page) => {
      await page.goto('/billing');
      await expect(page.getByRole('heading', { level: 1, name: 'Billing & invoices' }).first()).toBeVisible();
    },
  },
  {
    name: 'tenant detail usage tab (spend caps)',
    open: async (page) => {
      await page.goto(`/tenants/${GLOBAL_TENANT_ID}`);
      await page.getByRole('tab', { name: 'Usage', exact: true }).click();
      await expect(page.getByText('Spend caps').first()).toBeVisible();
    },
  },
];

for (const screen of SCREENS) {
  test.describe(`TASK-1188 — ${screen.name}`, () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`loads with no WCAG 2.2 AA violations (${colorScheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme });
        await screen.open(page);
        await page.waitForLoadState('networkidle');
        await expectNoA11yViolations(page);
      });
    }
  });
}
