/**
 * TASK-1068 — every terminal outcome of the governing run reaches the marker, whatever the
 * consultation's status. `failGovernedRun` deliberately leaves an APPROVED or closed consultation's
 * lifecycle alone; the marker-only `recordGovernedRunEnded` is what keeps such a consultation from
 * reporting a finished run as RUNNING forever (and a CANCELED run had no stamp at all).
 */
import { describe, it, expect, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CONSULTATION = '01a08a8d-651c-0000-0000-000000000001';
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af99e898';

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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

function build(consultation: ConsultationEntity | null, opts: { ownDrafts?: Array<Record<string, unknown>> } = {}) {
  // `failGovernedRun` asks whether the harness already wrote this consultation's note.
  const contextItemRepository = {
    findByType: vi.fn(async (_cid: string, type: ContextItemType) => (type === ContextItemType.RAW_SUMMARY ? (opts.ownDrafts ?? []) : [])),
  };
  // The processing axis moves through the lifecycle gate (no status write, no `_version` bump).
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(true) };
  const consultationRepository = {
    findById: vi.fn().mockResolvedValue(consultation),
    updateWithVersion: vi.fn().mockImplementation(async (_id: string, entity: unknown) => entity),
  };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn((...args: unknown[]) => (args.length === 1 ? (args[0] as () => unknown) : (args[1] as () => unknown))()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
  const progressService = { reportProgress: vi.fn().mockResolvedValue({ ok: true }) };
  const eventEmitter = { emit: vi.fn() };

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
    progressService as never,
    eventEmitter as never,
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate as never,
  );

  return { service, consultationRepository, progressService, eventEmitter, cls, lifecycleGate };
}

const GOVERNED = { governingEngine: { engine: 'tenant-workflow', workflowRunId: RUN_ID, workflowDefinitionSlug: 'wf' } };

function stampedMarker(updateWithVersion: ReturnType<typeof vi.fn>): Record<string, unknown> | undefined {
  const entity = updateWithVersion.mock.calls.at(-1)?.[1] as { metadata?: { governingEngine?: Record<string, unknown> } } | undefined;
  return entity?.metadata?.governingEngine;
}

describe('recordGovernedRunEnded stamps the marker only (TASK-1068)', () => {
  it.each([ConsultationStatus.APPROVED, ConsultationStatus.CLOSED_COMPLETE, ConsultationStatus.CLOSED_INCOMPLETE])(
    'a FAILED run on a %s consultation reads FAILED, and nothing else moves',
    async (status) => {
      const consultation = consultationFixture({ status, processing: ConsultationProcessing.IDLE, metadata: GOVERNED });
      const { service, consultationRepository, lifecycleGate, eventEmitter } = build(consultation);

      await service.recordGovernedRunEnded(CONSULTATION, {
        tenantId: TENANT,
        runId: RUN_ID,
        status: 'FAILED',
        reason: 'OUTPUT_INVALID',
        at: new Date('2026-10-14T10:00:00Z'),
      });

      expect(stampedMarker(consultationRepository.updateWithVersion)).toEqual(
        expect.objectContaining({
          workflowRunId: RUN_ID,
          runStatus: 'FAILED',
          terminalReason: 'OUTPUT_INVALID',
          endedAt: '2026-10-14T10:00:00.000Z',
        }),
      );
      expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    },
  );

  it('a CANCELED run is stamped CANCELED', async () => {
    const consultation = consultationFixture({ status: ConsultationStatus.CLOSED_INCOMPLETE, metadata: GOVERNED });
    const { service, consultationRepository } = build(consultation);

    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'CANCELED' });

    expect(stampedMarker(consultationRepository.updateWithVersion)).toEqual(expect.objectContaining({ runStatus: 'CANCELED' }));
  });

  it('writes nothing when the marker already carries that outcome (idempotent, no version bump)', async () => {
    const consultation = consultationFixture({
      status: ConsultationStatus.STOPPED,
      metadata: { governingEngine: { ...GOVERNED.governingEngine, runStatus: 'FAILED' } },
    });
    const { service, consultationRepository } = build(consultation);

    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED' });

    expect(consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a superseded run never stamps the run that replaced it', async () => {
    const consultation = consultationFixture({ status: ConsultationStatus.CLOSED_INCOMPLETE, metadata: GOVERNED });
    const { service, consultationRepository } = build(consultation);

    await service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: 'another-run', status: 'FAILED' });

    expect(consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('an ungoverned or foreign consultation gains nothing, and nothing throws', async () => {
    const plain = build(consultationFixture({ status: ConsultationStatus.CLOSED_INCOMPLETE, metadata: null }));
    await plain.service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED' });
    expect(plain.consultationRepository.updateWithVersion).not.toHaveBeenCalled();

    const foreign = build(consultationFixture({ tenantId: 'other-tenant', metadata: GOVERNED }));
    await expect(
      foreign.service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED' }),
    ).resolves.toBeUndefined();
    expect(foreign.consultationRepository.updateWithVersion).not.toHaveBeenCalled();

    const broken = build(consultationFixture({ status: ConsultationStatus.STOPPED, metadata: GOVERNED }));
    broken.consultationRepository.updateWithVersion.mockRejectedValue(new Error('conflict'));
    await expect(broken.service.recordGovernedRunEnded(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, status: 'FAILED' })).resolves.toBeUndefined();
  });
});
