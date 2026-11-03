/**
 * TASK-1143 F1 — every terminal outcome stamped on the governing marker reaches the tenant stream, so
 * the live monitor can move the row without a re-read. A stamp that did not happen sends no frame.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CONSULTATION = '01a08a8d-651c-0000-0000-000000000001';
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af99e898';
const AT = new Date('2026-11-04T10:00:00.000Z');

function consultationFixture(overrides: Record<string, unknown>): ConsultationEntity {
  return new ConsultationEntity({
    id: CONSULTATION,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-09-10'),
    metadata: null,
    degradedReasons: [],
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-09-10'),
    updatedAt: new Date('2026-09-10'),
    createdBy: 'user-1',
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    version: 4,
    ...overrides,
  } as never);
}

function build(consultation: ConsultationEntity, options: { updateFails?: boolean } = {}) {
  const contextItemRepository = { findByType: vi.fn(async (_id: string, _type: ContextItemType) => []) };
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(true) };
  const consultationRepository = {
    findById: vi.fn().mockResolvedValue(consultation),
    updateWithVersion: options.updateFails
      ? vi.fn().mockRejectedValue(new Error('version conflict'))
      : vi.fn().mockImplementation(async (_id: string, entity: unknown) => entity),
  };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn((...args: unknown[]) => (args.length === 1 ? (args[0] as () => unknown) : (args[1] as () => unknown))()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
  const liveEvents = { publishGoverningRun: vi.fn().mockResolvedValue(undefined) };

  const service = new HarnessInternalService(
    contextItemRepository as never,
    consultationRepository as never,
    undefined as never, // namedEntityRepository
    undefined as never, // summaryMetaRepository
    undefined as never, // promptAssemblyService
    undefined as never, // promptTemplateRepository
    undefined as never, // harnessAuditService
    cls as never,
    undefined, // jobService
    undefined, // highlightRepository
    undefined, // assuranceService
    undefined, // configResolver
    undefined, // contextItemVersionRepository
    undefined, // secretsService
    undefined, // redisCache
    undefined, // transcriptSegmentRepository
    undefined, // harnessPolicyService
    undefined, // mcpServerRepository
    undefined, // usageLedgerService
    undefined, // notificationService
    undefined, // providerConnectionService
    undefined, // visitTypes
    undefined, // aiModelRepository
    undefined, // progressService
    { emit: vi.fn() } as never,
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate as never,
    undefined, // noteComposer
    undefined, // guardrailNotices
    undefined, // transcriptionJobs
    undefined, // expectedNoteTemplates
    undefined, // userRepository
    undefined, // writingStyles
    undefined, // summaryTrigger
    liveEvents as never,
  );
  return { service, liveEvents };
}

const governed = (over: Record<string, unknown> = {}) => ({
  governingEngine: { engine: 'tenant-workflow', workflowRunId: RUN_ID, workflowDefinitionSlug: 'wf', ...over },
});
const frame = (governingRunStatus: string) => ({ tenantId: TENANT, consultationId: CONSULTATION, governingRunStatus, at: AT.toISOString() });

describe('the terminal stamp reaches the tenant stream', () => {
  it.each([ConsultationStatus.OPEN, ConsultationStatus.RECORDING, ConsultationStatus.PAUSED])(
    'a failed run on a %s consultation, which stamps the marker and nothing else',
    async (status) => {
      const { service, liveEvents } = build(consultationFixture({ status, metadata: governed() }));
      await service.failGovernedRun(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', reason: 'OUTPUT_INVALID', at: AT });
      expect(liveEvents.publishGoverningRun.mock.calls).toEqual([[frame('FAILED')]]);
    },
  );

  it('a failed run on a STOPPED consultation', async () => {
    const consultation = consultationFixture({
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.RUNNING,
      metadata: governed(),
    });
    const { service, liveEvents } = build(consultation);
    await service.failGovernedRun(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', reason: 'OUTPUT_INVALID', at: AT });
    expect(liveEvents.publishGoverningRun.mock.calls).toEqual([[frame('FAILED')]]);
  });

  it('a timed-out run reports what the marker says, which is FAILED', async () => {
    const { service, liveEvents } = build(consultationFixture({ status: ConsultationStatus.RECORDING, metadata: governed() }));
    await service.failGovernedRun(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'TIMED_OUT', at: AT });
    expect(liveEvents.publishGoverningRun.mock.calls).toEqual([[frame('FAILED')]]);
  });

  it('a completed run', async () => {
    const { service, liveEvents } = build(consultationFixture({ status: ConsultationStatus.STOPPED, metadata: governed() }));
    await service.recordGovernedRunCompleted(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, degraded: false, at: AT });
    expect(liveEvents.publishGoverningRun.mock.calls).toEqual([[frame('COMPLETED')]]);
  });

  it.each(['CANCELED', 'TIMED_OUT', 'FAILED'] as const)('a marker-only %s outcome', async (status) => {
    const { service, liveEvents } = build(consultationFixture({ status: ConsultationStatus.APPROVED, metadata: governed() }));
    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status, at: AT });
    expect(liveEvents.publishGoverningRun.mock.calls).toEqual([[frame(status)]]);
  });
});

describe('no stamp, no frame', () => {
  it('a superseded run never reports over its replacement', async () => {
    const other = '01a08a8d-65fb-742b-824e-1c94af99e000';
    const consultation = consultationFixture({ status: ConsultationStatus.STOPPED, metadata: governed({ workflowRunId: other }) });
    const { service, liveEvents } = build(consultation);
    await service.recordGovernedRunCompleted(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, degraded: false, at: AT });
    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', at: AT });
    expect(liveEvents.publishGoverningRun).not.toHaveBeenCalled();
  });

  it('a redelivered outcome sends nothing new', async () => {
    const consultation = consultationFixture({ status: ConsultationStatus.RECORDING, metadata: governed({ runStatus: 'FAILED' }) });
    const { service, liveEvents } = build(consultation);
    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', at: AT });
    await service.failGovernedRun(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', at: AT });
    expect(liveEvents.publishGoverningRun).not.toHaveBeenCalled();
  });

  it('a stamp that lost a version conflict sends nothing', async () => {
    const { service, liveEvents } = build(consultationFixture({ status: ConsultationStatus.STOPPED, metadata: governed() }), { updateFails: true });
    await service.recordGovernedRunCompleted(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, degraded: false, at: AT });
    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', at: AT });
    expect(liveEvents.publishGoverningRun).not.toHaveBeenCalled();
  });

  it('a consultation no tenant workflow governs', async () => {
    const { service, liveEvents } = build(consultationFixture({ status: ConsultationStatus.RECORDING, metadata: null }));
    await service.failGovernedRun(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED', at: AT });
    expect(liveEvents.publishGoverningRun).not.toHaveBeenCalled();
  });
});
