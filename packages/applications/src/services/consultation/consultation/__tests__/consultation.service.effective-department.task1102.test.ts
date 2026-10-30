/**
 * TASK-1102 T6 — the effective department at open and the OPEN-only department change.
 *
 * Open (AC-10, OD-11): the requested department (`departmentId`, or the context-schema
 * department marker) goes through `IEffectiveDepartmentService` — its 400s propagate before any
 * write — and the answer is WRITTEN into `Consultation.departmentId` with `departmentSource`
 * stamped. The governing workflow is chosen for THAT department (OD-12) and its tier recorded.
 *
 * Update (D-W0-2 a′): a department change is allowed only while the consultation is OPEN; it
 * re-checks membership, re-chooses the workflow and re-stamps the source. Otherwise 409
 * `DEPARTMENT_FIXED_AT_OPEN`.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConsultationEntity, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISIT_TYPE_SERVICE } from '../../visit-type';
import { PersonalizationErrorCode, readDepartmentSource } from '../../../personalization/contracts';
import { readWorkflowTier } from '../../workflow-dispatch/workflow-tier-marker';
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
const SURGERY = 'dept-surgery';
const DEFAULT_DEPT = 'dept-general';
const GEN_CODE_DEPT = '70000000-0000-0000-0001-000000000001';

/* eslint-disable @typescript-eslint/no-explicit-any */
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
    departmentRepository: {
      findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT })),
      findByCode: vi.fn(async (_t: string, code: string) => (code === 'GEN' ? { id: GEN_CODE_DEPT, tenantId: TENANT, code } : null)),
      findAllByTenant: vi.fn().mockResolvedValue([]),
    },
    userRoleAssignmentRepository: {
      findFirst: vi.fn().mockResolvedValue({ id: 'ura-1', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED }),
    },
    userDepartmentRepository: { findFirst: vi.fn().mockResolvedValue({ id: 'ud-1', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED }) },
    userRepository: { findFirst: vi.fn().mockResolvedValue({ id: DOCTOR, isServiceAccount: false }) },
    eventEmitter: { emit: vi.fn() },
    clsService: { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR } : null)), set: vi.fn() },
    workflowDispatchService: {
      assertSelectableForConsultation: vi.fn().mockResolvedValue(undefined),
      chooseGoverningWorkflow: vi.fn(async (input: { departmentId?: string | null; workflowDefinitionSlug?: string | null }) => ({
        workflowDefinitionSlug: input.workflowDefinitionSlug ?? (input.departmentId ? 'dept-default-wf' : 'tenant-default-wf'),
        workflowTier: input.workflowDefinitionSlug ? 'explicit-department' : input.departmentId ? 'department' : 'tenant',
      })),
      dispatchForConsultation: vi
        .fn()
        .mockResolvedValue({ dispatched: false, source: 'platform-default', workflowDefinitionSlug: null, runId: null }),
      redispatchForDepartmentChange: vi
        .fn()
        .mockResolvedValue({ dispatched: true, source: 'department', workflowDefinitionSlug: 'dept-default-wf', runId: 'run-2' }),
    },
    effectiveDepartments: {
      resolve: vi.fn(async (_t: string, _d: string, requested: string | null) =>
        requested ? { id: requested, source: 'request' } : { id: DEFAULT_DEPT, source: 'default' },
      ),
    },
    contextSchemaService: undefined as any,
  };
}

function makeService(m: ReturnType<typeof makeMocks>) {
  return new ConsultationService(
    m.consultationRepository as never,
    m.departmentRepository as never,
    m.userRoleAssignmentRepository as never,
    m.userDepartmentRepository as never,
    m.userRepository as never,
    m.eventEmitter as never,
    m.clsService as never,
    encounterServiceDouble(m.consultationRepository as never),
    lifecycleDouble(),
    undefined, // entitlements
    undefined, // tenantSettings
    m.workflowDispatchService as never,
    undefined, // consentGrantService
    undefined, // workflowDefinitionRepository
    undefined, // policyEngine
    m.contextSchemaService as never,
    undefined, // userIdentityService
    DEFAULT_VISIT_TYPE_SERVICE,
    undefined, // contextService
    m.effectiveDepartments as never,
  );
}

const created = (m: ReturnType<typeof makeMocks>) =>
  m.consultationRepository.create.mock.calls[0][0] as { departmentId: string | null; metadata: unknown };

async function codeOf(promise: Promise<unknown>, type: typeof BadRequestException | typeof ConflictException = BadRequestException) {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(type);
  return ((error as BadRequestException).getResponse() as { code?: string }).code;
}

describe('open — the effective department (AC-10)', () => {
  let m: ReturnType<typeof makeMocks>;
  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  it('refuses 400 DEPARTMENT_NOT_ASSIGNED before anything is written', async () => {
    m.effectiveDepartments.resolve = vi.fn().mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED }));
    expect(await codeOf(makeService(m).getOrCreate({ patientId: 'p-1', departmentId: SURGERY } as never, DOCTOR))).toBe(
      PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED,
    );
    expect(m.consultationRepository.create).not.toHaveBeenCalled();
    expect(m.workflowDispatchService.dispatchForConsultation).not.toHaveBeenCalled();
  });

  it('refuses 400 DEPARTMENT_REQUIRED before anything is written', async () => {
    m.effectiveDepartments.resolve = vi.fn().mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_REQUIRED }));
    expect(await codeOf(makeService(m).getOrCreate({ patientId: 'p-1' } as never, DOCTOR))).toBe(PersonalizationErrorCode.DEPARTMENT_REQUIRED);
    expect(m.consultationRepository.create).not.toHaveBeenCalled();
  });

  it('a requested department is checked against the doctor and written with source request', async () => {
    await makeService(m).getOrCreate({ patientId: 'p-1', departmentId: SURGERY } as never, DOCTOR);

    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, SURGERY);
    expect(created(m).departmentId).toBe(SURGERY);
    expect(readDepartmentSource(created(m).metadata)).toBe('request');
  });

  it('no department sent → the doctor’s default is WRITTEN into departmentId (source default) and governs dispatch', async () => {
    await makeService(m).getOrCreate({ patientId: 'p-1' } as never, DOCTOR);

    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, null);
    expect(created(m).departmentId).toBe(DEFAULT_DEPT);
    expect(readDepartmentSource(created(m).metadata)).toBe('default');
    expect(m.workflowDispatchService.dispatchForConsultation).toHaveBeenCalledWith(expect.objectContaining({ departmentId: DEFAULT_DEPT }));
    // The open key is the effective department too, so a later open for it matches this row.
    expect(m.consultationRepository.findOpenByKey).toHaveBeenCalledWith(expect.objectContaining({ departmentId: DEFAULT_DEPT }));
  });

  it('no membership → no department (tenant tier), source none', async () => {
    m.effectiveDepartments.resolve = vi.fn().mockResolvedValue({ id: null, source: 'none' });
    await makeService(m).getOrCreate({ patientId: 'p-1' } as never, DOCTOR);

    expect(created(m).departmentId ?? null).toBeNull();
    expect(readDepartmentSource(created(m).metadata)).toBe('none');
    expect(m.workflowDispatchService.chooseGoverningWorkflow).toHaveBeenCalledWith(expect.objectContaining({ departmentId: null }));
    expect(readWorkflowTier(created(m).metadata)).toBe('tenant');
  });

  it('chooses the workflow for the effective department and records its tier', async () => {
    await makeService(m).getOrCreate({ patientId: 'p-1' } as never, DOCTOR);

    expect(m.workflowDispatchService.chooseGoverningWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, departmentId: DEFAULT_DEPT }),
    );
    expect(readWorkflowTier(created(m).metadata)).toBe('department');
  });

  it('a workflow selection outside the department’s sets is 400 WORKFLOW_NOT_IN_DEPARTMENT, and nothing is written', async () => {
    m.workflowDispatchService.chooseGoverningWorkflow = vi
      .fn()
      .mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT })) as never;
    expect(
      await codeOf(makeService(m).getOrCreate({ patientId: 'p-1', departmentId: SURGERY, workflowDefinitionSlug: 'elsewhere' } as never, DOCTOR)),
    ).toBe(PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT);
    expect(m.workflowDispatchService.assertSelectableForConsultation).toHaveBeenCalledWith(TENANT, 'elsewhere');
    expect(m.consultationRepository.create).not.toHaveBeenCalled();
  });

  it('threads an explicit selection’s tier into dispatch', async () => {
    await makeService(m).getOrCreate({ patientId: 'p-1', departmentId: SURGERY, workflowDefinitionSlug: 'surg-preop' } as never, DOCTOR);
    expect(readWorkflowTier(created(m).metadata)).toBe('explicit-department');
    expect(m.workflowDispatchService.dispatchForConsultation).toHaveBeenCalledWith(
      expect.objectContaining({ workflowDefinitionSlug: 'surg-preop', workflowTier: 'explicit-department', departmentId: SURGERY }),
    );
  });

  it('the context-schema department marker is validated the same way (membership + source request)', async () => {
    m.contextSchemaService = {
      validateContextPayload: vi.fn(async ({ kindKey }: { kindKey: string }) => ({
        kindKey,
        primitive: 'STRUCTURED',
        contextSchemaVersionId: 'ver-1',
      })),
      getEffectiveBundle: vi.fn().mockResolvedValue({
        schemaId: 'schema-1',
        versionNumber: 1,
        definition: {
          schemaVersion: '1.0',
          kinds: [
            {
              key: 'encounter',
              label: 'Encounter',
              primitive: 'STRUCTURED',
              phiClass: 'NON_PHI',
              cardinality: 'ONE',
              lifecycle: 'PRE',
              producedBy: ['CLIENT'],
              department: { field: 'department_code', by: 'code' },
              fields: { type: 'object', properties: { department_code: { type: 'string' } } },
            },
          ],
          outputs: [],
        },
      }),
    };
    m.effectiveDepartments.resolve = vi.fn().mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED }));

    const error = await makeService(m)
      .getOrCreate({ patientId: 'p-1', context: { encounter: { department_code: 'GEN' } } } as never, DOCTOR)
      .catch((caught: unknown) => caught);

    expect(((error as BadRequestException).getResponse() as { code: string }).code).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, GEN_CODE_DEPT);
    expect(m.consultationRepository.create).not.toHaveBeenCalled();
  });
});

describe('update — the department may change only while OPEN (D-W0-2 a′)', () => {
  let m: ReturnType<typeof makeMocks>;
  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  function entity(status: ConsultationStatus, metadata: Record<string, unknown> | null = { departmentSource: 'default', keep: 1 }) {
    return new ConsultationEntity({
      id: 'c-1',
      tenantId: TENANT,
      patientId: 'p-1',
      doctorId: DOCTOR,
      appointmentDate: new Date('2026-10-30'),
      departmentId: DEFAULT_DEPT,
      parentConsultationId: null,
      metadata,
      status,
      degradedReasons: [],
      createdAt: new Date('2026-10-30T09:00:00Z'),
      updatedAt: new Date('2026-10-30T09:00:00Z'),
      version: 2,
    } as never);
  }

  it('while OPEN: re-checks membership, re-stamps the source, re-chooses the workflow and re-dispatches after the write', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.OPEN));

    await makeService(m).updateConsultation('c-1', { departmentId: SURGERY }, 2);

    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, SURGERY);
    const [, saved, version] = m.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as ConsultationEntity).departmentId).toBe(SURGERY);
    expect(readDepartmentSource((saved as ConsultationEntity).metadata)).toBe('request');
    expect(readWorkflowTier((saved as ConsultationEntity).metadata)).toBe('department');
    expect(((saved as ConsultationEntity).metadata as Record<string, unknown>).keep).toBe(1);
    expect(version).toBe(2);
    expect(m.workflowDispatchService.chooseGoverningWorkflow).toHaveBeenCalledWith(expect.objectContaining({ departmentId: SURGERY }));
    expect(m.workflowDispatchService.redispatchForDepartmentChange).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: 'c-1', tenantId: TENANT, departmentId: SURGERY, workflowTier: 'department' }),
    );
    expect(m.consultationRepository.updateWithVersion.mock.invocationCallOrder[0]).toBeLessThan(
      m.workflowDispatchService.redispatchForDepartmentChange.mock.invocationCallOrder[0],
    );
  });

  it('while OPEN: keeps an explicit workflow selection, re-checked against the new department’s sets', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(
      entity(ConsultationStatus.OPEN, { workflowSelection: { workflowDefinitionSlug: 'gen-picked' } }),
    );
    m.workflowDispatchService.chooseGoverningWorkflow = vi
      .fn()
      .mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT })) as never;

    expect(await codeOf(makeService(m).updateConsultation('c-1', { departmentId: SURGERY }, 2))).toBe(
      PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT,
    );
    expect(m.workflowDispatchService.chooseGoverningWorkflow).toHaveBeenCalledWith(expect.objectContaining({ workflowDefinitionSlug: 'gen-picked' }));
    expect(m.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a department the doctor is not in is 400 DEPARTMENT_NOT_ASSIGNED, nothing written', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.OPEN));
    m.effectiveDepartments.resolve = vi.fn().mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED }));

    expect(await codeOf(makeService(m).updateConsultation('c-1', { departmentId: SURGERY }, 2))).toBe(
      PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED,
    );
    expect(m.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it.each([ConsultationStatus.RECORDING, ConsultationStatus.STOPPED, ConsultationStatus.APPROVED])(
    'after OPEN (%s): 409 DEPARTMENT_FIXED_AT_OPEN, nothing written',
    async (status) => {
      m.consultationRepository.findWithRelations.mockResolvedValue(entity(status));
      expect(await codeOf(makeService(m).updateConsultation('c-1', { departmentId: SURGERY }, 2), ConflictException)).toBe(
        PersonalizationErrorCode.DEPARTMENT_FIXED_AT_OPEN,
      );
      expect(m.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
      expect(m.workflowDispatchService.redispatchForDepartmentChange).not.toHaveBeenCalled();
    },
  );

  it('re-sending the CURRENT department is not a change — allowed after OPEN, nothing re-dispatched', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.STOPPED));
    await makeService(m).updateConsultation('c-1', { departmentId: DEFAULT_DEPT, appointmentDate: '2026-10-31' }, 2);
    expect(m.consultationRepository.updateWithVersion).toHaveBeenCalled();
    expect(m.effectiveDepartments.resolve).not.toHaveBeenCalled();
    expect(m.workflowDispatchService.redispatchForDepartmentChange).not.toHaveBeenCalled();
  });
});

describe('listSelectableWorkflows — the picker takes the department (AC-11)', () => {
  it('passes ?departmentId through to the dispatcher’s department ∪ tenant listing', async () => {
    const m = makeMocks();
    const list = vi.fn().mockResolvedValue({ data: [] });
    (m.workflowDispatchService as Record<string, unknown>).listSelectableForConsultation = list;
    await makeService(m).listSelectableWorkflows(SURGERY);
    expect(list).toHaveBeenCalledWith(TENANT, SURGERY);
  });
});

// ── TASK-1102 W4 fix wave (lane F-B) ─────────────────────────────────────────

describe('W4 B1 — the picker with no departmentId lists the caller’s DEFAULT department set', () => {
  it('absent departmentId → the caller’s default department (the open rule) is listed with the tenant set', async () => {
    const m = makeMocks();
    const list = vi.fn().mockResolvedValue({ data: [] });
    (m.workflowDispatchService as Record<string, unknown>).listSelectableForConsultation = list;

    await makeService(m).listSelectableWorkflows();

    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, null);
    expect(list).toHaveBeenCalledWith(TENANT, DEFAULT_DEPT);
  });

  it('no membership → the tenant set only', async () => {
    const m = makeMocks();
    m.effectiveDepartments.resolve = vi.fn().mockResolvedValue({ id: null, source: 'none' });
    const list = vi.fn().mockResolvedValue({ data: [] });
    (m.workflowDispatchService as Record<string, unknown>).listSelectableForConsultation = list;

    await makeService(m).listSelectableWorkflows();

    expect(list).toHaveBeenCalledWith(TENANT);
  });

  it('memberships but no default (DEPARTMENT_REQUIRED) → the tenant set, never a 400 on a list', async () => {
    const m = makeMocks();
    m.effectiveDepartments.resolve = vi.fn().mockRejectedValue(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_REQUIRED }));
    const list = vi.fn().mockResolvedValue({ data: [] });
    (m.workflowDispatchService as Record<string, unknown>).listSelectableForConsultation = list;

    await makeService(m).listSelectableWorkflows();

    expect(list).toHaveBeenCalledWith(TENANT);
  });
});

describe('W4 B2 — PATCH departmentId: null re-resolves the default department', () => {
  let m: ReturnType<typeof makeMocks>;
  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  function entity(
    status: ConsultationStatus,
    departmentId: string | null,
    metadata: Record<string, unknown> = { departmentSource: 'request', workflowTier: 'department' },
  ) {
    return new ConsultationEntity({
      id: 'c-1',
      tenantId: TENANT,
      patientId: 'p-1',
      doctorId: DOCTOR,
      appointmentDate: new Date('2026-10-30'),
      departmentId,
      parentConsultationId: null,
      metadata,
      status,
      degradedReasons: [],
      createdAt: new Date('2026-10-30T09:00:00Z'),
      updatedAt: new Date('2026-10-30T09:00:00Z'),
      version: 2,
    } as never);
  }

  it('while OPEN: null → the default department, source default, tier re-stamped, re-dispatched', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.OPEN, SURGERY));

    await makeService(m).updateConsultation('c-1', { departmentId: null } as never, 2);

    expect(m.effectiveDepartments.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, null);
    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as ConsultationEntity).departmentId).toBe(DEFAULT_DEPT);
    expect(readDepartmentSource((saved as ConsultationEntity).metadata)).toBe('default');
    expect(readWorkflowTier((saved as ConsultationEntity).metadata)).toBe('department');
    expect(m.workflowDispatchService.redispatchForDepartmentChange).toHaveBeenCalledWith(expect.objectContaining({ departmentId: DEFAULT_DEPT }));
  });

  it('while OPEN: null with no membership → no department, source none, tenant tier', async () => {
    m.effectiveDepartments.resolve = vi.fn().mockResolvedValue({ id: null, source: 'none' });
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.OPEN, SURGERY));

    await makeService(m).updateConsultation('c-1', { departmentId: null } as never, 2);

    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as ConsultationEntity).departmentId ?? null).toBeNull();
    expect(readDepartmentSource((saved as ConsultationEntity).metadata)).toBe('none');
    expect(readWorkflowTier((saved as ConsultationEntity).metadata)).toBe('tenant');
    expect(m.workflowDispatchService.redispatchForDepartmentChange).toHaveBeenCalledWith(expect.objectContaining({ departmentId: null }));
  });

  it('after OPEN: null → null is a no-op, not a 409', async () => {
    m.effectiveDepartments.resolve = vi.fn().mockResolvedValue({ id: null, source: 'none' });
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.STOPPED, null));

    await makeService(m).updateConsultation('c-1', { departmentId: null, appointmentDate: '2026-10-31' } as never, 2);

    expect(m.consultationRepository.updateWithVersion).toHaveBeenCalled();
    expect(m.workflowDispatchService.redispatchForDepartmentChange).not.toHaveBeenCalled();
  });

  it('after OPEN: null when the default IS the current department is a no-op, not a 409', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.STOPPED, DEFAULT_DEPT));

    await makeService(m).updateConsultation('c-1', { departmentId: null, appointmentDate: '2026-10-31' } as never, 2);

    expect(m.consultationRepository.updateWithVersion).toHaveBeenCalled();
    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as ConsultationEntity).departmentId).toBe(DEFAULT_DEPT);
    expect(m.workflowDispatchService.redispatchForDepartmentChange).not.toHaveBeenCalled();
  });

  it('after OPEN: null that would move the department is 409 DEPARTMENT_FIXED_AT_OPEN', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(entity(ConsultationStatus.STOPPED, SURGERY));
    expect(await codeOf(makeService(m).updateConsultation('c-1', { departmentId: null } as never, 2), ConflictException)).toBe(
      PersonalizationErrorCode.DEPARTMENT_FIXED_AT_OPEN,
    );
    expect(m.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });
});

describe('W4 B3 — reserved TASK-1102 markers cannot be written through caller metadata', () => {
  let m: ReturnType<typeof makeMocks>;
  beforeEach(() => {
    vi.clearAllMocks();
    m = makeMocks();
  });

  const forged = {
    documentTemplateOverride: { slug: 'forged', setBy: 'attacker' },
    workflowTier: 'platform',
    departmentSource: 'none',
    keep: 1,
  };

  it('open: forged markers are stripped; the server-written values stand; other keys survive', async () => {
    await makeService(m).getOrCreate({ patientId: 'p-1', metadata: forged } as never, DOCTOR);

    const metadata = created(m).metadata as Record<string, unknown>;
    expect(metadata.documentTemplateOverride).toBeUndefined();
    expect(readWorkflowTier(metadata)).toBe('department');
    expect(readDepartmentSource(metadata)).toBe('default');
    expect(metadata.keep).toBe(1);
  });

  it('open without the resolvers wired: forged markers are still stripped', async () => {
    (m as { effectiveDepartments: unknown }).effectiveDepartments = undefined;
    (m.workflowDispatchService as Record<string, unknown>).chooseGoverningWorkflow = undefined;
    await makeService(m).getOrCreate({ patientId: 'p-1', metadata: forged } as never, DOCTOR);

    const metadata = created(m).metadata as Record<string, unknown>;
    expect(metadata.documentTemplateOverride).toBeUndefined();
    expect(metadata.workflowTier).toBeUndefined();
    expect(metadata.departmentSource).toBeUndefined();
    expect(metadata.keep).toBe(1);
  });

  it('PATCH: forged markers cannot set or overwrite the stored ones', async () => {
    const stored = {
      documentTemplateOverride: { slug: 'doctor-pick', setBy: DOCTOR, setAt: '2026-10-30T09:00:00Z' },
      workflowTier: 'department',
      departmentSource: 'default',
    };
    m.consultationRepository.findWithRelations.mockResolvedValue(
      new ConsultationEntity({
        id: 'c-1',
        tenantId: TENANT,
        patientId: 'p-1',
        doctorId: DOCTOR,
        appointmentDate: new Date('2026-10-30'),
        departmentId: DEFAULT_DEPT,
        parentConsultationId: null,
        metadata: stored,
        status: ConsultationStatus.APPROVED,
        degradedReasons: [],
        createdAt: new Date('2026-10-30T09:00:00Z'),
        updatedAt: new Date('2026-10-30T09:00:00Z'),
        version: 2,
      } as never),
    );

    await makeService(m).updateConsultation('c-1', { metadata: { ...forged, documentTemplateOverride: null } } as never, 2);

    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    const metadata = (saved as ConsultationEntity).metadata as Record<string, unknown>;
    expect(metadata.documentTemplateOverride).toEqual(stored.documentTemplateOverride);
    expect(metadata.workflowTier).toBe('department');
    expect(metadata.departmentSource).toBe('default');
    expect(metadata.keep).toBe(1);
  });

  // W4 re-review — the workflow choice and the governing run are server-written too: a forged
  // `workflowSelection` would steer the note template, the realtime lane and ASR to a workflow
  // outside the department's set (bypassing WORKFLOW_NOT_IN_DEPARTMENT).
  it('PATCH: a forged workflowSelection or governingEngine cannot set or overwrite the stored ones', async () => {
    const stored = {
      workflowSelection: { workflowDefinitionSlug: 'dept-a-wf' },
      governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'dept-a-wf' },
    };
    m.consultationRepository.findWithRelations.mockResolvedValue(
      new ConsultationEntity({
        id: 'c-1',
        tenantId: TENANT,
        patientId: 'p-1',
        doctorId: DOCTOR,
        appointmentDate: new Date('2026-10-30'),
        departmentId: DEFAULT_DEPT,
        parentConsultationId: null,
        metadata: stored,
        status: ConsultationStatus.OPEN,
        degradedReasons: [],
        createdAt: new Date('2026-10-30T09:00:00Z'),
        updatedAt: new Date('2026-10-30T09:00:00Z'),
        version: 2,
      } as never),
    );

    await makeService(m).updateConsultation(
      'c-1',
      {
        metadata: {
          workflowSelection: { workflowDefinitionSlug: 'dept-b-only-wf' },
          governingEngine: { engine: 'tenant-workflow', workflowRunId: 'forged', workflowDefinitionSlug: 'dept-b-only-wf' },
          keep: 1,
        },
      } as never,
      2,
    );

    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    const metadata = (saved as ConsultationEntity).metadata as Record<string, unknown>;
    expect(metadata.workflowSelection).toEqual(stored.workflowSelection);
    expect(metadata.governingEngine).toEqual(stored.governingEngine);
    expect(metadata.keep).toBe(1);
  });

  it('open: a forged workflowSelection or governingEngine in caller metadata is dropped', async () => {
    await makeService(m).getOrCreate(
      {
        patientId: 'p-1',
        metadata: {
          workflowSelection: { workflowDefinitionSlug: 'dept-b-only-wf' },
          governingEngine: { engine: 'tenant-workflow', workflowRunId: 'forged' },
          keep: 1,
        },
      } as never,
      DOCTOR,
    );

    const metadata = created(m).metadata as Record<string, unknown>;
    expect(JSON.stringify(metadata.workflowSelection ?? null)).not.toContain('dept-b-only-wf');
    expect(JSON.stringify(metadata.governingEngine ?? null)).not.toContain('forged');
    expect(metadata.keep).toBe(1);
  });

  it('PATCH: forged markers on a consultation that has none do not appear', async () => {
    m.consultationRepository.findWithRelations.mockResolvedValue(
      new ConsultationEntity({
        id: 'c-1',
        tenantId: TENANT,
        patientId: 'p-1',
        doctorId: DOCTOR,
        appointmentDate: new Date('2026-10-30'),
        departmentId: null,
        parentConsultationId: null,
        metadata: null,
        status: ConsultationStatus.OPEN,
        degradedReasons: [],
        createdAt: new Date('2026-10-30T09:00:00Z'),
        updatedAt: new Date('2026-10-30T09:00:00Z'),
        version: 2,
      } as never),
    );

    await makeService(m).updateConsultation('c-1', { metadata: forged } as never, 2);

    const [, saved] = m.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as ConsultationEntity).metadata).toEqual({ keep: 1 });
  });
});
