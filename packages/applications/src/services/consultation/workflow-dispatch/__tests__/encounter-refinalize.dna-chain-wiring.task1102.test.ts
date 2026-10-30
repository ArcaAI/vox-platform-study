/**
 * TASK-1102 W4 (A1 follow-up) — the re-finalisation harness-doc start resolves its redaction rules
 * through the AC-9 tier chain, so the service must hand the chain its two collaborators (the
 * writing-style resolver and the house-style repository). Unwired, the start would fall back to the
 * doctor's general report and miss a department house style.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';

const TENANT = 'tenant-1102';
const CID = 'c-refinalize';
const FT = 'ft-1';
const HOUSE_RULE = { id: 'h1', type: 'remove', match: 'literal', pattern: 'ward 7' };

function build() {
  const consultation = {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'IDLE',
    processingReason: null,
    currentEncounterSeq: 2,
    segmentSeqHead: 40,
    doctorId: 'doctor-1',
    departmentId: 'dept-surg',
    patientId: 'patient-1',
    parentConsultationId: null,
    metadata: null,
  };
  const item = { id: FT, consultationId: CID, tenantId: TENANT, type: 'FULL_TRANSCRIPT', currentVersionNumber: 3, content: 'E1 … E2 …' };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const configResolver = {
    resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true })),
    resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: true })),
  };
  const dnaReportRepository = {
    findLatestForDoctor: vi.fn(async () => ({ id: 'rep-general', tenantId: TENANT })),
    findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT })),
    decryptFieldsFromEntity: vi.fn(async () => ({ styleText: 'x', redactionRules: { rules: [{ id: 'doctor-rule' }] }, reportData: null })),
  };
  const writingStyles = {
    resolveWritingStyle: vi.fn(async () => ({
      resolvedFrom: 'department',
      profileKind: 'house',
      profileId: 'hs-1',
      styleText: 'Surgery voice',
      rulesText: '- Remove "ward 7"',
      rulesOnly: false,
    })),
  };
  const houseStyleRepository = { findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT, redactionRules: { rules: [HOUSE_RULE] } })) };
  const service = new EncounterRefinalizeService(
    { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
    { findByIdOrNull: vi.fn(async () => item), findFullTranscript: vi.fn(async () => item), findByType: vi.fn(async () => []) } as never,
    harnessGateway as never,
    { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
    { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'p' } }) } as never,
    { supersedeGoverningRun: vi.fn() } as never,
    undefined,
    { setProcessing: vi.fn() } as never,
    configResolver as never,
    dnaReportRepository as never,
    undefined,
    writingStyles as never,
    houseStyleRepository as never,
  );
  return { service, harnessGateway, writingStyles, dnaReportRepository };
}

describe('EncounterRefinalizeService — redaction rules through the tier chain (TASK-1102)', () => {
  it("carries the resolved profile's rules (department house style), not the doctor's general report", async () => {
    const h = build();
    await h.service.onTranscriptionCreated({
      consultationId: CID,
      tenantId: TENANT,
      contextItemId: FT,
      transcriptionSource: 'streaming',
      timestamp: 't',
    } as never);

    expect(h.harnessGateway.start).toHaveBeenCalledTimes(1);
    const ctx = h.harnessGateway.start.mock.calls[0]![1] as { redactionRules: unknown };
    expect(h.writingStyles.resolveWritingStyle).toHaveBeenCalled();
    expect(ctx.redactionRules).toEqual([HOUSE_RULE]);
    expect(h.dnaReportRepository.findLatestForDoctor).not.toHaveBeenCalled();
  });
});
