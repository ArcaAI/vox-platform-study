/**
 * TASK-1102 (OD-2, OD-7, AC-16) — the reference set copies SYSTEM's TENANT-tier document-template
 * assignments (`new-visit` / `revisit` -> the library templates) into a tenant.
 *
 * Contract pinned here:
 *  - a new kind, `documentTemplateAssignments`, copied AFTER `documentTemplates` (a binding names a
 *    slug that must already be servable in the tenant);
 *  - create-only, keyed on (scope, scopeId, departmentId, visitTypeKey): a tenant-edited row is never
 *    rewritten, and a re-sync is a no-op;
 *  - TENANT scope only — a DEPARTMENT or DOCTOR row names topology of the source tenant, so it is
 *    skipped AND reported;
 *  - the write goes through the owning service, so slug servability is checked in ONE place.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelinePolicyScope } from '@arcaai/domains';
import { IDocumentTemplateAssignmentService } from '../../../document-template-assignment/IDocumentTemplateAssignmentService';
import { REFERENCE_SET_KINDS } from '../ITenantReferenceSetService';
import { TenantReferenceSetService } from '../tenant-reference-set.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-1';

const documentTemplateAssignmentRepository = { findAllForTenant: vi.fn(async () => [] as any[]), findLiveForKey: vi.fn(async () => null as any) };
const assignmentService = { create: vi.fn(async () => ({})) };

const moduleRef = {
  get: vi.fn((token: unknown) => {
    if (token === IDocumentTemplateAssignmentService) return assignmentService;
    throw new Error('not registered');
  }),
};
const cls = {
  get: vi.fn(() => undefined),
  set: vi.fn(),
  getId: vi.fn(() => 'cid'),
  run: vi.fn((optionsOrCallback: unknown, maybeCallback?: unknown) =>
    typeof optionsOrCallback === 'function' ? (optionsOrCallback as () => unknown)() : (maybeCallback as () => unknown)(),
  ),
};

const make = () =>
  new TenantReferenceSetService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { baseClient: {} } as never,
    moduleRef as never,
    { emit: vi.fn() } as never,
    cls as never,
    documentTemplateAssignmentRepository as never,
    {} as never,
  );

const source = (over: Record<string, unknown> = {}) => ({
  id: 'dta-1',
  tenantId: SYSTEM,
  scope: PipelinePolicyScope.TENANT,
  scopeId: null,
  departmentId: null,
  visitTypeKey: 'new-visit',
  documentTemplateSlug: 'consultation_note_new_visit',
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([]);
  documentTemplateAssignmentRepository.findLiveForKey.mockResolvedValue(null);
  assignmentService.create.mockResolvedValue({});
  moduleRef.get.mockImplementation((token: unknown) => {
    if (token === IDocumentTemplateAssignmentService) return assignmentService;
    throw new Error('not registered');
  });
});

describe('REFERENCE_SET_KINDS (TASK-1102)', () => {
  it('lists documentTemplateAssignments after documentTemplates', () => {
    const kinds = [...REFERENCE_SET_KINDS];
    expect(kinds).toContain('documentTemplateAssignments');
    expect(kinds.indexOf('documentTemplateAssignments')).toBeGreaterThan(kinds.indexOf('documentTemplates'));
  });
});

describe('TenantReferenceSetService — documentTemplateAssignments (TASK-1102)', () => {
  it('copies each SYSTEM TENANT-tier row into the tenant through the owning service', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([
      source(),
      source({ id: 'dta-2', visitTypeKey: 'revisit', documentTemplateSlug: 'consultation_note_revisit' }),
    ]);

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(documentTemplateAssignmentRepository.findAllForTenant).toHaveBeenCalledWith(SYSTEM);
    expect(assignmentService.create).toHaveBeenCalledTimes(2);
    expect(assignmentService.create).toHaveBeenCalledWith({
      scope: PipelinePolicyScope.TENANT,
      visitTypeKey: 'new-visit',
      documentTemplateSlug: 'consultation_note_new_visit',
    });
    expect(assignmentService.create).toHaveBeenCalledWith(expect.objectContaining({ visitTypeKey: 'revisit' }));
    expect(summary.kinds.documentTemplateAssignments).toEqual({ added: 2, skipped: 0, failed: 0 });
    // Reads SYSTEM under SYSTEM context and writes under the TENANT's.
    expect(cls.set).toHaveBeenCalledWith('tenantId', SYSTEM);
    expect(cls.set).toHaveBeenCalledWith('tenantId', TENANT);
  });

  it('is create-only: a tenant row at the same key is never rewritten, even with another slug', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([source()]);
    documentTemplateAssignmentRepository.findLiveForKey.mockResolvedValue({ id: 'tenant-edited', documentTemplateSlug: 'my-own-template' });

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(documentTemplateAssignmentRepository.findLiveForKey).toHaveBeenCalledWith(TENANT, PipelinePolicyScope.TENANT, null, null, 'new-visit');
    expect(assignmentService.create).not.toHaveBeenCalled();
    expect(summary.kinds.documentTemplateAssignments).toEqual({ added: 0, skipped: 1, failed: 0 });
  });

  it('skips DEPARTMENT and DOCTOR rows and SAYS SO: their ids are source-tenant topology', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([
      source(),
      source({ id: 'dta-dept', scope: PipelinePolicyScope.DEPARTMENT, scopeId: 'dept-of-source' }),
      source({ id: 'dta-doc', scope: PipelinePolicyScope.DOCTOR, scopeId: 'doctor-of-source' }),
    ]);

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(assignmentService.create).toHaveBeenCalledTimes(1);
    expect(summary.kinds.documentTemplateAssignments).toEqual({ added: 1, skipped: 2, failed: 0 });
    expect(summary.warnings.filter((w) => w.startsWith('documentTemplateAssignments:') && /DEPARTMENT|DOCTOR/.test(w))).toHaveLength(2);
  });

  it('treats a refusal (template not servable in this tenant) as a reported skip, not a failure', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([source()]);
    assignmentService.create.mockRejectedValue(Object.assign(new Error('not servable'), { getStatus: () => 400 }));

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(summary.kinds.documentTemplateAssignments).toEqual({ added: 0, skipped: 1, failed: 0 });
    expect(summary.warnings.some((w) => w.includes('consultation_note_new_visit'))).toBe(true);
  });

  it('counts an unexpected error as a failure and keeps going with the next row', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([source(), source({ id: 'dta-2', visitTypeKey: 'revisit' })]);
    assignmentService.create.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce({});

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(summary.kinds.documentTemplateAssignments).toEqual({ added: 1, skipped: 0, failed: 1 });
  });

  it('reports a warning instead of throwing when the assignment service is not wired', async () => {
    documentTemplateAssignmentRepository.findAllForTenant.mockResolvedValue([source()]);
    moduleRef.get.mockImplementation(() => {
      throw new Error('not registered');
    });

    const summary = await make().resync(TENANT, { kinds: ['documentTemplateAssignments'] });

    expect(summary.kinds.documentTemplateAssignments.failed).toBe(1);
    expect(summary.warnings.some((w) => w.startsWith('documentTemplateAssignments:'))).toBe(true);
  });
});
