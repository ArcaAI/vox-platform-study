/**
 * TASK-1114 AC-8 / AC-12 — the Agent Studio (`/agents/[slug]/studio`) against a RUNNING stack:
 * the drawer's Test run tab links to it; the configuration, test and inspector panes are side by
 * side; Ctrl/⌘+Enter runs a dry draft test; Live runs through `POST agents/:slug/runs?runKind=test`
 * (never `invocations`) and its trace reaches the inspector; axe 0 in both themes.
 *
 * Seed preconditions it does not create itself: a TEXT_GENERATION agent with an open DRAFT, and
 * one with a LIVE version. Each case skips with an actionable message when its precondition is
 * missing, rather than asserting a false negative.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { loginAsAdmin, selectWorkingTenant } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

test.beforeEach(async ({ page }) => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
  await loginAsAdmin(page);
  await selectWorkingTenant(page);
});

const GRID_URL = '/agents';

/** The slug of the first grid row matching `rowText` (a "Draft" badge, a task label), or null. */
async function firstSlug(page: Page, rowText: string): Promise<string | null> {
  await page.goto(GRID_URL);
  await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
  const grid = page.getByRole('grid', { name: 'Agents' });
  const rows = grid.locator('[data-slot="data-grid-row"]');
  // `count()` does not wait: let the grid settle (a row, or its empty state) before deciding to skip.
  await expect(rows.first().or(grid.getByText(/No agents/).first())).toBeVisible();
  const row = rows.filter({ hasText: rowText }).first();
  if ((await row.count()) === 0) return null;
  await row.click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('tab', { name: 'Test run' }).click();
  const link = drawer.getByRole('link', { name: /Open in Studio/ });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  return href ? decodeURIComponent(href.split('/')[2] ?? '') : null;
}

async function openStudio(page: Page, slug: string) {
  await page.goto(`/agents/${encodeURIComponent(slug)}/studio`);
  await expect(page.getByRole('region', { name: 'Configuration' })).toBeVisible();
}

test.describe('agent studio — TASK-1114', () => {
  test('the drawer’s Test run tab links to the studio, which shows the three panes', async ({ page }) => {
    const slug = await firstSlug(page, 'Text generation');
    test.skip(!slug, 'no seeded text-generation agent');
    await page.getByRole('dialog').getByRole('link', { name: /Open in Studio/ }).click();
    await expect(page).toHaveURL(new RegExp(`/agents/${slug}/studio$`));
    await expect(page.getByRole('region', { name: 'Configuration' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Test' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Run inspector' })).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'Test target' })).toBeVisible();
  });

  test('Ctrl/⌘+Enter runs a dry draft test without generating anything', async ({ page }) => {
    const slug = await firstSlug(page, 'Draft');
    test.skip(!slug, 'no seeded agent with an open draft');
    await openStudio(page, slug!);
    const testPane = page.getByRole('region', { name: 'Test' });
    const input = testPane.getByLabel('Input text');
    test.skip((await input.count()) === 0, 'the first draft is not a text-generation agent');
    await expect(testPane.getByLabel('Dry run')).toBeChecked();
    await input.fill('A short test consultation.');
    const testCall = page.waitForRequest((request) => request.method() === 'POST' && /\/admin\/agents\/[^/]+\/test$/.test(request.url()));
    await input.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await testCall;
    await expect(testPane.getByText('Assembled user prompt')).toBeVisible();
  });

  test('Live runs through agents/:slug/runs?runKind=test and the trace reaches the inspector', async ({ page }) => {
    const slug = await firstSlug(page, 'Text generation');
    test.skip(!slug, 'no seeded text-generation agent');
    await openStudio(page, slug!);
    const live = page.getByRole('radio', { name: /^Live v\d+$/ });
    test.skip((await live.count()) === 0 || (await live.isDisabled()), 'the agent has no live version');
    await live.click();
    const message = page.getByRole('region', { name: 'Test' }).getByLabel('Message');
    test.skip((await message.count()) === 0, 'the live version takes no message');
    await message.fill('Hello');
    const invocations: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/invocations')) invocations.push(request.url());
    });
    const start = page.waitForRequest((request) => request.method() === 'POST' && /\/agents\/[^/]+\/runs\?/.test(request.url()) && request.url().includes('runKind=test'));
    await page.getByRole('button', { name: /^Run$/ }).click();
    await start;
    const summary = page.getByRole('region', { name: 'Run inspector' }).getByRole('region', { name: 'Run summary' });
    await expect(summary).toBeVisible({ timeout: 30_000 });
    expect(invocations).toEqual([]);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`has no WCAG 2.2 AA violations (${colorScheme})`, async ({ page }) => {
      const slug = await firstSlug(page, 'Text generation');
      test.skip(!slug, 'no seeded text-generation agent');
      await page.emulateMedia({ colorScheme });
      await openStudio(page, slug!);
      await expectNoA11yViolations(page);
    });
  }
});
