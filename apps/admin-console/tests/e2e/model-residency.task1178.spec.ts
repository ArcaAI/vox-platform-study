/**
 * TASK-1178 — the Model residency workspace (`/model-residency`), as a platform admin, READ-ONLY.
 *
 * Proves what a unit test cannot (AC-1/3/4/10/11/13): the five tabs exist and switch through the URL, each tab renders
 * its content or its "unavailable" notice, the service sheet opens with its four tabs, the Workload group-by switches,
 * the "New vLLM instance" wizard opens and is CANCELLED, axe is clean on every tab in both themes, and no tab scrolls
 * the page sideways at 390 / 820 / 1440. NOTHING is created, placed or loaded: the spec asserts that no write leaves the
 * page (PUT/POST/PATCH/DELETE to admin/model-residency) and never loads a model.
 *
 * Accessible names this spec relies on (the console lanes must expose exactly these):
 *   - h1 "Model residency"
 *   - tablist with tabs "Overview", "Services", "Models", "Workload", "Operations"; the active tab is mirrored in the URL
 *     as `?tab=<overview|services|models|workload|operations>` (the spec only checks the URL matches /tab=<key>/)
 *   - Overview: the unavailable notice is any element with role status/alert/region containing the text "unavailable",
 *     OR KPI tiles in a list/group named /capacity/i; the spec accepts either branch
 *   - Services: a table (role "table" or "grid") whose rows carry the service name as a button or link; the row
 *     for "text" or the first row opens a dialog (the service sheet) with tabs "Resources", "Models", "Scaling", "Activity"
 *   - Workload: a group-by control exposing options "Service", "Model", "Task", "Tenant" as radios or tabs
 *     (accessible group name /group by/i)
 *   - Operations: a region/heading "In-flight" or "History" (accepts either text)
 *   - button "New vLLM instance" (Services tab or page header) opening a dialog named /new vLLM instance/i with a
 *     button "Cancel"
 *
 * Runs against an already-running stack (api:dev + admin:dev); skips when absent, like every console spec.
 */

import { expect, test, type Page, type Request } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { loginAsAdmin } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const TABS = ['Overview', 'Services', 'Models', 'Workload', 'Operations'] as const;
type Tab = (typeof TABS)[number];
/** Accessible tab names: counts follow Services/Models once known; Overview is named "Residency overview" so it stays
 *  distinct from the AI Platform nav's "Overview" link (label-in-name, WCAG 2.5.3). */
const TAB_NAME: Record<Tab, RegExp> = {
  Overview: /^Residency overview$/,
  Services: /^Services( \d+)?$/,
  Models: /^Models( \d+)?$/,
  Workload: /^Workload$/,
  Operations: /^Operations( \d+)?$/,
};
const WIDTHS = [390, 820, 1440] as const;

async function asPlatformAdmin(page: Page): Promise<void> {
  await loginAsAdmin(page);
  await page.evaluate(async () => {
    await fetch('/api/auth/working-tenant', { method: 'DELETE' });
  });
}

function recordResidencyWrites(page: Page): Request[] {
  const writes: Request[] = [];
  page.on('request', (request) => {
    if (['PUT', 'POST', 'PATCH', 'DELETE'].includes(request.method()) && /\/admin\/(model-residency|ai-models)\//.test(request.url())) {
      writes.push(request);
    }
  });
  return writes;
}

async function openTab(page: Page, tab: Tab): Promise<void> {
  await page.getByRole('tab', { name: TAB_NAME[tab] }).click();
  // Overview is the default tab: its URL may carry no `tab` at all.
  await expect(page).toHaveURL(tab === 'Overview' ? /\/model-residency(?![^#]*tab=(?!overview))/ : new RegExp(`tab=${tab.toLowerCase()}`));
  await expect(page.getByRole('tab', { name: TAB_NAME[tab] })).toHaveAttribute('aria-selected', 'true');
}

async function settle(page: Page): Promise<void> {
  // Skeletons gone: no busy region remains.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
}

async function noPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await asPlatformAdmin(page);
});

test.describe('Model residency workspace (platform admin)', () => {
  test('the five tabs exist and switch through the URL', async ({ page }) => {
    await page.goto('/model-residency');
    await expect(page.getByRole('heading', { level: 1, name: 'Model residency' })).toBeVisible();
    for (const tab of TABS) await expect(page.getByRole('tab', { name: TAB_NAME[tab] })).toBeVisible();
    for (const tab of TABS) await openTab(page, tab);

    // A deep link lands on its tab.
    await page.goto('/model-residency?tab=workload');
    await expect(page.getByRole('tab', { name: TAB_NAME.Workload })).toHaveAttribute('aria-selected', 'true');
  });

  test('Overview shows KPI tiles or the unavailable notice, never an error page', async ({ page }) => {
    await page.goto('/model-residency?tab=overview');
    await settle(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Model residency' })).toBeVisible();
    const unavailable = page.getByText(/unavailable/i).first();
    const tiles = page.getByRole('group', { name: /capacity|kpi/i }).or(page.getByRole('list', { name: /capacity|kpi/i }));
    await expect(unavailable.or(tiles).first()).toBeVisible();
    await expect(page.getByText(/something went wrong|unexpected error/i)).toHaveCount(0);
  });

  test('Services lists services and opens the service sheet with its four tabs', async ({ page }) => {
    const writes = recordResidencyWrites(page);
    await page.goto('/model-residency?tab=services');
    await settle(page);
    const table = page.getByRole('table').or(page.getByRole('grid'));
    await expect(table.first()).toBeVisible();
    const opener = table.first().getByRole('button').or(table.first().getByRole('link')).first();
    await opener.click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    // The Models tab carries its count ("Models 1").
    for (const name of [/^Resources$/, /^Models( \d+)?$/, /^Scaling$/, /^Activity$/]) {
      await expect(sheet.getByRole('tab', { name })).toBeVisible();
    }
    await sheet.getByRole('tab', { name: 'Scaling', exact: true }).click();
    await expect(sheet.getByRole('tab', { name: 'Scaling', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    expect(writes, 'browsing must not write').toHaveLength(0);
  });

  test('Models tab renders the existing models view', async ({ page }) => {
    await page.goto('/model-residency?tab=models');
    await settle(page);
    await expect(page.getByRole('tab', { name: TAB_NAME.Models })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toBeVisible();
  });

  test('Workload switches its group-by', async ({ page }) => {
    await page.goto('/model-residency?tab=workload');
    await settle(page);
    const panel = page.getByRole('tabpanel');
    for (const label of ['Model', 'Task', 'Tenant', 'Service']) {
      const option = panel.getByRole('radio', { name: label, exact: true }).or(panel.getByRole('tab', { name: label, exact: true }));
      await option.first().click();
      await settle(page);
      await expect(option.first()).toBeChecked().catch(async () => {
        await expect(option.first()).toHaveAttribute('aria-selected', 'true');
      });
    }
  });

  test('Operations renders its in-flight requests and history', async ({ page }) => {
    await page.goto('/model-residency?tab=operations');
    await settle(page);
    await expect(page.getByText(/in-flight|history/i).first()).toBeVisible();
  });

  test('"New vLLM instance" opens the wizard and Cancel closes it without submitting', async ({ page }) => {
    const writes = recordResidencyWrites(page);
    await page.goto('/model-residency?tab=services');
    await settle(page);
    await page.getByRole('button', { name: 'New vLLM instance' }).click();
    const wizard = page.getByRole('dialog', { name: /new vLLM instance/i });
    await expect(wizard).toBeVisible();
    await wizard.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(wizard).toBeHidden();
    expect(writes, 'cancelling the wizard must save nothing').toHaveLength(0);
  });
});

test.describe('quality gates (AC-13)', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const tab of TABS) {
      test(`${tab} has no axe violations (${scheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(`/model-residency?tab=${tab.toLowerCase()}`);
        await expect(page.getByRole('heading', { level: 1, name: 'Model residency' })).toBeVisible();
        await settle(page);
        await expectNoA11yViolations(page);
      });
    }
  }

  for (const width of WIDTHS) {
    test(`no horizontal page scroll at ${width}px on every tab`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const tab of TABS) {
        await page.goto(`/model-residency?tab=${tab.toLowerCase()}`);
        await expect(page.getByRole('heading', { level: 1, name: 'Model residency' })).toBeVisible();
        await settle(page);
        await noPageScroll(page);
      }
    });
  }
});
