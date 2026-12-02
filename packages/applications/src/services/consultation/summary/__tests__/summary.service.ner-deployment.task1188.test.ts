/**
 * TASK-1188 (Phase 2 leftover, lane 3d-ledger) — the clinical `ner.extract` row states the deployment of
 * the model that SERVED it.
 *
 * `SummaryService.extractEntities` stamped every NER row `SELF_HOSTED`, whatever the elected `nlp.ner`
 * row said; the `/text-analyses` routes already take it from `AiModel.deploymentKind` (J6). The
 * selection now carries `deploymentKind`, and a row that states none keeps `SELF_HOSTED` (the
 * platform's in-process weights), so every existing fixture reads as before.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AiDeploymentKind } from '@arcaai/domains';

import { SummaryService } from '../summary.service';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    NamedEntityFactory: { CreateNamedEntity: vi.fn((data) => ({ id: 'temp-id', ...data })) },
  };
});

const createMockClsService = () => ({
  get: vi.fn().mockImplementation((key: string) => {
    if (key === 'tenantId') return 'tenant-1';
    if (key === 'user') return { id: 'user-1' };
    return null;
  }),
  set: vi.fn(),
  run: vi.fn((callback: () => unknown) => callback()),
});

const createMockContextItem = () => ({
  id: 'ctx-item-123',
  tenantId: 'tenant-1',
  consultationId: 'consultation-1',
  type: 'TRANSCRIPT',
  content: 'Patient with Type 2 Diabetes.',
  isSummary: false,
  toObject: vi.fn().mockReturnValue({}),
  changes: {},
});

describe('SummaryService.extractEntities — ner.extract deployment (TASK-1188)', () => {
  let usageLedger: { recordUsage: ReturnType<typeof vi.fn> };
  let mockHttpService: { axiosRef: { post: ReturnType<typeof vi.fn> } };

  const buildService = (model: Record<string, unknown>): SummaryService =>
    new SummaryService(
      { findById: vi.fn().mockResolvedValue(createMockContextItem()) } as never,
      { findById: vi.fn(), update: vi.fn(), updateWithVersion: vi.fn() } as never,
      { create: vi.fn(), findByContextItem: vi.fn().mockResolvedValue(null), encryptFieldsIntoEntity: vi.fn() } as never,
      { create: vi.fn().mockResolvedValue({ id: 'entity-1' }) } as never,
      mockHttpService as never,
      { get: vi.fn().mockImplementation((key: string) => (key === 'NLP_URL' ? 'http://localhost:8864' : undefined)) } as never,
      { emit: vi.fn() } as never,
      createMockClsService() as never,
      { create: vi.fn() } as never,
      { assemble: vi.fn() } as never,
      undefined, // secretsService
      undefined, // userProfileRepository
      undefined, // harnessAuditService
      undefined, // harnessGatewayService
      undefined, // harnessPolicyService
      undefined, // configResolver
      undefined, // entitlements
      undefined, // trajectoryService
      { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model }) } as never, // routingPolicies
      undefined, // transcriptSegmentRepository
      usageLedger as never, // usageLedger
      undefined, // unitOfWork
      undefined, // billing
      undefined, // aiModelRepository
      undefined, // noteGenerationService
      { redact: vi.fn(async (text: string) => text) } as never, // phiRedactor
    );

  beforeEach(() => {
    vi.clearAllMocks();
    usageLedger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o-1'], events: 2 }) };
    mockHttpService = { axiosRef: { post: vi.fn().mockResolvedValue({ data: { entities: [] } }) } };
  });

  it('stamps the elected row’s deploymentKind on the ner.extract row', async () => {
    await buildService({ sourceUri: 'org/medical-ner', deploymentKind: AiDeploymentKind.CLOUD }).extractEntities('ctx-item-123');

    const [input] = usageLedger.recordUsage.mock.calls[0];
    expect(input.common).toMatchObject({ operation: 'ner.extract', deployment: AiDeploymentKind.CLOUD });
  });

  it('keeps SELF_HOSTED for a row that states no deploymentKind', async () => {
    await buildService({ sourceUri: 'blaze999/Medical-NER' }).extractEntities('ctx-item-123');

    const [input] = usageLedger.recordUsage.mock.calls[0];
    expect(input.common.deployment).toBe(AiDeploymentKind.SELF_HOSTED);
  });

  it('records the gateway ↔ nlp hop bytes on the ner.extract row (TASK-1188 H1: the in-process engine calls nothing)', async () => {
    await buildService({ sourceUri: 'blaze999/Medical-NER' }).extractEntities('ctx-item-123');

    const sent = mockHttpService.axiosRef.post.mock.calls[0][1];
    const [input] = usageLedger.recordUsage.mock.calls[0];
    expect(input.units).toEqual(
      expect.arrayContaining([
        { unit: 'EGRESS_BYTE', quantity: String(Buffer.byteLength(JSON.stringify(sent))), attributesJson: { byteSource: 'app' } },
        { unit: 'INGRESS_BYTE', quantity: String(Buffer.byteLength(JSON.stringify({ entities: [] }))), attributesJson: { byteSource: 'app' } },
      ]),
    );
  });
});
