/**
 * TASK-1102 W4 (A1) — the redaction rules a harness-doc start carries come from the AC-9 tier chain:
 * the SAME profile the prompt's style and rules come from (doctor + department → doctor general →
 * department house style → tenant house style), behind both OD-13 gates. The doctor's general
 * report is no longer read directly.
 */
import { describe, expect, it, vi } from 'vitest';

import { resolveHarnessRedactionRules, resolveWritingStyleThroughChain } from '../refinalize-start-context';
import type { ResolvedWritingStyle } from '../../../personalization/contracts';

const TENANT = 'tenant-1';
const RULE = { id: 'r1', type: 'remove', match: 'literal', pattern: 'VIP' };
const HOUSE_RULE = { id: 'h1', type: 'remove', match: 'literal', pattern: 'ward 7' };

const consultation = {
  id: 'c-1',
  tenantId: TENANT,
  doctorId: 'doctor-1',
  departmentId: 'dept-surg',
  parentConsultationId: null,
  metadata: { workflowTier: 'department' },
};

function resolved(overrides: Partial<ResolvedWritingStyle> = {}): ResolvedWritingStyle {
  return {
    resolvedFrom: 'department',
    profileKind: 'house',
    profileId: 'hs-1',
    styleText: 'Surgery voice',
    rulesText: '- Remove "ward 7"',
    rulesOnly: false,
    ...overrides,
  };
}

function deps(style: ResolvedWritingStyle = resolved(), gates = { style: true, redaction: true }) {
  return {
    configResolver: {
      resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: gates.style })),
      resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: gates.redaction })),
    },
    writingStyles: { resolveWritingStyle: vi.fn(async () => style) },
    dnaReportRepository: {
      findLatestForDoctor: vi.fn(async () => ({ id: 'rep-general', tenantId: TENANT })),
      findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT })),
      decryptFieldsFromEntity: vi.fn(async () => ({ styleText: 'Doctor voice', redactionRules: { rules: [RULE] }, reportData: null })),
    },
    houseStyleRepository: {
      findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT, redactionRules: { rules: [HOUSE_RULE] } })),
    },
    secretsService: undefined,
  };
}

describe('resolveHarnessRedactionRules — through the AC-9 chain (W4 A1)', () => {
  it("walks the chain with the consultation's subject and both gates, and returns the RESOLVED profile's rules", async () => {
    const d = deps();

    const rules = await resolveHarnessRedactionRules(d as never, consultation);

    expect(d.writingStyles.resolveWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({
        consultationId: 'c-1',
        tenantId: TENANT,
        doctorId: 'doctor-1',
        departmentId: 'dept-surg',
        workflowTier: 'department',
      }),
      { styleOn: true, redactionOn: true },
    );
    expect(d.configResolver.resolveEffectiveDnaRedactionEnabled).toHaveBeenCalledWith({
      tenantId: TENANT,
      departmentId: 'dept-surg',
      doctorId: 'doctor-1',
    });
    expect(d.houseStyleRepository.findByIdOrNull).toHaveBeenCalledWith('hs-1');
    expect(rules).toEqual([HOUSE_RULE]);
    // the doctor's general report is never read on the chain path
    expect(d.dnaReportRepository.findLatestForDoctor).not.toHaveBeenCalled();
  });

  it("a doctor profile ⇒ that report's rules (by id, not the latest general one)", async () => {
    // a secrets backend wired ⇒ the report is decrypted
    const d = { ...deps(resolved({ resolvedFrom: 'doctor', profileKind: 'doctor', profileId: 'rep-surg' })), secretsService: {} };

    const rules = await resolveHarnessRedactionRules(d as never, consultation);

    expect(d.dnaReportRepository.findByIdOrNull).toHaveBeenCalledWith('rep-surg');
    expect(d.dnaReportRepository.decryptFieldsFromEntity).toHaveBeenCalledWith({ id: 'rep-surg', tenantId: TENANT }, {});
    expect(rules).toEqual([RULE]);
    expect(d.dnaReportRepository.findLatestForDoctor).not.toHaveBeenCalled();
  });

  it('OD-13 S4 — redaction forced while the doctor opted out of style: the rules still apply', async () => {
    const d = deps(resolved({ styleText: null, rulesOnly: true }), { style: false, redaction: true });

    await expect(resolveHarnessRedactionRules(d as never, consultation)).resolves.toEqual([HOUSE_RULE]);
    expect(d.writingStyles.resolveWritingStyle).toHaveBeenCalledWith(expect.anything(), { styleOn: false, redactionOn: true });
  });

  it('the resolved profile has no rules under the gates (rulesText null) ⇒ [] and nothing loaded', async () => {
    const d = deps(resolved({ rulesText: null }), { style: true, redaction: false });

    await expect(resolveHarnessRedactionRules(d as never, consultation)).resolves.toEqual([]);
    expect(d.houseStyleRepository.findByIdOrNull).not.toHaveBeenCalled();
  });

  it("another tenant's row, an unreadable row or malformed rules ⇒ [] (fail-safe)", async () => {
    const foreign = deps();
    foreign.houseStyleRepository.findByIdOrNull.mockResolvedValue({ id: 'hs-1', tenantId: 'tenant-2', redactionRules: { rules: [HOUSE_RULE] } });
    await expect(resolveHarnessRedactionRules(foreign as never, consultation)).resolves.toEqual([]);

    const broken = deps();
    broken.houseStyleRepository.findByIdOrNull.mockRejectedValue(new Error('db down'));
    await expect(resolveHarnessRedactionRules(broken as never, consultation)).resolves.toEqual([]);

    const malformed = deps();
    malformed.houseStyleRepository.findByIdOrNull.mockResolvedValue({ id: 'hs-1', tenantId: TENANT, redactionRules: { rules: [{ nope: 1 }] } });
    await expect(resolveHarnessRedactionRules(malformed as never, consultation)).resolves.toEqual([]);
  });

  it('a gate that throws is off for its half only', async () => {
    const d = deps();
    d.configResolver.resolveEffectiveDnaStyleEnabled.mockRejectedValue(new Error('boom'));

    await resolveHarnessRedactionRules(d as never, consultation);

    expect(d.writingStyles.resolveWritingStyle).toHaveBeenCalledWith(expect.anything(), { styleOn: false, redactionOn: true });
  });

  it('resolver unwired ⇒ the pre-1102 path, unchanged', async () => {
    const d = { ...deps(), writingStyles: undefined, secretsService: {} };

    const rules = await resolveHarnessRedactionRules(d as never, consultation);

    expect(d.dnaReportRepository.findLatestForDoctor).toHaveBeenCalledWith('doctor-1');
    expect(rules).toEqual([RULE]);
  });
});

describe('resolveWritingStyleThroughChain', () => {
  it('returns the resolved style AND the same profile`s structured rules', async () => {
    const d = deps();

    const chain = await resolveWritingStyleThroughChain(d as never, consultation);

    expect(chain).toEqual({ style: resolved(), redactionRules: [HOUSE_RULE] });
  });

  it('unwired gates use the caller`s default (off unless stated)', async () => {
    const d = { ...deps(), configResolver: undefined };

    await resolveWritingStyleThroughChain(d as never, consultation);
    expect(d.writingStyles.resolveWritingStyle).toHaveBeenLastCalledWith(expect.anything(), { styleOn: false, redactionOn: false });

    await resolveWritingStyleThroughChain(d as never, consultation, { unwiredGates: { styleOn: true, redactionOn: true } });
    expect(d.writingStyles.resolveWritingStyle).toHaveBeenLastCalledWith(expect.anything(), { styleOn: true, redactionOn: true });
  });

  it('resolver unwired ⇒ null (the caller keeps its own path)', async () => {
    await expect(resolveWritingStyleThroughChain({ ...deps(), writingStyles: undefined } as never, consultation)).resolves.toBeNull();
  });
});
