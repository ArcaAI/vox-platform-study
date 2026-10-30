/**
 * TASK-1102 T11 (L-AUTHZ) — the sticky explicit template choice (AC-7) and the three
 * consultation read routes' service half (AC-14).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConsultationStatus, PipelinePolicyScope, ResourceType, SysEventType } from '@arcaai/domains';
import { DocumentTemplateOverrideService } from '../document-template-override.service';
import { DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY, PersonalizationErrorCode } from '../../personalization/contracts';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';
const DEPT = 'dept-surgery';
const CONSULTATION = 'consultation-1';

const servable = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name: `Name ${slug}`,
  isServable: true,
  isDefault: false,
  ...extra,
});

const consultationRepo = { findByIdOrNull: vi.fn(), updateWithVersion: vi.fn() };
const templateRepo = { findAll: vi.fn() };
const assignmentRepo = { findCandidates: vi.fn() };
const contextItemRepo = { findLatestRawSummary: vi.fn(), findByType: vi.fn() };
const summaryMetaRepo = { findByContextItem: vi.fn() };
const configResolver = { resolveEffectiveDnaStyleEnabled: vi.fn(), resolveEffectiveDnaRedactionEnabled: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const effectiveDepartment = { resolve: vi.fn() };
const resolution = { resolveForConsultation: vi.fn() };
const writingStyle = { resolveWritingStyle: vi.fn() };

const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };

let consultation: Record<string, unknown>;

function make(wired = true): DocumentTemplateOverrideService {
  return new DocumentTemplateOverrideService(
    consultationRepo as never,
    templateRepo as never,
    assignmentRepo as never,
    contextItemRepo as never,
    summaryMetaRepo as never,
    configResolver as never,
    eventEmitter as never,
    cls as never,
    wired ? (effectiveDepartment as never) : undefined,
    wired ? (resolution as never) : undefined,
    wired ? (writingStyle as never) : undefined,
  );
}

function codeOf(error: unknown): unknown {
  return ((error as { getResponse?: () => unknown }).getResponse?.() as { code?: string } | undefined)?.code;
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = { id: DOCTOR, roles: ['DOCTOR'] };
  consultation = {
    id: CONSULTATION,
    tenantId: TENANT,
    doctorId: DOCTOR,
    departmentId: DEPT,
    parentConsultationId: null,
    status: ConsultationStatus.OPEN,
    version: 4,
    metadata: { clientKey: 'kept' },
  };
  consultationRepo.findByIdOrNull.mockImplementation(async () => ({ ...consultation }));
  consultationRepo.updateWithVersion.mockImplementation(async (_id: string, entity: Record<string, unknown>) => ({ ...entity, version: 5 }));
  templateRepo.findAll.mockResolvedValue([
    servable('surg_soap'),
    servable('gen_soap', { isDefault: true }),
    servable('free_text'),
    { slug: 'draft_only', name: 'Draft', isServable: false, isDefault: false },
  ]);
  assignmentRepo.findCandidates.mockResolvedValue([
    { scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT, visitTypeKey: 'new-visit', documentTemplateSlug: 'surg_soap' },
    { scope: PipelinePolicyScope.TENANT, scopeId: null, visitTypeKey: '', documentTemplateSlug: 'gen_soap' },
  ]);
  contextItemRepo.findLatestRawSummary.mockResolvedValue({ id: 'note-1', guardrailStatus: 'CLEAN' });
  summaryMetaRepo.findByContextItem.mockResolvedValue({ documentTemplateSlug: 'surg_soap' });
  effectiveDepartment.resolve.mockResolvedValue({ id: DEPT, source: 'request' });
  configResolver.resolveEffectiveDnaStyleEnabled.mockResolvedValue({
    effective: true,
    tenantEnabled: true,
    doctorToggle: null,
    doctorPreferenceVersion: 0,
  });
  configResolver.resolveEffectiveDnaRedactionEnabled.mockResolvedValue({
    effective: true,
    tenantEnabled: true,
    doctorToggle: null,
    doctorPreferenceVersion: 0,
  });
});

describe('the allowed set (AC-7)', () => {
  it('is the department bindings ∪ tenant bindings ∪ servable catalog ∪ the built-in default, each with its tier', async () => {
    const result = await make().listSelectable(CONSULTATION);

    expect(assignmentRepo.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: null, departmentId: DEPT });
    expect(result.departmentId).toBe(DEPT);
    expect(result.data.map((entry) => [entry.slug, entry.tier])).toEqual([
      ['surg_soap', 'department'],
      ['gen_soap', 'tenant'],
      ['free_text', 'catalog'],
      ['soap_note', 'default'],
    ]);
    expect(result.data[0].visitTypeKeys).toEqual(['new-visit']);
    expect(result.data[1].isTenantDefault).toBe(true);
    // A template that is not servable is never offered.
    expect(result.data.some((entry) => entry.slug === 'draft_only')).toBe(false);
  });

  it('reports the sticky choice already on the consultation', async () => {
    consultation.metadata = { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'free_text', setBy: DOCTOR } };
    expect((await make().listSelectable(CONSULTATION)).overrideSlug).toBe('free_text');
  });

  it('answers 404 for an unknown or cross-tenant consultation', async () => {
    consultation.tenantId = 'other-tenant';
    await expect(make().listSelectable(CONSULTATION)).rejects.toBeInstanceOf(NotFoundException);
    consultationRepo.findByIdOrNull.mockResolvedValueOnce(null);
    await expect(make().listSelectable(CONSULTATION)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists the tenant-wide set (no department) for tenants/me/document-templates', async () => {
    const result = await make().listTenantSelectable();
    expect(assignmentRepo.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: null, departmentId: null });
    expect(result.departmentId).toBeNull();
    // A DEPARTMENT row is ignored without a department: tenant tier, then the catalog by name, then the built-in.
    expect(result.data.map((entry) => [entry.slug, entry.tier])).toEqual([
      ['gen_soap', 'tenant'],
      ['free_text', 'catalog'],
      ['surg_soap', 'catalog'],
      ['soap_note', 'default'],
    ]);
  });
});

describe('applyChoice — sticky set / clear / absent (AC-7, OD-5)', () => {
  it('absent changes nothing and reads nothing', async () => {
    const result = await make().applyChoice(CONSULTATION, undefined, { setBy: DOCTOR });
    expect(result).toEqual({ changed: false });
    expect(consultationRepo.findByIdOrNull).not.toHaveBeenCalled();
    expect(consultationRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a string sets the marker, keeps every other metadata key, and broadcasts ResourceUpdated', async () => {
    const result = await make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR });

    expect(consultationRepo.updateWithVersion).toHaveBeenCalledTimes(1);
    const [id, entity, expected] = consultationRepo.updateWithVersion.mock.calls[0];
    expect(id).toBe(CONSULTATION);
    expect(expected).toBe(4);
    expect(entity.metadata.clientKey).toBe('kept');
    expect(entity.metadata[DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]).toMatchObject({ slug: 'free_text', setBy: DOCTOR });
    expect(result).toMatchObject({ changed: true, version: 5 });
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({
        resourceId: CONSULTATION,
        resourceType: ResourceType.Consultation,
        data: expect.objectContaining({ documentTemplateSlug: 'free_text', previousVersion: 4, newVersion: 5 }),
      }),
    );
  });

  it('the built-in default is always selectable', async () => {
    await expect(make().applyChoice(CONSULTATION, 'soap_note', { setBy: DOCTOR })).resolves.toMatchObject({ changed: true });
  });

  it('null clears the marker', async () => {
    consultation.metadata = { clientKey: 'kept', [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'free_text', setBy: DOCTOR } };
    await make().applyChoice(CONSULTATION, null, { setBy: DOCTOR });
    const entity = consultationRepo.updateWithVersion.mock.calls[0][1];
    expect(entity.metadata).toEqual({ clientKey: 'kept' });
  });

  it('re-sending the current choice (or clearing an absent one) writes nothing', async () => {
    consultation.metadata = { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'free_text', setBy: DOCTOR } };
    expect(await make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR })).toEqual({ changed: false });
    consultation.metadata = {};
    expect(await make().applyChoice(CONSULTATION, null, { setBy: DOCTOR })).toEqual({ changed: false });
    expect(consultationRepo.updateWithVersion).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('refuses a slug outside the allowed set with 400 TEMPLATE_NOT_SELECTABLE', async () => {
    for (const slug of ['draft_only', 'not_in_tenant']) {
      const error = await rejectionOf(make().applyChoice(CONSULTATION, slug, { setBy: DOCTOR }));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(codeOf(error)).toBe(PersonalizationErrorCode.TEMPLATE_NOT_SELECTABLE);
    }
    expect(consultationRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it.each([ConsultationStatus.APPROVED, ConsultationStatus.CLOSED_COMPLETE])(
    'is locked while the consultation is %s (409 CONSULTATION_APPROVED)',
    async (status) => {
      consultation.status = status;
      consultation.metadata = { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'gen_soap', setBy: DOCTOR } };
      for (const slug of ['free_text', null]) {
        const error = await rejectionOf(make().applyChoice(CONSULTATION, slug, { setBy: DOCTOR }));
        expect(error).toBeInstanceOf(ConflictException);
        expect(codeOf(error)).toBe('CONSULTATION_APPROVED');
      }
      expect(consultationRepo.updateWithVersion).not.toHaveBeenCalled();
    },
  );

  it('a no-op re-send on an approved consultation is not a conflict', async () => {
    consultation.status = ConsultationStatus.APPROVED;
    consultation.metadata = { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'gen_soap', setBy: DOCTOR } };
    await expect(make().applyChoice(CONSULTATION, 'gen_soap', { setBy: DOCTOR })).resolves.toEqual({ changed: false });
  });

  it('only the consultation`s doctor chooses (OD-3): another human is 403 TEMPLATE_CHOICE_NOT_ALLOWED', async () => {
    const error = await rejectionOf(make().applyChoice(CONSULTATION, 'free_text', { setBy: 'admin-1', actingUserId: 'admin-1' }));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(codeOf(error)).toBe('TEMPLATE_CHOICE_NOT_ALLOWED');
    await expect(make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR, actingUserId: DOCTOR })).resolves.toMatchObject({ changed: true });
  });

  it('is unlocked again once the consultation is reopened', async () => {
    consultation.status = ConsultationStatus.OPEN;
    await expect(make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR })).resolves.toMatchObject({ changed: true });
  });

  it('retries once on a concurrent metadata write, re-reading the row', async () => {
    const { OptimisticConcurrencyException } = await import('@arcaai/exceptions');
    consultationRepo.updateWithVersion.mockRejectedValueOnce(
      new OptimisticConcurrencyException('Consultation', CONSULTATION, { expectedVersion: 4, currentVersion: 5 }),
    );
    await make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR });
    expect(consultationRepo.updateWithVersion).toHaveBeenCalledTimes(2);
    expect(consultationRepo.findByIdOrNull).toHaveBeenCalledTimes(2);
  });
});

describe('applyChoice with sectionKeys (AC-7)', () => {
  it('409 TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE when the chosen template differs from the note`s stamped one', async () => {
    const error = await rejectionOf(make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR, sectionKeys: ['plan'] }));
    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe(PersonalizationErrorCode.TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE);
    expect(consultationRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('passes when the chosen template is the stamped one', async () => {
    await expect(make().applyChoice(CONSULTATION, 'surg_soap', { setBy: DOCTOR, sectionKeys: ['plan'] })).resolves.toMatchObject({ changed: true });
  });

  it('a clear is compared through the resolver with the marker removed', async () => {
    consultation.metadata = { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'surg_soap', setBy: DOCTOR } };
    resolution.resolveForConsultation.mockResolvedValue({ slug: 'gen_soap' });
    const error = await rejectionOf(make().applyChoice(CONSULTATION, null, { setBy: DOCTOR, sectionKeys: ['plan'] }));
    expect(codeOf(error)).toBe(PersonalizationErrorCode.TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE);
    const subject = resolution.resolveForConsultation.mock.calls[0][0];
    expect(subject.metadata[DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]).toBeUndefined();
  });

  it('no stamped note yet (or a pre-TASK-1102 note) is not a template change', async () => {
    summaryMetaRepo.findByContextItem.mockResolvedValueOnce({ documentTemplateSlug: null });
    await expect(make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR, sectionKeys: ['plan'] })).resolves.toMatchObject({ changed: true });
    contextItemRepo.findLatestRawSummary.mockResolvedValueOnce(null);
    consultation.metadata = {};
    await expect(make().applyChoice(CONSULTATION, 'free_text', { setBy: DOCTOR, sectionKeys: ['plan'] })).resolves.toMatchObject({ changed: true });
  });
});

describe('assertSelectableAtOpen — validated BEFORE the consultation exists', () => {
  it('resolves the effective department through IEffectiveDepartmentService and checks the set', async () => {
    await make().assertSelectableAtOpen({ doctorId: DOCTOR, requestedDepartmentId: null, slug: 'surg_soap' });
    expect(effectiveDepartment.resolve).toHaveBeenCalledWith(TENANT, DOCTOR, null);
    expect(assignmentRepo.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: null, departmentId: DEPT });
  });

  it('refuses an unselectable slug with 400 TEMPLATE_NOT_SELECTABLE', async () => {
    const error = await rejectionOf(make().assertSelectableAtOpen({ doctorId: DOCTOR, requestedDepartmentId: DEPT, slug: 'draft_only' }));
    expect(codeOf(error)).toBe(PersonalizationErrorCode.TEMPLATE_NOT_SELECTABLE);
  });

  it('propagates the department refusals (the open would refuse them too)', async () => {
    effectiveDepartment.resolve.mockRejectedValueOnce(new BadRequestException({ code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED }));
    const error = await rejectionOf(make().assertSelectableAtOpen({ doctorId: DOCTOR, requestedDepartmentId: 'x', slug: 'surg_soap' }));
    expect(codeOf(error)).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });

  it('a machine opening by staff id (doctor not yet known) is checked against the requested department', async () => {
    await make().assertSelectableAtOpen({ doctorId: null, requestedDepartmentId: DEPT, slug: 'surg_soap' });
    expect(effectiveDepartment.resolve).not.toHaveBeenCalled();
    expect(assignmentRepo.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: null, departmentId: DEPT });
  });
});

describe('getResolvedTemplate (GET :id/document-template)', () => {
  it('calls the resolver with the subject built from the row, and returns provenance without the compiled shape', async () => {
    resolution.resolveForConsultation.mockResolvedValue({
      templateId: 't1',
      slug: 'surg_soap',
      versionNumber: 3,
      documentTemplateVersionId: 'v3',
      compiled: { responseFormat: {}, sectionKeys: [] },
      resolvedFrom: 'department',
      resolvedVia: 'binding',
      matchedVisitTypeKey: 'new-visit',
      visitTypeKey: 'new-visit',
      name: 'Surgery SOAP',
      overrideSlug: null,
      enforced: true,
    });
    const result = await make().getResolvedTemplate(CONSULTATION);

    expect(resolution.resolveForConsultation.mock.calls[0][0]).toMatchObject({
      consultationId: CONSULTATION,
      tenantId: TENANT,
      doctorId: DOCTOR,
      departmentId: DEPT,
      visitTypeKey: 'new-visit',
    });
    expect(result).toEqual({
      slug: 'surg_soap',
      name: 'Surgery SOAP',
      versionNumber: 3,
      documentTemplateVersionId: 'v3',
      resolvedFrom: 'department',
      resolvedVia: 'binding',
      matchedVisitTypeKey: 'new-visit',
      visitTypeKey: 'new-visit',
      overrideSlug: null,
      enforced: true,
    });
  });

  it('a revisit consultation resolves with the revisit visit type', async () => {
    consultation.parentConsultationId = 'parent';
    resolution.resolveForConsultation.mockResolvedValue({ slug: 'x', resolvedFrom: 'default', resolvedVia: 'builtin' });
    await make().getResolvedTemplate(CONSULTATION);
    expect(resolution.resolveForConsultation.mock.calls[0][0].visitTypeKey).toBe('revisit');
  });

  it('503 when the resolver is not wired on this gateway', async () => {
    await expect(make(false).getResolvedTemplate(CONSULTATION)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('getWritingStyle (GET :id/writing-style) — never text', () => {
  it('evaluates the two real gates first, then returns provenance and booleans only', async () => {
    configResolver.resolveEffectiveDnaStyleEnabled.mockResolvedValue({
      effective: false,
      tenantEnabled: true,
      doctorToggle: false,
      doctorPreferenceVersion: 1,
    });
    writingStyle.resolveWritingStyle.mockResolvedValue({
      resolvedFrom: 'department',
      profileKind: 'house',
      profileId: 'house-1',
      styleText: null,
      rulesText: 'SECRET RULES',
      rulesOnly: true,
    });
    const result = await make().getWritingStyle(CONSULTATION);

    expect(configResolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith({ tenantId: TENANT, departmentId: DEPT, doctorId: DOCTOR });
    expect(configResolver.resolveEffectiveDnaRedactionEnabled).toHaveBeenCalledWith({ tenantId: TENANT, departmentId: DEPT, doctorId: DOCTOR });
    expect(writingStyle.resolveWritingStyle.mock.calls[0][1]).toEqual({ styleOn: false, redactionOn: true });
    expect(result).toEqual({ resolvedFrom: 'department', profileKind: 'house', profileId: 'house-1', styleApplied: false, rulesApplied: true });
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(Object.keys(result).sort()).toEqual(['profileId', 'profileKind', 'resolvedFrom', 'rulesApplied', 'styleApplied']);
  });

  it('503 when the writing-style resolver is not wired on this gateway', async () => {
    await expect(make(false).getWritingStyle(CONSULTATION)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

// TASK-1102 browser pass (2026-10-30): the read route must show the template the NOTE will use.
// Generation resolves through ExpectedNoteTemplateService, which supplies the governing workflow's
// tier and visit-branch slug (OD-1 D); calling the raw resolver without them let a tenant row beat
// the department workflow's template in the provenance chip while generation used the workflow's.
describe('getResolvedTemplate uses the generation path when it is wired', () => {
  it('delegates to ExpectedNoteTemplateService.resolutionForConsultation', async () => {
    const fromWorkflow = {
      templateId: 't-surg',
      slug: 'arcaai-surg-soap-new-visit',
      versionNumber: 1,
      documentTemplateVersionId: 'v1',
      compiled: { responseFormat: {}, sectionKeys: [] },
      resolvedFrom: 'department',
      resolvedVia: 'workflow',
      matchedVisitTypeKey: null,
      matchedDepartmentId: null,
      visitTypeKey: 'new-visit',
      name: 'Surgery new visit',
      overrideSlug: null,
      enforced: true,
    };
    const expected = { resolutionForConsultation: vi.fn().mockResolvedValue({ resolved: fromWorkflow, workflowDefinitionSlug: 'arcaai-surg-consultation' }) };
    const service = make();
    (service as unknown as { expectedNoteTemplates?: unknown }).expectedNoteTemplates = expected;

    const result = await service.getResolvedTemplate(CONSULTATION);

    expect(expected.resolutionForConsultation).toHaveBeenCalledTimes(1);
    expect(resolution.resolveForConsultation).not.toHaveBeenCalled();
    expect(result).toMatchObject({ slug: 'arcaai-surg-soap-new-visit', resolvedFrom: 'department', resolvedVia: 'workflow' });
  });
});
