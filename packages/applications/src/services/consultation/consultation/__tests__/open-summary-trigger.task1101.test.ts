/**
 * TASK-1101 T3 (AC-3, AC-13) — `open` stamps the effective summary trigger ONCE, when it creates
 * the consultation: `metadata.summaryTrigger = { mode, source, resolvedAt }`, resolved for the
 * consultation's EFFECTIVE department. A re-open returns the row untouched (no re-resolve). The
 * response exposes `summaryTrigger: { mode, source }`, and a row with no stamp maps to `null`.
 */
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIT_TYPE_SERVICE } from '../../visit-type';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { ConsultationDtoMapper } from '../consultation.dto.mapper';
import { ConsultationService } from '../consultation.service';
import { encounterServiceDouble, lifecycleDouble } from './consultation-service.fixture';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...(actual as Record<string, unknown>),
    ConsultationFactory: {
      CreateNewVisit: vi.fn((data) => ({ ...data, id: 'new-consultation-id', version: 1, createdAt: new Date(), updatedAt: new Date() })),
      CreateRevisit: vi.fn((data) => ({ ...data, id: 'new-revisit-id', version: 1, createdAt: new Date(), updatedAt: new Date() })),
    },
  };
});

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';
const DEPT = 'dept-cardio';

/* eslint-disable @typescript-eslint/no-explicit-any */
function row(overrides: Record<string, unknown> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id: 'c-existing',
    tenantId: TENANT,
    patientId: 'p-1',
    doctorId: DOCTOR,
    appointmentDate: new Date('2026-11-01'),
    departmentId: DEPT,
    parentConsultationId: null,
    metadata: null,
    externalRef: null,
    status: ConsultationStatus.OPEN,
    processing: ConsultationProcessing.IDLE,
    currentEncounterSeq: 1,
    lastActivityAt: new Date('2026-11-01T08:00:00Z'),
    degradedReasons: [],
    createdAt: new Date('2026-11-01T08:00:00Z'),
    updatedAt: new Date('2026-11-01T08:00:00Z'),
    createdBy: DOCTOR,
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    version: 2,
    ...overrides,
  } as any);
}

function makeMocks() {
  const consultationRepository = {
    findOpenByKey: vi.fn().mockResolvedValue(null),
    findLatestClosedByKey: vi.fn().mockResolvedValue(null),
    findById: vi.fn().mockResolvedValue(null),
    findWithRelations: vi.fn().mockResolvedValue(null),
    create: vi.fn(async (entity: unknown) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
  };
  return {
    consultationRepository,
    departmentRepository: { findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT })), findAllByTenant: vi.fn().mockResolvedValue([]) },
    effectiveDepartments: {
      resolve: vi.fn(async (_t: string, _d: string, requested: string | null) => ({ id: requested ?? DEPT, source: 'request' })),
    },
    summaryTrigger: summaryTriggerStub('auto_on_stop', 'department'),
  };
}

function makeService(m: ReturnType<typeof makeMocks>) {
  return new ConsultationService(
    m.consultationRepository as never,
    m.departmentRepository as never,
    { findFirst: vi.fn().mockResolvedValue({ id: 'ura-1', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED }) } as never,
    { findFirst: vi.fn().mockResolvedValue({ id: 'ud-1', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED }) } as never,
    { findFirst: vi.fn().mockResolvedValue({ id: DOCTOR, isServiceAccount: false }) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR } : null)), set: vi.fn() } as never,
    encounterServiceDouble(m.consultationRepository as never) as never,
    lifecycleDouble() as never,
    undefined, // entitlements
    undefined, // tenantSettings
    undefined, // workflowDispatchService
    undefined, // consentGrantService
    undefined, // workflowDefinitionRepository
    undefined, // policyEngine
    undefined, // contextSchemaService
    undefined, // userIdentityService
    DEFAULT_VISIT_TYPE_SERVICE,
    undefined, // contextService
    m.effectiveDepartments as never,
    m.summaryTrigger,
  );
}

const created = (m: ReturnType<typeof makeMocks>) => m.consultationRepository.create.mock.calls[0][0] as { metadata: Record<string, unknown> };

describe('TASK-1101 T3 — the summary trigger is stamped at open', () => {
  let m: ReturnType<typeof makeMocks>;
  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  it('a new consultation stamps { mode, source, resolvedAt } resolved for its effective department', async () => {
    const response = await makeService(m).getOrCreate({ patientId: 'p-1', departmentId: DEPT } as never, DOCTOR);

    expect(m.summaryTrigger.resolve).toHaveBeenCalledWith({ tenantId: TENANT, departmentId: DEPT });
    expect(created(m).metadata.summaryTrigger).toEqual({ mode: 'auto_on_stop', source: 'department', resolvedAt: expect.any(String) });
    expect(response.summaryTrigger).toEqual({ mode: 'auto_on_stop', source: 'department' });
  });

  it('a client-supplied summaryTrigger in metadata is overwritten by the resolved stamp', async () => {
    await makeService(m).getOrCreate(
      { patientId: 'p-1', departmentId: DEPT, metadata: { summaryTrigger: { mode: 'manual', source: 'system' }, clientKey: 'kept' } } as never,
      DOCTOR,
    );
    expect(created(m).metadata.summaryTrigger).toMatchObject({ mode: 'auto_on_stop', source: 'department' });
    expect(created(m).metadata.clientKey).toBe('kept');
  });

  it('AC-13 — with no tenant or department value the stamp is { manual, system }', async () => {
    m.summaryTrigger = summaryTriggerStub('manual', 'system');
    const response = await makeService(m).getOrCreate({ patientId: 'p-1', departmentId: DEPT } as never, DOCTOR);
    expect(created(m).metadata.summaryTrigger).toMatchObject({ mode: 'manual', source: 'system' });
    expect(response.summaryTrigger).toEqual({ mode: 'manual', source: 'system' });
  });

  it('a re-open returns the existing row untouched — no re-resolve, no write', async () => {
    const existing = row({ metadata: { summaryTrigger: { mode: 'manual', source: 'system', resolvedAt: '2026-11-01T08:00:00.000Z' } } });
    m.consultationRepository.findOpenByKey.mockResolvedValue(existing);
    m.consultationRepository.findWithRelations.mockResolvedValue(existing);
    m.consultationRepository.findById.mockResolvedValue(existing);

    const response = await makeService(m).getOrCreate({ patientId: 'p-1', departmentId: DEPT } as never, DOCTOR);

    expect(m.summaryTrigger.resolve).not.toHaveBeenCalled();
    expect(m.consultationRepository.create).not.toHaveBeenCalled();
    expect(response.summaryTrigger).toEqual({ mode: 'manual', source: 'system' });
  });
});

describe('TASK-1101 T3 — ConsultationResponse.summaryTrigger', () => {
  it('maps the stamp to { mode, source }', () => {
    const response = ConsultationDtoMapper.toResponse(
      row({ metadata: { summaryTrigger: { mode: 'auto_on_stop', source: 'tenant', resolvedAt: 'x' } } }),
    );
    expect(response.summaryTrigger).toEqual({ mode: 'auto_on_stop', source: 'tenant' });
  });

  it('an unstamped row (opened before TASK-1101) maps to null — it resolves live at decision time', () => {
    expect(ConsultationDtoMapper.toResponse(row()).summaryTrigger).toBeNull();
  });
});
