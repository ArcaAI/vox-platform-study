/**
 * The retired console routes.
 *
 * TASK-861 added `/harness/pipeline-policy` → `/workflow-studio/assignments`.
 *
 * `/prompt-studio` folded into the prompt-template Governance tab, `/pstudio`
 * was renamed `/db-studio`, `/ai-platform` dissolved into `/ai-providers`
 * (TASK-862) and `/ai-operations/reconciliation` was removed; `/agents`, once a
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
  // TASK-862 dissolved the `/ai-platform` hub into the one `/ai-providers`
  // screen. The stub lives in `(shared)` rather than `(global)` on purpose: the
  // `(global)` layout `notFound()`s every non-elevated session, so a tenant
  // admin following an old link would 404 instead of reaching the screen they
  // can use. (`/ai-task-defaults`, the stub that used to sit here, was deleted
  // by the same ticket — its window had passed.)
  // `/ai-platform` was a redirect here; TASK-1166 made it the AI Platform Overview, so it is no longer a retired route.
  // TASK-862 removed Provider Reconciliation outright; the URL forwards to the
  // consumption & cost dashboard for one release.
  ['/ai-operations/reconciliation', '../ai-operations/reconciliation/page', '/ai-operations/consumption'],
  // TASK-861 retired the pipeline-policy screen: workflow assignments replace
  // `PipelinePolicy`. The stub lives in `(tenant)` (its audience is unchanged;
  // the `(global)` layout would 404 a tenant admin).
  ['/harness/pipeline-policy', '../../(tenant)/harness/pipeline-policy/page', '/workflow-studio/assignments'],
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
