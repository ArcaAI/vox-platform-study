/**
 * TASK-1047 D2 / OD-4 — PromptTemplate APPROVE screens the template body once, at authoring time.
 *
 *  - The pointer-rendered body is screened under the TEMPLATE's tenant before anything is written.
 *  - A blocking finding refuses the approval: 409 for a verdict on the content, 503 when guardrail
 *    could not answer (fail closed). Nothing is pinned, no version is minted. The one exception, an
 *    audited super-admin override of a medical-scope refusal, is covered by the TASK-1131 test.
 *  - A clean body approves exactly as before.
 */
import { ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptManagementService } from '../prompt-management.service';

const TENANT = 'tenant-1';

const cls = {
  get: vi.fn((key: string) => {
    if (key === 'user') return { id: 'admin-1', roles: [] };
    if (key === 'tenantId') return TENANT;
    if (key === 'userAbility') return { can: () => true };
    return null;
  }),
  set: vi.fn(),
};
const events = { emit: vi.fn() };
const tx = { __tx: true };
const databaseService = { baseClient: { $transaction: vi.fn(async (work: (t: unknown) => unknown) => work(tx)) } };
const templateRepo = { findById: vi.fn(), updateWithVersion: vi.fn() };
const versionRepo = {
  findLatestVersion: vi.fn(async () => null),
  findMaxVersionNumber: vi.fn(async () => 1),
  create: vi.fn(async (v: unknown) => v),
};
const registry = { screenAndRegister: vi.fn(), areGoverned: vi.fn(), currentPolicyVersion: vi.fn(), registerPlatformPieces: vi.fn() };

function template() {
  return {
    id: 'tpl-1',
    tenantId: TENANT,
    name: 'SOAP',
    description: null,
    content: 'Summarise {{transcript}} as SOAP.',
    category: 'SYSTEM',
    status: 'DRAFT',
    variables: null,
    currentVersionNumber: 1,
    approvedVersionNumber: null,
    departmentId: null,
    scope: 'TENANT_DEFAULT',
    ownerUserId: null,
    tags: [],
    resourceStatus: 'ENABLED',
    version: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeService() {
  const positional: unknown[] = [
    templateRepo,
    versionRepo,
    {},
    {},
    events,
    cls,
    databaseService,
    ...Array.from({ length: 12 }, () => undefined),
    registry,
  ];
  return new (PromptManagementService as unknown as new (...args: unknown[]) => PromptManagementService)(...positional);
}

const refused = (code: string) => ({
  passed: false,
  policyVersion: 'pv-1',
  digests: ['d'],
  findings: [{ code, pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r' }],
});

beforeEach(() => {
  vi.clearAllMocks();
  templateRepo.findById.mockResolvedValue(template());
  templateRepo.updateWithVersion.mockImplementation(async (_id: string, entity: unknown) => ({ ...(entity as object), version: 3 }));
});

describe('approveTemplate — authoring-time screening (OD-4)', () => {
  it('screens the pointer-rendered body under the template tenant, then approves a clean body', async () => {
    registry.screenAndRegister.mockResolvedValue({ passed: true, policyVersion: 'pv-1', digests: ['d'], findings: [] });
    const result = await makeService().approveTemplate('tpl-1', { expectedVersion: 2 } as never);
    expect(registry.screenAndRegister).toHaveBeenCalledWith(TENANT, [
      {
        kind: 'TEMPLATE_BODY',
        sourceType: 'PROMPT_VERSION',
        sourceId: 'tpl-1',
        sourceKey: 'body',
        text: 'Summarise [see the transcript data section below] as SOAP.',
      },
    ], { judgeMedicalScope: true });
    expect(result.status).toBe('APPROVED');
    expect(templateRepo.updateWithVersion).toHaveBeenCalled();
  });

  it.each(['PROMPT_SCREENING_INJECTION', 'PROMPT_SCREENING_UNSAFE', 'PROMPT_CONTAINS_PII'])(
    '%s refuses approval with 409 and writes nothing',
    async (code) => {
      registry.screenAndRegister.mockResolvedValue(refused(code));
      const error = await makeService()
        .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        reason: 'PROMPT_SCREENING_REFUSED',
        code,
        findings: [expect.objectContaining({ code })],
      });
      expect(databaseService.baseClient.$transaction).not.toHaveBeenCalled();
      expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalled();
    },
  );

  it('forwards check and regions of a medical-scope refusal into the 409 body', async () => {
    registry.screenAndRegister.mockResolvedValue({
      passed: false,
      policyVersion: 'pv-1',
      digests: ['d'],
      findings: [
        { code: 'PROMPT_SCREENING_UNSAFE', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r', check: 'medical_scope', regions: ['ab12'] },
      ],
    });
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect((error as ConflictException).getResponse()).toMatchObject({
      findings: [expect.objectContaining({ check: 'medical_scope', regions: ['ab12'] })],
    });
  });

  // TASK-1131 AC-1 — the refusal live on 2026-11-01 named the advisory, which had not blocked anything.
  it.each([
    ['PROMPT_SCREENING_UNSAFE', { check: 'medical_scope', regions: ['ab12'] }],
    ['PROMPT_CONTAINS_PII', {}],
    ['PROMPT_SCREENING_INJECTION', {}],
  ])('the top-level code is the first blocking finding (%s), never the advisory listed before it', async (code, extra) => {
    const piece = { pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r' };
    registry.screenAndRegister.mockResolvedValue({
      passed: false,
      policyVersion: 'pv-1',
      digests: ['d'],
      findings: [
        { ...piece, code: 'PROMPT_INJECTION_ADVISORY' },
        { ...piece, code: 'PROMPT_SAFETY_ADVISORY' },
        { ...piece, code, ...extra },
      ],
    });
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    const body = (error as ConflictException).getResponse() as { code: string; findings: Array<{ code: string }> };
    expect(body.code).toBe(code);
    // The advisories stay in the list: reported to the author, just not the reason.
    expect(body.findings.map((finding) => finding.code)).toEqual(['PROMPT_INJECTION_ADVISORY', 'PROMPT_SAFETY_ADVISORY', code]);
  });

  // TASK-1131 AC-B1 — advisories never hold an approval, so the response is the only place the approver sees them.
  it('a passing approve returns its advisories, once per code, as codes and reasons only', async () => {
    const piece = { pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', reason: 'flagged' };
    registry.screenAndRegister.mockResolvedValue({
      passed: true,
      policyVersion: 'pv-1',
      digests: ['a', 'b'],
      findings: [
        { ...piece, digest: 'a'.repeat(64), code: 'PROMPT_INJECTION_ADVISORY' },
        { ...piece, digest: 'b'.repeat(64), code: 'PROMPT_INJECTION_ADVISORY' },
      ],
    });
    const approved = await makeService().approveTemplate('tpl-1', { expectedVersion: 2 } as never);
    expect(approved.screeningAdvisories).toEqual([{ code: 'PROMPT_INJECTION_ADVISORY', reason: 'flagged' }]);
  });

  it('a clean approve carries no advisory field', async () => {
    registry.screenAndRegister.mockResolvedValue({ passed: true, policyVersion: 'pv-1', digests: ['a'], findings: [] });
    const approved = await makeService().approveTemplate('tpl-1', { expectedVersion: 2 } as never);
    expect(approved).not.toHaveProperty('screeningAdvisories');
  });

  it('an unavailable check beside a real verdict is a 409 named after the verdict', async () => {
    const piece = { pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r' };
    registry.screenAndRegister.mockResolvedValue({
      passed: false,
      policyVersion: 'pv-1',
      digests: ['d'],
      findings: [
        { ...piece, code: 'PROMPT_SCREENING_UNAVAILABLE' },
        { ...piece, code: 'PROMPT_CONTAINS_PII' },
      ],
    });
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'PROMPT_CONTAINS_PII' });
  });

  it('an unavailable check with only advisories beside it is a 503: there was no verdict on the content', async () => {
    const piece = { pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r' };
    registry.screenAndRegister.mockResolvedValue({
      passed: false,
      policyVersion: 'pv-1',
      digests: ['d'],
      findings: [
        { ...piece, code: 'PROMPT_INJECTION_ADVISORY' },
        { ...piece, code: 'PROMPT_SCREENING_UNAVAILABLE' },
      ],
    });
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
  });

  // TASK-1131 AC-2.
  it('carries the window counts at the top of the 409 and on the finding when they are known', async () => {
    registry.screenAndRegister.mockResolvedValue({
      passed: false,
      policyVersion: 'pv-1',
      digests: ['d'],
      findings: [
        { code: 'PROMPT_INJECTION_ADVISORY', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r' },
        { code: 'PROMPT_SCREENING_UNSAFE', pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd'.repeat(64), reason: 'r', check: 'medical_scope', regions: ['ab12'], windows: 8, offScopeWindows: 1 },
      ],
    });
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect((error as ConflictException).getResponse()).toMatchObject({
      windows: 8,
      offScopeWindows: 1,
      findings: [expect.anything(), expect.objectContaining({ windows: 8, offScopeWindows: 1 })],
    });
  });

  it('leaves the counts out when guardrail did not report them', async () => {
    registry.screenAndRegister.mockResolvedValue(refused('PROMPT_SCREENING_UNSAFE'));
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    const body = (error as ConflictException).getResponse();
    expect(body).not.toHaveProperty('windows');
    expect(body).not.toHaveProperty('offScopeWindows');
  });

  it('guardrail down refuses approval with 503 PROMPT_SCREENING_UNAVAILABLE (fail closed)', async () => {
    registry.screenAndRegister.mockResolvedValue(refused('PROMPT_SCREENING_UNAVAILABLE'));
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'PROMPT_SCREENING_UNAVAILABLE' });
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  // The API e2e (`agentic-policy.spec.ts`, OD-3) reads a 503 on a tenant-owned approve as "the privilege
  // gate passed": that holds only while the gate runs BEFORE the screen. This pins the order.
  it('a caller without manage:PromptTemplate is refused 403 before the body is screened', async () => {
    const holder = cls.get.getMockImplementation();
    cls.get.mockImplementation((key: string) => {
      if (key === 'user') return { id: 'clinician-1', roles: [] };
      if (key === 'tenantId') return TENANT;
      if (key === 'userAbility') return { can: () => false };
      return null;
    });
    try {
      registry.screenAndRegister.mockResolvedValue(refused('PROMPT_SCREENING_UNAVAILABLE'));
      const error = await makeService()
        .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(registry.screenAndRegister).not.toHaveBeenCalled();
    } finally {
      cls.get.mockImplementation(holder!);
    }
  });

  // RFC 7232 / the house OCC contract (If-Match drift → 412): the precondition is checked before the
  // screen, which writes verdict rows and may call the LLM judge. A stale client used to get 503 (or
  // the screen's 409) and the screen's side effects instead of "refetch".
  it('a stale expectedVersion is 412 before the body is screened', async () => {
    registry.screenAndRegister.mockResolvedValue(refused('PROMPT_SCREENING_UNAVAILABLE'));
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 1 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OptimisticConcurrencyException);
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  // The idempotent APPROVED+pinned short-circuit answers 200 without writing; a stale If-Match must
  // still be told to refetch (owner, 2026-11-20: "make it 412"), not get a silent 200.
  it('a stale expectedVersion on an already APPROVED and pinned template is 412, not the idempotent 200', async () => {
    templateRepo.findById.mockResolvedValue({ ...template(), status: 'APPROVED', approvedVersionNumber: 1 });
    versionRepo.findLatestVersion.mockResolvedValueOnce({ versionNumber: 1 } as never);
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 1 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OptimisticConcurrencyException);
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a current expectedVersion on an already APPROVED and pinned template is still the idempotent 200', async () => {
    templateRepo.findById.mockResolvedValue({ ...template(), status: 'APPROVED', approvedVersionNumber: 1 });
    versionRepo.findLatestVersion.mockResolvedValueOnce({ versionNumber: 1 } as never);
    const response = await makeService().approveTemplate('tpl-1', { expectedVersion: 2 } as never);
    expect(response.status).toBe('APPROVED');
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });
});
