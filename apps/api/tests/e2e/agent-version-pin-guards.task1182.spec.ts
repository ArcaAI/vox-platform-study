/**
 * TASK-1182 AC-2 — a version something still pins cannot be deleted.
 *
 *  1. `DELETE admin/agents/:id` on a NON-active agent version that a published workflow pins is
 *     refused 409 `AGENT_VERSION_IN_USE` with the pinning workflows; an unpinned non-active version
 *     still deletes (200);
 *  2. `DELETE admin/prompt-templates/:id` on a tenant-owned template that a published agent version
 *     pins is refused 409 `PROMPT_TEMPLATE_IN_USE`;
 *  3. another tenant's ids are the house 404 on both routes (existence before the guard).
 *
 * AC-3 (`activate` refusing an artifact whose pinned agent version is gone) is NOT reachable through
 * the API any more: the guards in (1) are what prevent that state. It is covered at unit level
 * (`workflow-definition.lifecycle.task1036.test.ts`) for data written before the guards existed.
 *
 * Cases needing seed data SKIP with the reason when the seed carries none, never pass vacuously.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

interface AgentRow {
  id: string;
  tenantId: string;
  slug: string;
  versionNumber: number;
  status: string;
  isActive: boolean;
  instruction: Record<string, unknown> | null;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function agents(request: APIRequestContext, token: string): Promise<AgentRow[]> {
  const response = await request.get('/api/v1/admin/agents', { headers: auth(token) });
  expect(response.status()).toBe(200);
  const body = await response.json();
  return (Array.isArray(body) ? body : body.data) as AgentRow[];
}

async function pinnedBy(request: APIRequestContext, token: string, slug: string, versionNumber: number): Promise<number> {
  const response = await request.get(`/api/v1/admin/agents/${slug}/versions/${versionNumber}/usage`, { headers: auth(token) });
  return response.status() === 200 ? ((await response.json()) as { count: number }).count : 0;
}

test.describe.serial('TASK-1182 — pinned-version delete guards', () => {
  let ownerToken: string;
  let foreignToken: string;

  test.beforeAll(async ({ request }) => {
    const owner = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    ownerToken = owner!.token as string;
    const foreign = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    foreignToken = foreign!.token as string;
  });

  test('a pinned non-active agent version is 409 AGENT_VERSION_IN_USE; an unpinned one deletes; a foreign id is 404', async ({ request }) => {
    // An ACTIVE version a published workflow pins whose branch PUBLISHES: activating v+1 leaves it
    // pinned but non-active. A candidate whose branch cannot publish is cleaned up and skipped.
    let pinned: AgentRow | undefined;
    let draft: AgentRow | undefined;
    for (const row of (await agents(request, ownerToken)).filter((a) => a.isActive && a.status === 'PUBLISHED')) {
      if ((await pinnedBy(request, ownerToken, row.slug, row.versionNumber)) === 0) continue;
      const branched = await request.post(`/api/v1/admin/agents/${row.id}/versions`, { headers: auth(ownerToken), data: {} });
      expect(branched.status()).toBe(201);
      const candidate = (await branched.json()) as AgentRow;
      const published = await request.post(`/api/v1/admin/agents/${candidate.id}/publish`, { headers: auth(ownerToken), data: { activate: true } });
      if (published.status() < 300) {
        pinned = row;
        draft = candidate;
        break;
      }
      expect((await request.delete(`/api/v1/admin/agents/${candidate.id}`, { headers: auth(ownerToken) })).status()).toBe(200);
    }
    // Publishing a branch needs the guardrail screen and staged model weights; the local test stack has
    // neither (PROMPT_SCREENING_UNAVAILABLE / MODEL_UNAVAILABLE), so this case runs only where they exist.
    // The guard itself is pinned at unit level (`agent.delete-guard.task1182.test.ts`).
    test.skip(!pinned, 'no pinned agent version whose branch publishes here (needs the guardrail screen and staged model weights)');

    try {
      const refused = await request.delete(`/api/v1/admin/agents/${pinned!.id}`, { headers: auth(ownerToken) });
      expect(refused.status()).toBe(409);
      const body = JSON.stringify(await refused.json());
      expect(body).toContain('AGENT_VERSION_IN_USE');
      expect(body).toContain('workflows');

      const foreign = await request.delete(`/api/v1/admin/agents/${pinned!.id}`, { headers: auth(foreignToken) });
      expect(foreign.status(), 'foreign delete').toBe(404);
    } finally {
      // Restore the seed's active version, then remove the branch (non-active, pinned by nothing).
      const restored = await request.post(`/api/v1/admin/agents/${pinned!.id}/activate`, { headers: auth(ownerToken) });
      expect(restored.status()).toBe(200);
    }
    const removed = await request.delete(`/api/v1/admin/agents/${draft!.id}`, { headers: auth(ownerToken) });
    expect(removed.status(), 'an unpinned non-active version still deletes').toBe(200);
  });

  test('a pinned agent version is the house 404 to another tenant (existence before the guard)', async ({ request }) => {
    let pinned: AgentRow | undefined;
    for (const row of (await agents(request, ownerToken)).filter((a) => a.isActive && a.status === 'PUBLISHED')) {
      if ((await pinnedBy(request, ownerToken, row.slug, row.versionNumber)) > 0) {
        pinned = row;
        break;
      }
    }
    test.skip(!pinned, 'seed carries no agent version pinned by a published workflow');
    const foreign = await request.delete(`/api/v1/admin/agents/${pinned!.id}`, { headers: auth(foreignToken) });
    expect(foreign.status(), 'foreign delete').toBe(404);
    const own = await request.get(`/api/v1/admin/agents/${pinned!.id}`, { headers: auth(ownerToken) });
    expect(own.status(), 'the version still exists for its owner').toBe(200);
  });

  test('a tenant-owned prompt template a published agent version pins is 409 PROMPT_TEMPLATE_IN_USE; a foreign id is 404', async ({ request }) => {
    let templateId: string | undefined;
    for (const row of (await agents(request, ownerToken)).filter((a) => a.status === 'PUBLISHED' || a.status === 'DEPRECATED')) {
      // Single-template form and every fragment of a composite instruction.
      const fragments = Array.isArray(row.instruction?.fragments) ? (row.instruction.fragments as Array<Record<string, unknown>>) : [];
      const candidates = [row.instruction?.promptTemplateId, ...fragments.map((fragment) => fragment.promptTemplateId)].filter(
        (id): id is string => typeof id === 'string',
      );
      for (const candidate of candidates) {
        const template = await request.get(`/api/v1/admin/prompt-templates/${candidate}`, { headers: auth(ownerToken) });
        if (template.status() === 200 && ((await template.json()) as { tenantId?: string }).tenantId === row.tenantId) {
          templateId = candidate;
          break;
        }
      }
      if (templateId) break;
    }
    test.skip(!templateId, 'seed carries no tenant-owned prompt template bound by a published agent version');

    const refused = await request.delete(`/api/v1/admin/prompt-templates/${templateId}`, { headers: auth(ownerToken) });
    expect(refused.status()).toBe(409);
    const body = JSON.stringify(await refused.json());
    expect(body).toContain('PROMPT_TEMPLATE_IN_USE');
    expect(body).toContain('agents');

    const foreign = await request.delete(`/api/v1/admin/prompt-templates/${templateId}`, { headers: auth(foreignToken) });
    expect(foreign.status(), 'foreign delete').toBe(404);
  });
});
