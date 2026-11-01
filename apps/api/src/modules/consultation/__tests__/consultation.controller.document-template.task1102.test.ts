/**
 * TASK-1102 T11 (L-AUTHZ) — the consultation half of the explicit template choice (AC-7) and the
 * three personalization read routes (AC-14). The controller is built bare; the override service is
 * the seam (its own rules are pinned in `document-template-override.service.task1102.test.ts`).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { API_KEY_REQUIRED_SCOPES, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { ConsultationController } from '../consultation.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';
const DOCTOR = 'doc-1';

function build(opts: { serviceAccount?: boolean } = {}) {
  const calls: string[] = [];
  const override = {
    assertSelectableAtOpen: vi.fn(async () => void calls.push('assert')),
    applyChoice: vi.fn(async () => {
      calls.push('apply');
      return { changed: true, version: 7, metadata: { documentTemplateOverride: { slug: 'free_text' } } };
    }),
    listSelectable: vi.fn(async () => ({ data: [], departmentId: 'd', overrideSlug: null })),
    getResolvedTemplate: vi.fn(async () => ({ slug: 'x', resolvedFrom: 'default' })),
    getWritingStyle: vi.fn(async () => ({ resolvedFrom: 'none', profileKind: null, profileId: null, styleApplied: false, rulesApplied: false })),
  };
  const consultationService = {
    getOrCreate: vi.fn(async () => {
      calls.push('open');
      return { id: 'c-1', doctorId: DOCTOR, version: 1, metadata: {} };
    }),
    listSelectableWorkflows: vi.fn(async () => ({ data: [] })),
  };
  const noteGenerationService = { generate: vi.fn(async () => (calls.push('generate'), { generator: 'harness', harnessJobId: 'h-1' })) };
  const consultationJobService = {
    registerHarnessNoteJob: vi.fn(),
    runIdempotent: vi.fn(async (_scope: unknown, _input: unknown, create: () => Promise<unknown>) => ({ value: await create() })),
  };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  Object.assign(controller, {
    documentTemplateOverride: override,
    consultationService,
    noteGenerationService,
    // TASK-1101 OD-4: a started (or non-manual) consultation passes the gate.
    summaryTrigger: { assertRequestable: vi.fn(async () => undefined) },
    consultationJobService,
    cls: {
      get: vi.fn((key: string) =>
        key === 'tenantId'
          ? TENANT
          : key === 'user' && !opts.serviceAccount
            ? { id: DOCTOR }
            : key === 'serviceAccount' && opts.serviceAccount
              ? { id: 'sa-1' }
              : undefined,
      ),
    },
    logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn(), debug: vi.fn() },
    verifyConsultationOwnership: vi.fn(async () => ({ id: 'c-1', doctorId: DOCTOR, patientId: 'p' })),
    verifyConsultationAccess: vi.fn(async () => ({ id: 'c-1', doctorId: DOCTOR, patientId: 'p' })),
  });
  return { controller, override, consultationService, noteGenerationService, calls };
}

describe('POST open — documentTemplateSlug', () => {
  it('validates the choice BEFORE the consultation is created, then sets it, and returns the post-write version', async () => {
    const { controller, override, calls } = build();
    const result = await controller.open({ patientId: 'p', departmentId: 'dept-1', documentTemplateSlug: 'free_text' } as never);
    expect(calls).toEqual(['assert', 'open', 'apply']);
    expect(override.assertSelectableAtOpen).toHaveBeenCalledWith({ doctorId: DOCTOR, requestedDepartmentId: 'dept-1', slug: 'free_text' });
    expect(override.applyChoice).toHaveBeenCalledWith('c-1', 'free_text', { setBy: DOCTOR });
    expect(result).toMatchObject({ id: 'c-1', version: 7, metadata: { documentTemplateOverride: { slug: 'free_text' } } });
  });

  it('a refused choice never creates the consultation', async () => {
    const { controller, override, consultationService } = build();
    override.assertSelectableAtOpen.mockRejectedValueOnce(new BadRequestException({ code: 'TEMPLATE_NOT_SELECTABLE' }));
    await expect(controller.open({ patientId: 'p', documentTemplateSlug: 'nope' } as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(consultationService.getOrCreate).not.toHaveBeenCalled();
  });

  it('null clears after open (nothing to pre-validate); absent touches nothing', async () => {
    const { controller, override, calls } = build();
    await controller.open({ patientId: 'p', documentTemplateSlug: null } as never);
    expect(calls).toEqual(['open', 'apply']);
    expect(override.applyChoice).toHaveBeenCalledWith('c-1', null, { setBy: DOCTOR });

    const fresh = build();
    await fresh.controller.open({ patientId: 'p' } as never);
    expect(fresh.calls).toEqual(['open']);
  });
});

describe('POST :id/summary/async — documentTemplateSlug', () => {
  it('sets the sticky choice before generation, as the consultation`s doctor, with the sectionKeys', async () => {
    const { controller, override, calls } = build();
    await controller.generateSummaryAsync('c-1', { documentTemplateSlug: 'free_text', sectionKeys: ['plan'] } as never);
    expect(calls).toEqual(['apply', 'generate']);
    expect(override.applyChoice).toHaveBeenCalledWith('c-1', 'free_text', { setBy: DOCTOR, sectionKeys: ['plan'], actingUserId: DOCTOR });
  });

  it('a service account acts as the row`s doctor (no actingUserId)', async () => {
    const { controller, override } = build({ serviceAccount: true });
    await controller.generateSummaryAsync('c-1', { documentTemplateSlug: null } as never);
    expect(override.applyChoice).toHaveBeenCalledWith('c-1', null, { setBy: 'sa-1', sectionKeys: undefined });
  });

  it('absent leaves the marker alone; a refused choice starts no generation', async () => {
    const { controller, override, noteGenerationService } = build();
    await controller.generateSummaryAsync('c-1', {} as never);
    expect(override.applyChoice).not.toHaveBeenCalled();

    override.applyChoice.mockRejectedValueOnce(new ForbiddenException({ code: 'TEMPLATE_CHOICE_NOT_ALLOWED' }));
    noteGenerationService.generate.mockClear();
    await expect(controller.generateSummaryAsync('c-1', { documentTemplateSlug: 'x_y' } as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(noteGenerationService.generate).not.toHaveBeenCalled();
  });
});

describe('read routes — access check first (404-over-403), then the service', () => {
  it.each([
    ['getDocumentTemplate', 'getResolvedTemplate'],
    ['listSelectableDocumentTemplates', 'listSelectable'],
    ['getWritingStyle', 'getWritingStyle'],
  ] as const)('%s → verifyConsultationAccess, then %s', async (handler, serviceMethod) => {
    const { controller, override } = build();
    await (controller[handler] as (id: string) => Promise<unknown>).call(controller, 'c-1');
    expect((controller as unknown as { verifyConsultationAccess: ReturnType<typeof vi.fn> }).verifyConsultationAccess).toHaveBeenCalledWith('c-1');
    expect(override[serviceMethod]).toHaveBeenCalledWith('c-1');

    (controller as unknown as { verifyConsultationAccess: ReturnType<typeof vi.fn> }).verifyConsultationAccess.mockRejectedValueOnce(
      new NotFoundException(),
    );
    override[serviceMethod].mockClear();
    await expect((controller[handler] as (id: string) => Promise<unknown>).call(controller, 'c-x')).rejects.toBeInstanceOf(NotFoundException);
    expect(override[serviceMethod]).not.toHaveBeenCalled();
  });

  it('writing-style returns exactly the five provenance fields (never text)', async () => {
    const { controller } = build();
    const result = await controller.getWritingStyle('c-1');
    expect(Object.keys(result).sort()).toEqual(['profileId', 'profileKind', 'resolvedFrom', 'rulesApplied', 'styleApplied']);
  });
});

describe('GET workflows — departmentId', () => {
  it('passes the optional department to the selectable-workflow list', async () => {
    const { controller, consultationService } = build();
    await controller.listSelectableWorkflows('dept-1');
    expect(consultationService.listSelectableWorkflows).toHaveBeenCalledWith('dept-1');
    await controller.listSelectableWorkflows(undefined);
    expect(consultationService.listSelectableWorkflows).toHaveBeenLastCalledWith();
  });
});

describe('decorators (Reflector.getAllAndOverride, as the guards read them)', () => {
  const reflector = new Reflector();
  const read = (key: string, handler: keyof ConsultationController) =>
    reflector.getAllAndOverride(key, [ConsultationController.prototype[handler] as () => unknown, ConsultationController]);

  it.each(['getDocumentTemplate', 'listSelectableDocumentTemplates', 'getWritingStyle'] as const)(
    '%s: JWT (bare authorize + ownership check), API key and service account (session read)',
    (handler) => {
      expect(read(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([]);
      expect(read(API_KEY_REQUIRED_SCOPES, handler)).toEqual(['consultation:session:read']);
      expect(read(SERVICE_ACCOUNT_REQUIRED_SCOPES, handler)).toEqual(['svc:consultation:session:read']);
    },
  );
});
