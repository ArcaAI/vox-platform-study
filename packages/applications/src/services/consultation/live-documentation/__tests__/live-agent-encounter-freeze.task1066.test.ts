/**
 * The frozen live agent belongs to ONE encounter, not to the whole consultation.
 *
 * Observed on the cluster (2026-10-13, consultation 01a135c5…, gemma-4-e2b): encounter 2 was a
 * revisit, its realtime summary node rendered the REVISIT department body and its template was the
 * revisit shape — but the live system prompt ALSO carried the New / Referral body, because the
 * session adopted encounter 1's frozen agent snapshot (Redis mirror, keyed by consultation) as its
 * stable lead-in. The model then filled the revisit note with New-visit guidance ("General Exam:
 * vitals (HR, BP, …), systemic findings") and template text.
 *
 * Recovery tiers 1 (Redis adopt) and 2 (durable lineage re-pin) now apply only to the encounter the
 * snapshot was frozen for; a later encounter resolves its own agent. A snapshot is stamped with its
 * encounter when it is mirrored. A legacy mirror without a stamp is adopted as before.
 */
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';
import { LiveDocumentationService } from '../live-documentation.service';

const CID = 'consultation-encounter-agent';
const TENANT = 'tenant-encounter-agent';

function snapshot(overrides: Partial<FrozenLiveAgentSnapshot & { encounterSeq: number | null }> = {}): FrozenLiveAgentSnapshot {
  return {
    resolvedFrom: 'agent',
    agentId: 'agent-new-visit',
    agentName: 'New visit',
    promptTemplateId: 'tmpl-new',
    promptVersionNumber: 3,
    stableUserPrefix: 'NEW / REFERRAL BODY.',
    systemPrompt: 'SYSTEM.',
    toolPlan: DEFAULT_LIVE_TOOL_PLAN,
    frozenAt: '2026-10-13T15:00:00.000Z',
    ...overrides,
  } as FrozenLiveAgentSnapshot;
}

const REVISIT = snapshot({ agentId: 'agent-revisit', promptTemplateId: 'tmpl-revisit', stableUserPrefix: 'REVISIT BODY.' });

function build(opts: { stored?: unknown; durableRow?: unknown }) {
  const cache = {
    get: vi.fn(async (key: string) => (key.endsWith(':agent') && opts.stored ? JSON.stringify(opts.stored) : null)),
    set: vi.fn(),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn(),
    del: vi.fn(),
  };
  const contextItemRepository = {
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: opts.durableRow ?? null, plaintext: null })),
  };
  const resolver = {
    resolveForSession: vi.fn().mockResolvedValue(REVISIT),
    rehydrateFromLineage: vi.fn().mockResolvedValue(snapshot()),
  };
  const args: unknown[] = new Array(29).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() } };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[5] = contextItemRepository;
  args[12] = resolver;
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  const resolve = (encounterSeq: number | null) =>
    (service as unknown as { ensureAgentResolved: (session: unknown) => Promise<FrozenLiveAgentSnapshot> }).ensureAgentResolved({
      consultationId: CID,
      tenantId: TENANT,
      snapshotEncounterSeq: encounterSeq,
    });
  return { resolve, cache, resolver };
}

describe('the frozen live agent is per encounter', () => {
  it('does not adopt the mirrored snapshot of an earlier encounter', async () => {
    const { resolve, resolver } = build({ stored: snapshot({ encounterSeq: 1 }) });

    const agent = await resolve(2);

    expect(resolver.resolveForSession).toHaveBeenCalledTimes(1);
    expect(agent.stableUserPrefix).toBe('REVISIT BODY.');
  });

  it('adopts the mirrored snapshot of the same encounter verbatim', async () => {
    const { resolve, resolver } = build({ stored: snapshot({ encounterSeq: 2, stableUserPrefix: 'ADOPTED.' }) });

    const agent = await resolve(2);

    expect(resolver.resolveForSession).not.toHaveBeenCalled();
    expect(agent.stableUserPrefix).toBe('ADOPTED.');
  });

  it('does not re-pin the durable lineage of an earlier encounter', async () => {
    const durableRow = {
      encounterSeq: 1,
      metaData: {
        agent: {
          agentId: 'agent-new-visit',
          agentName: 'New visit',
          promptTemplateId: 'tmpl-new',
          promptVersionNumber: 3,
          resolvedFrom: 'agent',
          frozenAt: 'x',
        },
      },
    };
    const { resolve, resolver } = build({ durableRow });

    const agent = await resolve(2);

    expect(resolver.rehydrateFromLineage).not.toHaveBeenCalled();
    expect(agent.stableUserPrefix).toBe('REVISIT BODY.');
  });

  it('re-pins the durable lineage of the same encounter', async () => {
    const durableRow = {
      encounterSeq: 2,
      metaData: {
        agent: {
          agentId: 'agent-revisit',
          agentName: 'Revisit',
          promptTemplateId: 'tmpl-revisit',
          promptVersionNumber: 3,
          resolvedFrom: 'agent',
          frozenAt: 'x',
        },
      },
    };
    const { resolve, resolver } = build({ durableRow });

    await resolve(2);

    expect(resolver.rehydrateFromLineage).toHaveBeenCalledTimes(1);
    expect(resolver.resolveForSession).not.toHaveBeenCalled();
  });

  it('stamps the mirrored snapshot with its encounter', async () => {
    const { resolve, cache } = build({});

    await resolve(2);

    const write = cache.setex.mock.calls.find(([key]) => String(key).endsWith(':agent'));
    expect(JSON.parse(String(write![2])).encounterSeq).toBe(2);
  });
});
