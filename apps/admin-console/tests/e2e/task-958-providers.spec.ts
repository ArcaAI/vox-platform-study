/**
 * TASK-958 D-10 — one vendor may hold SEVERAL accounts for a tenant, on the TASK-1166 redesign of
 * `/ai-providers` (Your providers · the endpoint's own page · Add endpoint).
 *
 * WHAT THIS PINS THAT A UNIT TEST CANNOT. The unit suite stubs `fetch`, so it proves the list
 * renders a payload. It cannot prove that two rows the gateway stores for one vendor come back as
 * two endpoints, each with its own page; that the Add provider page refuses a malformed id before
 * anything is written; or that deleting a default while a sibling lives is refused by the gateway
 * (409 `CONNECTION_IS_DEFAULT`, D-2/OQ-6) and said to the user rather than swallowed.
 *
 * SERIAL on purpose: later tests read state earlier tests created on the server, so cleanup lives
 * in `afterAll` (on its own context), not in a final test.
 *
 * NO REAL CREDENTIAL IS EVER TYPED. Both rows are created `enabled: false` and keyless through the
 * BFF, as a PRECONDITION. The tenant tier is reached by impersonating `arcaai_admin`, a real tenant
 * admin, so deletes need no platform reason and no "HOPE changed your endpoint" notification is sent.
 */

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { impersonateUser, loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const PROVIDER = 'openai';
const DEFAULT_NAME = 'E2E OpenAI main';
const SIBLING_SLUG = 'openai-research';
const SIBLING_NAME = 'E2E OpenAI research';

/**
 * The session saved by auth.setup.ts. Spelled out rather than imported: that module registers a
 * `setup()` test at import time, so importing it into a spec would graft that test onto this file.
 */
const ADMIN_STORAGE_STATE = 'test-results/.auth/admin.json';

/** Did THIS run create the default `openai` row? Only then may a test or cleanup delete it. */
let createdDefaultRow = false;
/** The default row's display name: ours when this run created it, the tenant's otherwise. */
let defaultName = DEFAULT_NAME;

// ── BFF helpers (inside the page: the session cookie is the BFF's) ────────────

async function actAsTenantAdmin(page: Page): Promise<string> {
  await loginAsAdmin(page);
  await selectWorkingTenant(page);
  await impersonateUser(page, 'arcaai_admin');
  const tenantId = await page.evaluate(async () => {
    const response = await fetch('/api/auth/session');
    if (!response.ok) return null;
    const session = (await response.json()) as { effectiveTenantId?: string; effectiveUser?: { tenantId?: string } };
    return session.effectiveTenantId ?? session.effectiveUser?.tenantId ?? null;
  });
  expect(tenantId, 'the impersonated session carries no tenant').toBeTruthy();
  return tenantId as string;
}

type Row = { slug?: string; provider: string; name?: string | null };

async function listConnections(page: Page, tenantId: string): Promise<Row[]> {
  return page.evaluate(async (tenant) => {
    const response = await fetch(`/api/hope/admin/providers/llm?tenantId=${encodeURIComponent(tenant)}`);
    if (!response.ok) return [];
    const body = (await response.json()) as Row[] | { data?: Row[] };
    return Array.isArray(body) ? body : (body.data ?? []);
  }, tenantId);
}

const slugOf = (row: Row) => row.slug ?? row.provider;

async function putKeylessConnection(page: Page, tenantId: string, slug: string, name: string): Promise<number> {
  return page.evaluate(
    async ({ tenant, connectionSlug, displayName, provider }) => {
      const response = await fetch(`/api/hope/admin/providers/llm/${connectionSlug}?tenantId=${encodeURIComponent(tenant)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': '"0"' },
        body: JSON.stringify({ provider, enabled: false, expectedVersion: 0, name: displayName }),
      });
      return response.status;
    },
    { tenant: tenantId, connectionSlug: slug, displayName: name, provider: PROVIDER },
  );
}

async function deleteConnection(page: Page, tenantId: string, slug: string): Promise<number> {
  return page.evaluate(
    async ({ tenant, connectionSlug }) =>
      (await fetch(`/api/hope/admin/providers/llm/${connectionSlug}?tenantId=${encodeURIComponent(tenant)}`, { method: 'DELETE' })).status,
    { tenant: tenantId, connectionSlug: slug },
  );
}

// ── Page helpers ──────────────────────────────────────────────────────────────

async function openYourEndpoints(page: Page): Promise<void> {
  await page.goto('/ai-providers');
  await expect(page.getByRole('heading', { level: 1, name: 'Providers' })).toBeVisible();
  await page.getByRole('tab', { name: /^Your providers/ }).click();
}

/** Settings → Delete endpoint → type the name → Delete. */
async function deleteThroughUi(page: Page, slug: string, name: string): Promise<void> {
  await page.goto(`/ai-providers/${slug}?tab=settings`);
  await page.getByRole('button', { name: 'Delete endpoint' }).click();
  const dialog = page.getByRole('alertdialog', { name: `Delete ${name}?` });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/to confirm$/).fill(name);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
}

// ─────────────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

let tenantId = '';

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  // A session bootstrap, an impersonation and a read-heavy screen per test; the gateway's tiered
  // rate limiter may stall a call under a dense serial run.
  test.slow();
  tenantId = await actAsTenantAdmin(page);
});

test.afterAll(async ({ browser }) => {
  if (!(await appAvailable()) || !(await apiAvailable())) return;
  const context = await browser.newContext({ storageState: ADMIN_STORAGE_STATE });
  const page = await context.newPage();
  try {
    const tenant = await actAsTenantAdmin(page);
    // Sibling first: the default cannot be removed while it has one (D-2/OQ-6).
    await deleteConnection(page, tenant, SIBLING_SLUG);
    if (createdDefaultRow) await deleteConnection(page, tenant, PROVIDER);
  } finally {
    await context.close();
  }
});

test.describe('TASK-958 — one vendor, several accounts', () => {
  test('Your providers lists both accounts as separate rows, each opening its own page', async ({ page }) => {
    const existing = (await listConnections(page, tenantId)).find((row) => slugOf(row) === PROVIDER);
    if (existing) {
      defaultName = existing.name || defaultName;
    } else {
      expect(await putKeylessConnection(page, tenantId, PROVIDER, DEFAULT_NAME)).toBeLessThan(300);
      createdDefaultRow = true;
    }
    expect(await putKeylessConnection(page, tenantId, SIBLING_SLUG, SIBLING_NAME)).toBeLessThan(300);

    await openYourEndpoints(page);
    const table = page.getByRole('table', { name: 'Your providers' });
    await expect(table.getByRole('row').filter({ hasText: SIBLING_NAME })).toHaveCount(1);
    await expect(table.getByRole('row').filter({ hasText: defaultName })).toHaveCount(1);

    await table.getByRole('link', { name: `Open ${SIBLING_NAME}` }).click();
    await expect(page).toHaveURL(new RegExp(`/ai-providers/${SIBLING_SLUG}`));
    await expect(page.getByRole('heading', { level: 1, name: new RegExp(SIBLING_NAME) })).toBeVisible();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByLabel('Endpoint id')).toHaveValue(SIBLING_SLUG);
  });

  test('a further OpenAI account with a malformed id is refused inline, and nothing is created', async ({ page }) => {
    const before = (await listConnections(page, tenantId)).map(slugOf).sort();

    await page.goto('/ai-providers/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Add provider' })).toBeVisible();
    await page.getByRole('radio', { name: /Your own cloud account/ }).click();
    await page.getByLabel('Cloud vendor').selectOption(PROVIDER);
    await page.getByLabel('Name', { exact: true }).fill('E2E malformed id');
    // OpenAI is already held, so this account needs an id of its own — and this one is malformed.
    const idField = page.getByLabel('Endpoint id');
    await expect(idField).toBeEditable();
    await idField.fill('Not A Slug!');
    await page.getByRole('button', { name: 'Next: test connection' }).click();

    await expect(page.getByText('Use 2–63 lowercase letters, digits or hyphens, starting with a letter or digit.')).toBeVisible();
    await expect(idField).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/ai-providers\/new/);
    expect((await listConnections(page, tenantId)).map(slugOf).sort()).toEqual(before);
  });

  test('deleting the default while a sibling lives is refused, said to the user, and the default stays', async ({ page }) => {
    test.skip(!createdDefaultRow, 'the tenant already had an OpenAI account of its own; this spec does not touch it');
    const refused = page.waitForResponse(
      (response) => response.request().method() === 'DELETE' && new RegExp(`/providers/llm/${PROVIDER}(\\?|$)`).test(response.url()),
    );
    await deleteThroughUi(page, PROVIDER, defaultName);
    expect((await refused).status()).toBe(409);
    await expect(page.getByText(/^Couldn.t delete /).first()).toBeVisible();
    expect((await listConnections(page, tenantId)).map(slugOf)).toContain(PROVIDER);
  });

  test('removing the sibling withdraws its row, and the default is then removable', async ({ page }) => {
    await deleteThroughUi(page, SIBLING_SLUG, SIBLING_NAME);
    await expect(page).toHaveURL(/\/ai-providers$/);
    await expect.poll(async () => (await listConnections(page, tenantId)).map(slugOf)).not.toContain(SIBLING_SLUG);

    if (createdDefaultRow) {
      await deleteThroughUi(page, PROVIDER, defaultName);
      await expect(page).toHaveURL(/\/ai-providers$/);
      await expect.poll(async () => (await listConnections(page, tenantId)).map(slugOf)).not.toContain(PROVIDER);
      createdDefaultRow = false;
    }
  });
});

test.describe('TASK-958 — accessibility, themes and zoom', () => {
  test.beforeEach(async ({ page }) => {
    // Two accounts of one vendor, provisioned again: the block above removed its own.
    if (!(await listConnections(page, tenantId)).some((row) => slugOf(row) === PROVIDER)) {
      expect(await putKeylessConnection(page, tenantId, PROVIDER, DEFAULT_NAME)).toBeLessThan(300);
      createdDefaultRow = true;
    }
    if (!(await listConnections(page, tenantId)).some((row) => slugOf(row) === SIBLING_SLUG)) {
      expect(await putKeylessConnection(page, tenantId, SIBLING_SLUG, SIBLING_NAME)).toBeLessThan(300);
    }
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Your providers and a sibling's page pass axe (${colorScheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await openYourEndpoints(page);
      await expect(page.getByRole('table', { name: 'Your providers' }).getByRole('row').filter({ hasText: SIBLING_NAME })).toHaveCount(1);
      await expectNoA11yViolations(page);

      await page.goto(`/ai-providers/${SIBLING_SLUG}`);
      await expect(page.getByRole('heading', { level: 1, name: new RegExp(SIBLING_NAME) })).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }

  test('at 200 % zoom (640 CSS px) Your providers reflows with no horizontal page scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 800 });
    await openYourEndpoints(page);
    await expect(page.getByRole('table', { name: 'Your providers' })).toBeVisible();
    // The table scrolls inside its own container; the page itself must not.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
