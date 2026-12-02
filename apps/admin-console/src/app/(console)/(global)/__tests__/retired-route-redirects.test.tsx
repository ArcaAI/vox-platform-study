/**
 * The retired console routes.
 *
 * TASK-861 added `/harness/pipeline-policy` → `/workflow-studio/assignments`.
 *
 * `/prompt-studio` folded into the prompt-template Governance tab, `/pstudio`
 * was renamed `/db-studio`, and `/ai-operations/reconciliation` was removed; `/agents`, once a
 * redirect to `/prompt-templates`, is a real screen again (TASK-863). Each keeps a redirect
 * page for ONE release so bookmarks and deep links survive. These specs lock
 * the exact targets: a typo'd or dropped redirect is a silent 404 for anyone
 * with the old URL saved.
 *
 * TASK-863 REMOVED the `/agents` case: the route is a real screen again (the
 * first-class Agent entity), so it is neither retired nor a redirect.
 *
 * TASK-1006 REMOVED the `/audio/pipelines` and `/ai-configuration` cases (and
 * `/ai-model-defaults`, which was never covered here): their one-release grace
 * period had already passed — both redirected to `/agents?task=SPEECH_TO_TEXT`,
 * the ASR Agent screen that replaced them — and this ticket deletes every
 * pre-agent compat path outright rather than extending the grace period again.
 *
 * TASK-1166 added the four per-engine screens (`/ai-services/{lm-studio,vllm,ollama,llama-cpp}`) →
 * `/ai-providers/<engine>`, and dropped `/ai-platform`, which is the AI Platform Overview again.
 */

import { describe, expect, it, vi } from 'vitest';
import { NAV_ENTRIES } from '@/shared/navigation/nav-config';

const redirect = vi.fn((url: string) => {
  // next/navigation's redirect throws to unwind rendering; mimic that so a
  // page that keeps executing after redirecting would fail this test.
  throw new Error(`NEXT_REDIRECT:${url}`);
});

// Both spellings are in use and both must be pinned: `redirect` issues a 307,
// `permanentRedirect` a 308. Mocking only one leaves the other's page module
// calling `undefined`, which fails as a TypeError rather than as a missing
// redirect — a confusing way to learn a stub was never registered here.
vi.mock('next/navigation', () => ({ redirect, permanentRedirect: redirect }));

async function renderPage(path: string): Promise<string> {
  const page = await import(path);
  try {
    page.default();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith('NEXT_REDIRECT:')) return message.slice('NEXT_REDIRECT:'.length);
    throw error;
  }
  throw new Error('page returned without redirecting');
}

/** Retired route → the live screen it forwards to. */
const RETIRED_ROUTES: ReadonlyArray<readonly [route: string, modulePath: string, target: string]> = [
  // Re-pointed the target: the Governance tab moved with the rest
  // of the PromptTemplate surface onto its own route.
  ['/prompt-studio', '../prompt-studio/page', '/prompt-templates?tab=governance'],
  ['/pstudio', '../pstudio/page', '/db-studio'],
  // `/ai-platform` was a redirect here; TASK-1166 made it the AI Platform Overview (it has a rail entry), so it is no longer a retired route.
  // TASK-862 removed Provider Reconciliation outright; the URL forwards to the
  // consumption & cost dashboard for one release.
  ['/ai-operations/reconciliation', '../ai-operations/reconciliation/page', '/ai-operations/consumption'],
  // TASK-861 retired the pipeline-policy screen: workflow assignments replace
  // `PipelinePolicy`. The stub lives in `(tenant)` (its audience is unchanged;
  // the `(global)` layout would 404 a tenant admin).
  ['/harness/pipeline-policy', '../../(tenant)/harness/pipeline-policy/page', '/workflow-studio/assignments'],
  // TASK-1166 (D-1): providers are one list with one detail page, so the four per-engine screens
  // forward to that engine's provider detail (its Runtime tab holds the LM Studio serving controls).
  ['/ai-services/lm-studio', '../ai-services/lm-studio/page', '/ai-providers/lm-studio'],
  ['/ai-services/vllm', '../ai-services/vllm/page', '/ai-providers/vllm'],
  ['/ai-services/ollama', '../ai-services/ollama/page', '/ai-providers/ollama'],
  // `/ai-services/llama-cpp` is no longer a plain redirect (TASK-1188 OD-7): it forwards only while a
  // llama-cpp engine is registered. Covered by `llama-cpp-page.task1188.test.tsx`.
];

describe('retired route redirects', () => {
  it.each(RETIRED_ROUTES)('sends %s to %s', async (_route, modulePath, target) => {
    expect(await renderPage(modulePath)).toBe(target);
  });

  /**
   * A redirect is not a destination. Every retired route above must forward to
   * a screen that actually renders — chaining one redirect into another doubles
   * the navigation and 404s the moment the middle hop is deleted at the end of
   * its one-release grace period.
   *
   * This already bit once: `/prompt-studio` originally pointed at
   * `/agents?tab=governance`, and `/agents` later became a redirect itself.
   */
  it('never forwards to another retired route', () => {
    const retired = new Set(RETIRED_ROUTES.map(([route]) => route));
    for (const [route, , target] of RETIRED_ROUTES) {
      const targetRoute = target.split('?')[0];
      expect(retired.has(targetRoute), `${route} forwards to retired ${targetRoute}`).toBe(false);
    }
  });

  /**
   * The nav is the authoritative route inventory, so an entry pointing at a
   * redirect ships users a route already scheduled for deletion. Retiring a
   * screen means removing its nav entry in the SAME change that adds its
   * redirect — this pins that pairing for every future retirement.
   */
  it('lists no retired route in the navigation', () => {
    const navRoutes = new Set(NAV_ENTRIES.map((entry) => entry.route));
    for (const [route] of RETIRED_ROUTES) {
      expect(navRoutes.has(route), `${route} is retired but still in NAV_ENTRIES`).toBe(false);
    }
  });
});

/**
 * TASK-1168 (OD-9, AC-15, AC-17): `/ai-services` is retired. Its tabs land on their new homes, and the
 * Providers "Platform services" tab lands on Platform credentials. These pages read `searchParams`.
 */
async function renderPageWith(path: string, searchParams: Record<string, string>): Promise<string> {
  const page = await import(path);
  try {
    await page.default({ searchParams: Promise.resolve(searchParams), params: Promise.resolve({}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith('NEXT_REDIRECT:')) return message.slice('NEXT_REDIRECT:'.length);
    throw error;
  }
  throw new Error('page returned without redirecting');
}

describe('retired /ai-services and the Platform services tab (TASK-1168)', () => {
  it.each([
    [{}, '/ai-providers'],
    [{ tab: 'readiness' }, '/ai-providers'],
    [{ tab: 'guardrail' }, '/ai-providers/hope/guardrail'],
    [{ tab: 'nlp' }, '/ai-providers/hope/nlp'],
    [{ tab: 'instructions' }, '/agentic-policy?tab=instructions'],
  ])('sends /ai-services with %o to %s', async (searchParams, target) => {
    expect(await renderPageWith('../ai-services/page', searchParams)).toBe(target);
  });

  // Cold-imports the whole Providers page; under full-suite load that takes longer than the local 5 s default
  // (it timed out in two full runs, TASK-1168 and TASK-1169/1170). Same budget CI already gives every test.
  it('sends /ai-providers?tab=platform-services to /platform-credentials', { timeout: 20_000 }, async () => {
    expect(await renderPageWith('../../(shared)/ai-providers/page', { tab: 'platform-services' })).toBe('/platform-credentials');
  });

  it('keeps /ai-services out of the navigation', () => {
    expect(NAV_ENTRIES.some((entry) => entry.route === '/ai-services')).toBe(false);
  });
});
