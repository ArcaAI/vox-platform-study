/**
 * TASK-1188 (scope addition, lane 3d-ledger) — `/text-analyses/{topic,intent}` tell nlp WHERE the
 * delegated generation runs. `apps/nlp` (lane 3d-py) now accepts `text_deployment_kind` beside
 * `text_provider` / `text_model` and forwards it to text as `provider_locality`; absent, text fails
 * closed to cloud (pseudonymized). The gateway injects the elected row's `AiModel.deploymentKind`,
 * the same value the `/entities` and `/diagnosis` rows already stamp (J6); a row stating none sends none.
 */
import { AiDeploymentKind, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { AiInferenceController } from '../ai-inference.controller';

const election = (provider: string | null, wireModelId: string | null, deploymentKind?: AiDeploymentKind) => ({
  tenantId: SYSTEM_TENANT_ID,
  taskKey: 'nlp.topic',
  source: 'system' as const,
  policy: null,
  model: {
    slug: 'lms-gemma-4-e2b-it-qat',
    provider,
    sourceUri: 'gemma-4-e2b-it-qat',
    wireModelId,
    bucketPrefix: null,
    metaData: null,
    ...(deploymentKind ? { deploymentKind } : {}),
  },
});

/** The connection entry the shared resolver returns for the SELECTED provider (tenant → SYSTEM). */
const CONNECTION = { api_key: 'keyless-local', base_url: 'http://localhost:1234/v1', funding: 'platform' };

function build(
  resolveDefault: ReturnType<typeof vi.fn>,
  overrides: Record<string, unknown> = { 'lm-studio': CONNECTION, 'azure-openai': CONNECTION },
) {
  const client = { classifyTopic: vi.fn(async () => ({})), classifyIntent: vi.fn(async () => ({})) };
  const providerConnections = { resolveTenantCloudOverrides: vi.fn(async () => ({ overrides })) };
  const controller = new AiInferenceController(
    client as never,
    { openPlatformTaskGate: vi.fn(async () => ({ check: vi.fn(async () => ({ available: true })) })), resolveDefault } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : undefined)) } as never,
    undefined as never,
    { getRow: vi.fn(async () => ({ instructionsJson: ['billing', 'clinical'] })) } as never,
    undefined as never,
    providerConnections as never,
  );
  return { controller, client, providerConnections };
}

describe.each([
  ['classifyTopic', 'nlp.topic'],
  ['classifyIntent', 'nlp.intent'],
] as const)('%s — text_deployment_kind (TASK-1188)', (method, _taskKey) => {
  it('injects the elected row’s deploymentKind beside the selection', async () => {
    const { controller, client } = build(vi.fn(async () => election('lm-studio', 'gemma-4-e2b-it-qat', AiDeploymentKind.SELF_HOSTED)));
    await controller[method]({ text: 'hello' } as never);
    expect(client[method]).toHaveBeenCalledWith(
      expect.objectContaining({ text_provider: 'lm-studio', text_model: 'gemma-4-e2b-it-qat', text_deployment_kind: AiDeploymentKind.SELF_HOSTED }),
    );
  });

  it('sends none when the row states none (text then fails closed to cloud)', async () => {
    const { controller, client } = build(vi.fn(async () => election('lm-studio', 'gemma-4-e2b-it-qat')));
    await controller[method]({ text: 'hello' } as never);
    const [body] = (client[method] as ReturnType<typeof vi.fn>).mock.calls[0] as [Record<string, unknown>];
    expect(body).not.toHaveProperty('text_deployment_kind');
  });
});
