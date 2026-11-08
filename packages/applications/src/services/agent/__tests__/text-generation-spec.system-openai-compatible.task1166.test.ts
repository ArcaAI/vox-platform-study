/**
 * TASK-1166 — the W1-P2 Python contract, at the spec builder: a candidate served by a model registered
 * off a SYSTEM `openai-compatible` connection reaches `apps/text` (1) stamped `local` from the row's
 * `deploymentKind = SELF_HOSTED`, (2) with its entry funded `platform`, (3) with an `api_key` (the
 * `not-needed` stand-in when the endpoint has no auth). Missing any of the three, Python refuses the
 * call or pseudonymizes it.
 */
import { describe, expect, it } from 'vitest';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { providerOverridesBody, toTextCandidate } from '../text-generation-spec';
import { stampProviderLocality } from '../../text-request/provider-locality';

const SYSTEM = '00000000-0000-0000-0000-000000000000';

const agent = {
  slug: 'note-writer',
  agentVersionId: 'ver-1',
  versionNumber: 1,
  tenantId: 'tenant-aaa',
  source: 'tenant',
  models: [],
  compiledConfig: { task: 'TEXT_GENERATION', service: 'llm', parameters: {} },
} as unknown as ResolvedAgent;

const model = {
  role: 'primary',
  slug: 'llama-pool-llama-3-1-8b',
  provider: 'openai-compatible',
  wireModelId: 'llama-3.1-8b',
  tenantId: SYSTEM,
  deploymentKind: 'SELF_HOSTED',
  sourceConnectionId: 'conn-pool',
} as unknown as ResolvedAgentModel;

/** The entry `ProviderCredentialResolver` returns for that SYSTEM row (`toOverrideEntry`). */
const override = {
  provider: 'openai-compatible',
  api_key: 'not-needed',
  funding: 'platform',
  base_url: 'http://llama-pool.hope.svc.cluster.local:8080/v1',
  connection_id: 'conn-pool',
  connection_slug: 'llama-pool',
} as const;

describe('TASK-1166 — a SYSTEM openai-compatible candidate on the wire', () => {
  const candidate = toTextCandidate(agent, model, 'primary', { fundingTier: 'platform', providerOverride: override as never })!;

  it('keeps the row’s deployment kind and the whole SYSTEM entry (no field dropped)', () => {
    expect(candidate).toMatchObject({ provider: 'openai-compatible', model: 'llama-3.1-8b', deploymentKind: 'SELF_HOSTED', fundingTier: 'platform' });
    expect(candidate.providerOverride).toEqual(override);
  });

  it('the /generate body is stamped local and carries funding platform and the api_key stand-in', () => {
    const body = stampProviderLocality(
      { provider: candidate.provider, model: candidate.model, ...providerOverridesBody(candidate) },
      { deploymentKind: candidate.deploymentKind ?? null },
    ) as Record<string, any>;
    expect(body.provider_locality).toEqual({ 'openai-compatible': 'local' });
    expect(body.provider_overrides['openai-compatible']).toMatchObject({ funding: 'platform', api_key: 'not-needed', base_url: override.base_url });
  });

  it('without the SELF_HOSTED stamp the same provider is not called local (the fail-safe Python relies on)', () => {
    const body = stampProviderLocality({ provider: 'openai-compatible' }, { deploymentKind: null }) as Record<string, unknown>;
    expect(body.provider_locality).toBeUndefined();
  });
});
