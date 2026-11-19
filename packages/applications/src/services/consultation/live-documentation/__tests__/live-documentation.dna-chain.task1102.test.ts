/**
 * TASK-1102 W4 (A1) — the live HANDOFF's `dna_style_text` / `dna_redaction_rules` come from the AC-9
 * tier chain (the profile the async harness prompt uses), not from the doctor's general report.
 */
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-1';
const HOUSE_RULE = { id: 'h1', type: 'remove', match: 'literal', pattern: 'ward 7' };
const consultation = { id: 'c-1', tenantId: TENANT, doctorId: 'dr-1', departmentId: 'dept-surg', parentConsultationId: null, metadata: {} };

type DnaInternals = { resolveHandoffDnaContext(c: unknown): Promise<Record<string, unknown>> };

function service(fields: Record<string, unknown>): DnaInternals {
  const instance = Object.create(LiveDocumentationService.prototype) as Record<string, unknown>;
  Object.assign(instance, { logger: new Logger('test') }, fields);
  return instance as unknown as DnaInternals;
}

function fixture(style: Record<string, unknown>) {
  return {
    dnaReportRepository: {
      findLatestForDoctor: vi.fn(async () => ({ id: 'rep-general', tenantId: TENANT })),
      findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT })),
      decryptFieldsFromEntity: vi.fn(async () => ({ styleText: 'General voice', redactionRules: null, reportData: null })),
    },
    houseStyleRepository: { findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT, redactionRules: { rules: [HOUSE_RULE] } })) },
    secretsService: undefined,
    configResolver: {
      resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true })),
      resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: true })),
    },
    writingStyles: { resolveWritingStyle: vi.fn(async () => style) },
  };
}

describe('live handoff DNA context through the tier chain (W4 A1)', () => {
  it('a department house style supplies the text AND the rules; no doctor-report id is stamped', async () => {
    const f = fixture({
      resolvedFrom: 'department',
      profileKind: 'house',
      profileId: 'hs-surg',
      styleText: 'Surgery voice',
      rulesText: '- Remove "ward 7"',
      rulesOnly: false,
    });

    const context = await service(f).resolveHandoffDnaContext(consultation);

    expect(f.writingStyles.resolveWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: 'c-1', doctorId: 'dr-1', departmentId: 'dept-surg' }),
      { styleOn: true, redactionOn: true },
    );
    expect(context).toMatchObject({ dna_style_text: 'Surgery voice', dna_redaction_rules: [HOUSE_RULE] });
    expect(context.dna_redaction_rules_text).toEqual(expect.stringContaining('ward 7'));
    expect(context).not.toHaveProperty('dna_style_id');
    expect(f.dnaReportRepository.findLatestForDoctor).not.toHaveBeenCalled();
  });

  it("a doctor profile stamps that report's id beside its text", async () => {
    const f = fixture({
      resolvedFrom: 'doctor',
      profileKind: 'doctor',
      profileId: 'rep-surg',
      styleText: 'Dept voice',
      rulesText: null,
      rulesOnly: false,
    });

    const context = await service(f).resolveHandoffDnaContext(consultation);

    // TASK-1181 OD-14 — no rules authored ⇒ the rules TEXT is '' (the rule objects stay absent).
    expect(context).toEqual({ dna_style_text: 'Dept voice', dna_style_id: 'rep-surg', dna_redaction_rules_text: '' });
  });

  it("nothing resolved ⇒ both DNA texts '' and nothing else (TASK-1181 OD-14)", async () => {
    const f = fixture({ resolvedFrom: 'none', profileKind: null, profileId: null, styleText: null, rulesText: null, rulesOnly: false });

    await expect(service(f).resolveHandoffDnaContext(consultation)).resolves.toEqual({ dna_style_text: '', dna_redaction_rules_text: '' });
  });

  it('resolver unwired ⇒ the pre-1102 path (the latest report)', async () => {
    const f = { ...fixture({}), writingStyles: undefined, secretsService: {} };

    const context = await service(f).resolveHandoffDnaContext(consultation);

    expect(f.dnaReportRepository.findLatestForDoctor).toHaveBeenCalledWith('dr-1');
    expect(context).toMatchObject({ dna_style_text: 'General voice', dna_style_id: 'rep-general' });
  });
});
