/**
 * TASK-1166 (F) — the AI Platform console: navigation, the retired engine routes, the register
 * wizard, and platform vs tenant views. Replaces `inference-engines.spec.ts`, whose
 * `/ai-services/{lm-studio,vllm}` screens became redirects to `/ai-providers/<engine>`.
 *
 * What a unit test cannot prove:
 *   - AC-F5: the AI Platform rail lists Overview · Providers · Model registry · Task defaults ·
 *     Inference activity · Model residency · Guardrail control for a platform admin, and a tenant
 *     admin sees no platform-only entry; each route renders its own screen.
 *   - AC-F5: `/ai-services/{lm-studio,vllm,ollama,llama-cpp}` redirect to the provider detail, which
 *     settles on its tabs or on "Provider not found" (whichever the seed holds), never a blank page.
 *   - The register wizard reaches each of its four steps, for a server that lists its models, one
 *     that does not, and one that does not answer. The Test-connection probe is intercepted in the
 *     browser, so no inference server is needed, and the wizard is cancelled: NOTHING is saved
 *     (asserted: no PUT/POST leaves the page for providers or models).
 *   - Platform vs tenant: Built-in · Tenant providers for a platform admin with
 *     no working tenant (TASK-1168); Built-in · Your providers for a tenant admin (impersonating `arcaai_admin`,
 *     as `task-1150-self-hosted-providers.spec.ts` does).
 *   - axe in both themes on the new screens.
 *
 * Runs against an already-running stack (see playwright.config.ts) and skips when it is absent.
 */

import { expect, test, type Page, type Request } from '@playwright/test';
import { expectNoA11yViolations } from './helpers/a11y';
import { impersonateUser, loginAsAdmin } from './helpers/auth';
import { API_DOWN_MESSAGE, APP_DOWN_MESSAGE, apiAvailable, appAvailable } from './helpers/stack';

const PLATFORM_RAIL = [
  'Overview',
  'Providers',
  'Model registry',
  'Task defaults',
  'Inference activity',
  'Model residency',
  'Guardrail control',
] as const;
const PLATFORM_ONLY = ['Overview', 'Model residency', 'Guardrail control'] as const;
const ENGINES = ['lm-studio', 'vllm', 'ollama', 'llama-cpp'] as const;
const PROBE_ROUTE = '**/api/hope/admin/providers/*/*/test**';

function secondaryNav(page: Page) {
  return page.getByRole('navigation', { name: 'AI Platform navigation' });
}

/** The platform tier: a platform admin with NO working tenant. */
async function asPlatformAdmin(page: Page): Promise<void> {
  await loginAsAdmin(page);
  await page.evaluate(async () => {
    await fetch('/api/auth/working-tenant', { method: 'DELETE' });
  });
}

async function asTenantAdmin(page: Page): Promise<void> {
  await loginAsAdmin(page);
  await impersonateUser(page, 'arcaai_admin');
}

/** Records every write the page sends for providers or models, so a test can prove nothing was saved. */
function recordWrites(page: Page): Request[] {
  const writes: Request[] = [];
  page.on('request', (request) => {
    const url = request.url();
    const write = ['PUT', 'POST', 'PATCH', 'DELETE'].includes(request.method());
    const target = /\/api\/hope\/admin\/(providers|ai-models)\//.test(url) && !/\/test(\?|$)/.test(url);
    if (write && target) writes.push(request);
  });
  return writes;
}

/** Answers the wizard's Test-connection probe from the browser, so no inference server is needed. */
async function stubProbe(page: Page, body: { ok: boolean; message: string; discoveredModels?: string[] }): Promise<void> {
  await page.route(PROBE_ROUTE, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ source: 'request', ...body }) }),
  );
}

/** Steps 1 and 2: choose LM Studio (a registered engine type), fill the connection, and run the (stubbed) test. */
async function typeAndConnect(page: Page): Promise<void> {
  await page.goto('/ai-providers/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Register provider' })).toBeVisible();
  await expect(page.getByText('Step 1 of 4 · Type')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Choose a provider type' })).toBeVisible();

  const continueButton = page.getByRole('button', { name: 'Continue', exact: true });
  await expect(continueButton).toBeDisabled();
  // TASK-1188 OD-7: the wizard offers only the self-hosted types with a REGISTERED engine behind
  // them. The seed registers `lm-studio` (no `external-openai-compatible` engine), so "Custom" is no
  // longer offered; LM Studio drives the same Connect → Test → Register steps.
  await page
    .getByRole('radiogroup', { name: 'Self-hosted' })
    .getByLabel(/LM Studio/)
    .check();
  await continueButton.click();

  await expect(page.getByText('Step 2 of 4 · Connect')).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Connect to / })).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('E2E wizard pool');
  await expect(page.getByLabel('Slug', { exact: true })).toHaveValue('e2e-wizard-pool');
  await page.getByLabel('Base URL', { exact: true }).fill('http://hope-e2e-wizard.invalid:8000/v1');
  await page.getByRole('radio', { name: 'None', exact: true }).check();
  await page.getByRole('button', { name: 'Test connection', exact: true }).click();
}

test.beforeEach(async () => {
  test.skip(!(await appAvailable()), APP_DOWN_MESSAGE);
  test.skip(!(await apiAvailable()), API_DOWN_MESSAGE);
});

test.describe('AI Platform navigation (platform admin)', () => {
  test.beforeEach(async ({ page }) => {
    await asPlatformAdmin(page);
  });

  test('the AI Platform rail lists the seven platform screens, in order', async ({ page }) => {
    await page.goto('/ai-platform');
    await expect(page.getByRole('heading', { level: 1, name: 'AI Platform' })).toBeVisible();
    const nav = secondaryNav(page);
    for (const label of PLATFORM_RAIL) await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
    const order = await nav.getByRole('link').allInnerTexts();
    const positions = PLATFORM_RAIL.map((label) => order.findIndex((text) => text.trim() === label));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // The engine screens left the rail with TASK-1166.
    for (const retired of ['LM Studio', 'vLLM', 'Ollama', 'llama.cpp']) {
      await expect(nav.getByRole('link', { name: retired, exact: true })).toHaveCount(0);
    }
  });

  test('each rail entry opens its own screen', async ({ page }) => {
    const screens: Array<{ link: string; url: RegExp; heading: string }> = [
      { link: 'Providers', url: /\/ai-providers$/, heading: 'Providers' },
      { link: 'Model registry', url: /\/ai-models$/, heading: 'Model registry' },
      { link: 'Task defaults', url: /\/task-defaults$/, heading: 'Task defaults' },
      { link: 'Inference activity', url: /\/ai-activity(\?.*)?$/, heading: 'Inference activity' },
      { link: 'Overview', url: /\/ai-platform$/, heading: 'AI Platform' },
    ];
    await page.goto('/ai-platform');
    for (const screen of screens) {
      await secondaryNav(page).getByRole('link', { name: screen.link, exact: true }).click();
      await expect(page).toHaveURL(screen.url);
      await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
    }
  });

  test('the overview links to the screens it summarises', async ({ page }) => {
    await page.goto('/ai-platform');
    await expect(page.getByRole('heading', { level: 1, name: 'AI Platform' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Platform task defaults' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Task defaults' })).toHaveAttribute('href', '/task-defaults');
    await expect(page.getByRole('link', { name: 'Register provider' }).first()).toBeVisible();
  });

  test('Inference activity has the Requests and Providers tabs, across all tenants', async ({ page }) => {
    await page.goto('/ai-activity');
    await expect(page.getByRole('heading', { level: 1, name: 'Inference activity' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Requests' })).toBeVisible();
    await page.getByRole('tab', { name: 'Providers' }).click();
    await expect(page.getByRole('tab', { name: 'Providers', selected: true })).toBeVisible();
    await expect(page.getByText('Scope: all tenants')).toBeVisible();
  });

  test('Task defaults is the platform view', async ({ page }) => {
    await page.goto('/task-defaults');
    await expect(page.getByRole('heading', { level: 1, name: 'Task defaults' })).toBeVisible();
    await expect(page.getByText('Scope: SYSTEM')).toBeVisible();
  });
});

test.describe('retired engine routes redirect to the provider detail', () => {
  test.beforeEach(async ({ page }) => {
    await asPlatformAdmin(page);
  });

  for (const engine of ENGINES) {
    test(`/ai-services/${engine} → /ai-providers/${engine}`, async ({ page }) => {
      await page.goto(`/ai-services/${engine}`);
      // TASK-1188 OD-7: `/ai-services/llama-cpp` redirects only while a llama-cpp engine is
      // registered; the seed registers none, so the route says so instead.
      if (engine === 'llama-cpp') {
        const notRegistered = page.getByText('llama.cpp is not registered');
        await expect(notRegistered.or(page.getByRole('tab', { name: 'Overview' })).first()).toBeVisible();
        if (await notRegistered.isVisible()) return;
      }
      await expect(page).toHaveURL(new RegExp(`/ai-providers/${engine}(\\?.*)?$`));
      // The seed may or may not hold this engine: the screen settles on its tabs or says so.
      const settled = page.getByRole('tab', { name: 'Overview' }).or(page.getByText('Provider not found'));
      await expect(settled.first()).toBeVisible();
      if (await page.getByRole('tab', { name: 'Overview' }).isVisible()) {
        for (const name of ['Models', 'Activity', 'Settings']) await expect(page.getByRole('tab', { name, exact: true })).toBeVisible();
      } else {
        await expect(page.getByRole('link', { name: 'Back to Providers' })).toHaveAttribute('href', '/ai-providers');
      }
    });
  }

  test('an unknown provider id says so', async ({ page }) => {
    await page.goto('/ai-providers/e2e-1166-no-such-provider');
    await expect(page.getByText('Provider not found')).toBeVisible();
  });
});

test.describe('Providers — platform vs tenant view', () => {
  test('a platform admin with no working tenant sees the platform tabs', async ({ page }) => {
    await asPlatformAdmin(page);
    await page.goto('/ai-providers');
    await expect(page.getByRole('heading', { level: 1, name: 'Providers' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Built-in/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Tenant providers/ })).toBeVisible();
    // TASK-1168 (OD-6): Platform services moved to /platform-credentials.
    await expect(page.getByRole('tab', { name: 'Platform services' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /^Your providers/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Register provider' }).first()).toHaveAttribute('href', '/ai-providers/new');
  });

  test('a tenant admin sees its own tabs, and no platform-only rail entry', async ({ page }) => {
    await asTenantAdmin(page);
    await page.goto('/ai-providers');
    await expect(page.getByRole('heading', { level: 1, name: 'Providers' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Built-in/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Your providers/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Tenant providers/ })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Platform services' })).toHaveCount(0);

    const nav = secondaryNav(page);
    await expect(nav.getByRole('link', { name: 'Providers', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Models', exact: true }), 'a tenant reads "Models", not "Model registry"').toBeVisible();
    await expect(nav.getByRole('link', { name: 'Model registry', exact: true })).toHaveCount(0);
    for (const label of PLATFORM_ONLY) await expect(nav.getByRole('link', { name: label, exact: true })).toHaveCount(0);
  });

  test('a tenant admin gets the tenant views of Models and Task defaults', async ({ page }) => {
    await asTenantAdmin(page);
    await page.goto('/ai-models');
    await expect(page.getByRole('heading', { level: 1, name: 'Models' })).toBeVisible();
    await page.goto('/task-defaults');
    await expect(page.getByRole('heading', { level: 1, name: 'Task defaults' })).toBeVisible();
    await expect(page.getByText('Scope: SYSTEM')).toHaveCount(0);
  });

  test('a tenant admin opening /ai-providers/new gets the add-endpoint flow, not the platform wizard', async ({ page }) => {
    await asTenantAdmin(page);
    await page.goto('/ai-providers/new');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Register provider' })).toHaveCount(0);
  });
});

test.describe('Register provider wizard (platform admin)', () => {
  test.beforeEach(async ({ page }) => {
    await asPlatformAdmin(page);
  });

  test('reaches all four steps for a server that lists its models, then cancels without saving', async ({ page }) => {
    const writes = recordWrites(page);
    await stubProbe(page, { ok: true, message: 'Connected', discoveredModels: ['e2e-llama-8b', 'e2e-qwen-7b'] });
    await typeAndConnect(page);

    await expect(page.getByText('Step 4 of 4 · Register models')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Choose models to register' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Models to register' });
    // F-8: nothing is pre-selected; the admin ticks what to register.
    for (const id of ['e2e-llama-8b', 'e2e-qwen-7b']) {
      const box = table.getByRole('checkbox', { name: `Register ${id}` });
      await expect(box).not.toBeChecked();
      await box.check();
    }
    await expect(page.getByRole('group', { name: 'Who can use them' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Register provider only' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Register provider and 2 models$/ })).toBeVisible();

    // Back returns to Connect with the entries kept.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByText('Step 2 of 4 · Connect')).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('E2E wizard pool');

    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/ai-providers$/);
    expect(
      writes.map((request) => `${request.method()} ${request.url()}`),
      'cancelling saves nothing',
    ).toEqual([]);
  });

  test('a server with no model list lets the admin type ids, then reaches step 4', async ({ page }) => {
    const writes = recordWrites(page);
    await stubProbe(page, { ok: true, message: 'Connected' });
    await typeAndConnect(page);

    await expect(page.getByText('Step 3 of 4 · Test and discover')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No model list' })).toBeVisible();
    await page.getByLabel('Model id', { exact: true }).fill('e2e-typed-model');
    await page.getByLabel('Context length', { exact: true }).fill('8192');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Continue with 1 model' }).click();

    await expect(page.getByText('Step 4 of 4 · Register models')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Register e2e-typed-model' })).toBeChecked();
    expect(writes, 'nothing is saved before the admin registers').toEqual([]);
  });

  test('an unreachable server stops at step 3 and offers a retry', async ({ page }) => {
    await stubProbe(page, { ok: false, message: 'Connection refused' });
    await typeAndConnect(page);
    await expect(page.getByText('Step 3 of 4 · Test and discover')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unreachable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  test('step 2 refuses to test without a name or address', async ({ page }) => {
    let probed = false;
    await page.route(PROBE_ROUTE, (route) => {
      probed = true;
      return route.abort();
    });
    await page.goto('/ai-providers/new');
    // TASK-1188 OD-7: only registered engine types are offered (see `typeAndConnect`).
    await page
      .getByRole('radiogroup', { name: 'Self-hosted' })
      .getByLabel(/LM Studio/)
      .check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Test connection', exact: true }).click();
    await expect(page.getByText('Enter a name.')).toBeVisible();
    await expect(page.getByText('Step 2 of 4 · Connect')).toBeVisible();
    expect(probed).toBe(false);
  });
});

test.describe('accessibility', () => {
  const SCREENS = [
    { route: '/ai-platform', heading: 'AI Platform' },
    { route: '/ai-providers', heading: 'Providers' },
    { route: '/ai-providers/new', heading: 'Register provider' },
    { route: '/task-defaults', heading: 'Task defaults' },
    { route: '/ai-activity', heading: 'Inference activity' },
  ] as const;

  for (const screen of SCREENS) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`${screen.route} has no WCAG 2.2 AA violations (${scheme})`, async ({ page }) => {
        await asPlatformAdmin(page);
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(screen.route);
        await expect(page.getByRole('heading', { level: 1, name: screen.heading })).toBeVisible();
        await expectNoA11yViolations(page);
      });
    }
  }
});
