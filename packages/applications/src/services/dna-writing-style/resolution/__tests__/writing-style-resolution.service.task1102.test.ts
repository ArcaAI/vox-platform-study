import { describe, expect, it, vi, beforeEach } from 'vitest';
import { PipelinePolicyScope, ResourceStatusType } from '@arcaai/domains';
import { DataNotFoundException } from '@arcaai/exceptions';

import { WritingStyleResolutionService } from '../writing-style-resolution.service';
import type { PersonalizationSubject, WritingStyleGates } from '../../../personalization/contracts';

// TASK-1102 T4 — the writing-style tier resolver (AC-8, AC-9, OD-13).
//
// Fake ciphertext: the "secrets" mock base64-decodes, so a profile's ciphertext is just its
// plaintext in base64. That keeps the tests about the CHAIN, not about Vault.
const enc = (text: string): Buffer => Buffer.from(Buffer.from(text, 'utf8').toString('base64'), 'utf8');
const rules = (pattern: string) => ({ rules: [{ id: `r-${pattern}`, type: 'remove', match: 'literal', pattern }] });

const secrets = {
  encrypt: vi.fn(async (plaintext: Buffer) => plaintext.toString('base64')),
  decrypt: vi.fn(async (ciphertext: string) => Buffer.from(ciphertext, 'base64')),
};

function report(id: string, style: string | null, ruleSet: unknown | null, departmentId: string | null = null) {
  return {
    id,
    tenantId: 't-1',
    doctorId: 'dr-1',
    departmentId,
    isLatest: true,
    encryptedStyleText: style === null ? null : enc(style),
    encryptedRedactionRules: ruleSet === null ? null : enc(JSON.stringify(ruleSet)),
  };
}

function house(id: string, scope: PipelinePolicyScope, style: string | null, ruleSet: unknown | null, departmentId: string | null = null) {
  return {
    id,
    tenantId: 't-1',
    scope,
    departmentId,
    isActive: true,
    encryptedStyleText: style === null ? null : enc(style),
    encryptedRedactionRules: ruleSet === null ? null : enc(JSON.stringify(ruleSet)),
  };
}

const subject = (overrides: Partial<PersonalizationSubject> = {}): PersonalizationSubject => ({
  consultationId: 'c-1',
  tenantId: 't-1',
  doctorId: 'dr-1',
  departmentId: 'dept-surg',
  visitTypeKey: 'new-visit',
  workflowTier: 'department',
  ...overrides,
});

const BOTH: WritingStyleGates = { styleOn: true, redactionOn: true };

describe('WritingStyleResolutionService (TASK-1102 T4)', () => {
  let reports: Map<string, ReturnType<typeof report>>;
  let houses: Map<string, ReturnType<typeof house>>;
  let reportRepository: { findFirst: ReturnType<typeof vi.fn>; decryptFieldsFromEntity: ReturnType<typeof vi.fn> };
  let houseStyleRepository: { findActive: ReturnType<typeof vi.fn> };
  let service: WritingStyleResolutionService;

  beforeEach(() => {
    vi.clearAllMocks();
    reports = new Map();
    houses = new Map();
    reportRepository = {
      // The resolver reads the doctor's latest profile with an EXPLICIT tenant filter.
      findFirst: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
        const key = `${filters.tenantId}/${filters.doctorId}/${filters.departmentId ?? ''}`;
        const hit = reports.get(key);
        if (!hit) throw new DataNotFoundException('dnaWritingStyleReport', 'matching filter');
        return hit;
      }),
      decryptFieldsFromEntity: vi.fn(async (entity: ReturnType<typeof report>) => ({
        reportData: null,
        styleText: entity.encryptedStyleText ? Buffer.from(entity.encryptedStyleText.toString('utf8'), 'base64').toString('utf8') : null,
        redactionRules: entity.encryptedRedactionRules
          ? JSON.parse(Buffer.from(entity.encryptedRedactionRules.toString('utf8'), 'base64').toString('utf8'))
          : null,
      })),
    };
    houseStyleRepository = {
      findActive: vi.fn(
        async (tenantId: string, scope: PipelinePolicyScope, departmentId: string | null) =>
          houses.get(`${tenantId}/${scope}/${departmentId ?? ''}`) ?? null,
      ),
    };
    service = new WritingStyleResolutionService(reportRepository as never, houseStyleRepository as never, secrets as never);
  });

  const putReport = (r: ReturnType<typeof report>) => reports.set(`t-1/dr-1/${r.departmentId ?? ''}`, r);
  const putHouse = (h: ReturnType<typeof house>) => houses.set(`t-1/${h.scope}/${h.departmentId ?? ''}`, h);

  describe('gates first (OD-13)', () => {
    it('S2 — the workflow has no DNA step: both gates off ⇒ none, even with a house style', async () => {
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', rules('x'), 'dept-surg'));
      putHouse(house('h-ten', PipelinePolicyScope.TENANT, 'Hospital voice', rules('y')));

      const result = await service.resolveWritingStyle(subject(), { styleOn: false, redactionOn: false });

      expect(result).toEqual({ resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false });
      expect(reportRepository.findFirst).not.toHaveBeenCalled();
      expect(houseStyleRepository.findActive).not.toHaveBeenCalled();
    });

    it('S3 — the doctor opted out (redaction honours the opt-in) ⇒ none', async () => {
      putReport(report('rep-gen', 'My voice', rules('a')));

      const result = await service.resolveWritingStyle(subject(), { styleOn: false, redactionOn: false });

      expect(result.resolvedFrom).toBe('none');
      expect(result.styleText).toBeNull();
      expect(result.rulesText).toBeNull();
    });

    it('S4 — redaction forced while the doctor opted out of style ⇒ rules only, same chain', async () => {
      putReport(report('rep-gen', 'My voice', rules('secret-word')));

      const result = await service.resolveWritingStyle(subject(), { styleOn: false, redactionOn: true });

      expect(result).toEqual({
        resolvedFrom: 'doctor',
        profileKind: 'doctor',
        profileId: 'rep-gen',
        styleText: null,
        rulesText: '- Never write "secret-word".',
        rulesOnly: true,
      });
    });

    it('S4 — a profile with no rules is skipped in rules-only mode; the next tier supplies them', async () => {
      putReport(report('rep-gen', 'My voice', null));
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', rules('dept-word'), 'dept-surg'));

      const result = await service.resolveWritingStyle(subject(), { styleOn: false, redactionOn: true });

      expect(result.resolvedFrom).toBe('department');
      expect(result.profileId).toBe('h-dept');
      expect(result.styleText).toBeNull();
      expect(result.rulesText).toContain('dept-word');
      expect(result.rulesOnly).toBe(true);
    });

    it('style on, redaction off ⇒ style text only', async () => {
      putReport(report('rep-gen', 'My voice', rules('a')));

      const result = await service.resolveWritingStyle(subject(), { styleOn: true, redactionOn: false });

      expect(result.styleText).toBe('My voice');
      expect(result.rulesText).toBeNull();
      expect(result.rulesOnly).toBe(false);
    });
  });

  describe('the chain (AC-9): doctor+department → doctor general → department house → tenant house → none', () => {
    it('doctor + effective department wins over everything', async () => {
      putReport(report('rep-dept', 'Surgery me', rules('a'), 'dept-surg'));
      putReport(report('rep-gen', 'General me', rules('b')));
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', null, 'dept-surg'));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result).toMatchObject({ resolvedFrom: 'doctor', profileKind: 'doctor', profileId: 'rep-dept', styleText: 'Surgery me' });
      // style text and rules come from the SAME profile
      expect(result.rulesText).toContain('"a"');
      expect(result.rulesText).not.toContain('"b"');
    });

    it('doctor general when there is no department-specific profile', async () => {
      putReport(report('rep-gen', 'General me', null));
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', null, 'dept-surg'));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result).toMatchObject({ resolvedFrom: 'doctor', profileId: 'rep-gen', styleText: 'General me', rulesText: null });
    });

    it('department house style when the doctor has no profile', async () => {
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', rules('d'), 'dept-surg'));
      putHouse(house('h-ten', PipelinePolicyScope.TENANT, 'Hospital voice', rules('t')));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result).toMatchObject({ resolvedFrom: 'department', profileKind: 'house', profileId: 'h-dept', styleText: 'Surgery voice' });
      expect(houseStyleRepository.findActive).toHaveBeenCalledWith('t-1', PipelinePolicyScope.DEPARTMENT, 'dept-surg');
    });

    it('tenant hospital style when nothing above resolves', async () => {
      putHouse(house('h-ten', PipelinePolicyScope.TENANT, 'Hospital voice', rules('t')));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result).toMatchObject({ resolvedFrom: 'tenant', profileKind: 'house', profileId: 'h-ten', styleText: 'Hospital voice' });
      expect(houseStyleRepository.findActive).toHaveBeenCalledWith('t-1', PipelinePolicyScope.TENANT, null);
    });

    it('none (skip) when no tier holds a profile', async () => {
      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result).toEqual({ resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false });
    });

    it('no effective department ⇒ the department steps are not consulted', async () => {
      putHouse(house('h-ten', PipelinePolicyScope.TENANT, 'Hospital voice', null));

      const result = await service.resolveWritingStyle(subject({ departmentId: null }), BOTH);

      expect(result.resolvedFrom).toBe('tenant');
      const departmentReads = reportRepository.findFirst.mock.calls.filter(
        ([props]) => (props as { filters: { departmentId: unknown } }).filters.departmentId !== null,
      );
      expect(departmentReads).toHaveLength(0);
      expect(houseStyleRepository.findActive).not.toHaveBeenCalledWith('t-1', PipelinePolicyScope.DEPARTMENT, expect.anything());
    });

    it('no doctor ⇒ starts at the department house style', async () => {
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', null, 'dept-surg'));

      const result = await service.resolveWritingStyle(subject({ doctorId: null }), BOTH);

      expect(result.resolvedFrom).toBe('department');
      expect(reportRepository.findFirst).not.toHaveBeenCalled();
    });

    it('reads the doctor profile with an explicit tenant filter (a doctor in two tenants)', async () => {
      putReport(report('rep-gen', 'General me', null));

      await service.resolveWritingStyle(subject({ departmentId: null }), BOTH);

      expect(reportRepository.findFirst).toHaveBeenCalledWith({
        filters: { tenantId: 't-1', doctorId: 'dr-1', departmentId: null, isLatest: true, resourceStatus: ResourceStatusType.ENABLED },
      });
    });
  });

  describe('never throws', () => {
    it('a failing read is skipped and the walk continues', async () => {
      reportRepository.findFirst.mockRejectedValue(new Error('db down'));
      putHouse(house('h-ten', PipelinePolicyScope.TENANT, 'Hospital voice', null));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result.resolvedFrom).toBe('tenant');
    });

    it('a failing decrypt is skipped and the walk continues', async () => {
      putReport(report('rep-gen', 'General me', null));
      reportRepository.decryptFieldsFromEntity.mockRejectedValue(new Error('vault sealed'));
      putHouse(house('h-dept', PipelinePolicyScope.DEPARTMENT, 'Surgery voice', null, 'dept-surg'));

      const result = await service.resolveWritingStyle(subject(), BOTH);

      expect(result.resolvedFrom).toBe('department');
    });

    it('everything failing resolves none', async () => {
      reportRepository.findFirst.mockRejectedValue(new Error('db down'));
      houseStyleRepository.findActive.mockRejectedValue(new Error('db down'));

      await expect(service.resolveWritingStyle(subject(), BOTH)).resolves.toMatchObject({ resolvedFrom: 'none', styleText: null, rulesText: null });
    });

    it('a malformed subject resolves none', async () => {
      await expect(service.resolveWritingStyle(null as never, BOTH)).resolves.toMatchObject({ resolvedFrom: 'none' });
    });

    it('a malformed rule set yields no rules text but keeps the profile', async () => {
      putReport(report('rep-gen', 'General me', { rules: 'not-a-list' }));

      const result = await service.resolveWritingStyle(subject({ departmentId: null }), BOTH);

      expect(result).toMatchObject({ resolvedFrom: 'doctor', styleText: 'General me', rulesText: null });
    });
  });

  it('the subject carries no profile id: a caller-supplied dnaStyleId cannot select a profile', async () => {
    putReport(report('rep-gen', 'General me', null));
    const withStrayId = { ...subject({ departmentId: null }), dnaStyleId: 'rep-older', profileId: 'rep-older' } as unknown as PersonalizationSubject;

    const result = await service.resolveWritingStyle(withStrayId, BOTH);

    expect(result.profileId).toBe('rep-gen');
  });
});
