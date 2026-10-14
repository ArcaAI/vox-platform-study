/**
 * TASK-1068 — the watcher's writer for `waitingOn` on the governing marker: set while the run is
 * parked (a guardrail hold), cleared when it moves on. Marker only, guarded like every other stamp.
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
const AT = new Date('2026-10-14T10:00:00.000Z');

function stampedMarker(updateWithVersion: ReturnType<typeof vi.fn>): Record<string, unknown> | undefined {
  const entity = updateWithVersion.mock.calls.at(-1)?.[1] as { metadata?: { governingEngine?: Record<string, unknown> } } | undefined;
  return entity?.metadata?.governingEngine;
}

describe('recordGovernedRunWaiting (TASK-1068)', () => {
  it('sets waitingOn + waitingSince on the run this marker names', async () => {
    const consultation = consultationFixture({ status: ConsultationStatus.PAUSED, metadata: GOVERNED });
    const { service, consultationRepository, lifecycleGate } = build(consultation);

    await service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: 'GUARDRAIL_HOLD', at: AT });

    expect(stampedMarker(consultationRepository.updateWithVersion)).toEqual(
      expect.objectContaining({ workflowRunId: RUN_ID, waitingOn: 'GUARDRAIL_HOLD', waitingSince: AT.toISOString() }),
    );
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
  });

  it('clears it', async () => {
    const consultation = consultationFixture({
      status: ConsultationStatus.PAUSED,
      metadata: { governingEngine: { ...GOVERNED.governingEngine, waitingOn: 'GUARDRAIL_HOLD', waitingSince: AT.toISOString() } },
    });
    const { service, consultationRepository } = build(consultation);

    await service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: null });

    const marker = stampedMarker(consultationRepository.updateWithVersion)!;
    expect(marker).not.toHaveProperty('waitingOn');
    expect(marker).not.toHaveProperty('waitingSince');
  });

  it('writes nothing when nothing changes, for another run, or for a run already ended', async () => {
    const same = build(
      consultationFixture({
        metadata: { governingEngine: { ...GOVERNED.governingEngine, waitingOn: 'GUARDRAIL_HOLD', waitingSince: AT.toISOString() } },
      }),
    );
    await same.service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: 'GUARDRAIL_HOLD', at: new Date() });
    expect(same.consultationRepository.updateWithVersion).not.toHaveBeenCalled();

    const idle = build(consultationFixture({ metadata: GOVERNED }));
    await idle.service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: null });
    expect(idle.consultationRepository.updateWithVersion).not.toHaveBeenCalled();

    const other = build(consultationFixture({ metadata: GOVERNED }));
    await other.service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: 'another-run', waitingOn: 'GUARDRAIL_HOLD' });
    expect(other.consultationRepository.updateWithVersion).not.toHaveBeenCalled();

    const ended = build(consultationFixture({ metadata: { governingEngine: { ...GOVERNED.governingEngine, runStatus: 'COMPLETED' } } }));
    await ended.service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: 'GUARDRAIL_HOLD' });
    expect(ended.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    const broken = build(consultationFixture({ metadata: GOVERNED }));
    broken.consultationRepository.updateWithVersion.mockRejectedValue(new Error('conflict'));
    await expect(
      broken.service.recordGovernedRunWaiting(CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: 'GUARDRAIL_HOLD' }),
    ).resolves.toBeUndefined();
  });
});
