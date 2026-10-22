/**
 * TASK-1094 M11 (OD-1) — `POST admin/agents/:slug/archive` / `:slug/restore`.
 *
 *  1. an unassigned, workflow-free lineage archives (200), leaves the register, is listed by
 *     `lineages?archived=true`, and restores (200) back into the register;
 *  2. a lineage that serves an assignment is refused 409 `AGENT_IN_USE` with `blockers`;
 *  3. another tenant's slug is 404 on both routes (404-over-403), and an unknown slug is 404.
 *
 * Cases needing seed data SKIP with the reason when the seed carries none, never pass vacuously.
 * NOT executed by the lane that wrote it — the orchestrator runs the e2e suite after the merge.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

interface Lineage {
  slug: string;
  hidden?: boolean;
  assignment: { tenantDefault: boolean; departmentCount: number; selectorCount: number };
}

async function lineages(request: APIRequestContext, token: string, archived = false): Promise<Lineage[]> {
  const response = await request.get(`/api/v1/admin/agents/lineages?limit=200${archived ? '&archived=true' : ''}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status()).toBe(200);
  return ((await response.json()) as { data: Lineage[] }).data;
}

const isAssigned = (row: Lineage) => row.assignment.tenantDefault || row.assignment.departmentCount > 0 || row.assignment.selectorCount > 0;

test.describe('Agent lineage archive / restore', () => {
  let ownerToken: string;
  let foreignToken: string;

  test.beforeAll(async ({ request }) => {
    const owner = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    ownerToken = owner!.token as string;
    const foreign = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    foreignToken = foreign!.token as string;
  });

  test('archives an unused lineage, hides it, lists it as archived, and restores it', async ({ request }) => {
    const auth = { Authorization: `Bearer ${ownerToken}` };
    const candidates = (await lineages(request, ownerToken)).filter((row) => !isAssigned(row) && !row.hidden);
    let archivedSlug: string | null = null;
    for (const row of candidates) {
      const response = await request.post(`/api/v1/admin/agents/${row.slug}/archive`, { headers: auth });
      if (response.status() === 409) continue; // referenced by a published workflow
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ slug: row.slug, archived: true });
      archivedSlug = row.slug;
      break;
    }
    test.skip(!archivedSlug, 'seed carries no unassigned, workflow-free agent lineage');

    expect((await lineages(request, ownerToken)).map((row) => row.slug)).not.toContain(archivedSlug);
    const archived = await lineages(request, ownerToken, true);
    expect(archived.find((row) => row.slug === archivedSlug)).toMatchObject({ archived: true });

    const restored = await request.post(`/api/v1/admin/agents/${archivedSlug}/restore`, { headers: auth });
    expect(restored.status()).toBe(200);
    expect((await lineages(request, ownerToken)).map((row) => row.slug)).toContain(archivedSlug);
  });

  test('refuses an assigned lineage with 409 AGENT_IN_USE and lists the blockers', async ({ request }) => {
    const assigned = (await lineages(request, ownerToken)).find(isAssigned);
    test.skip(!assigned, 'seed carries no assigned agent lineage');
    const response = await request.post(`/api/v1/admin/agents/${assigned!.slug}/archive`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    expect(response.status()).toBe(409);
    const body = await response.json();
    expect(JSON.stringify(body)).toContain('AGENT_IN_USE');
    expect(JSON.stringify(body)).toContain('blockers');
  });

  test('another tenant’s slug and an unknown slug are 404 on both routes', async ({ request }) => {
    const own = (await lineages(request, ownerToken))[0];
    test.skip(!own, 'owner tenant has no agent lineage');
    const foreignSlugs = new Set((await lineages(request, foreignToken)).map((row) => row.slug));
    test.skip(foreignSlugs.has(own.slug), 'the same slug exists in both tenants (cloned reference set) — not a foreign probe');
    for (const route of ['archive', 'restore']) {
      const foreign = await request.post(`/api/v1/admin/agents/${own.slug}/${route}`, { headers: { Authorization: `Bearer ${foreignToken}` } });
      expect(foreign.status(), `foreign ${route}`).toBe(404);
      const unknown = await request.post(`/api/v1/admin/agents/no-such-agent-${Date.now()}/${route}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(unknown.status(), `unknown ${route}`).toBe(404);
    }
  });
});
