/**
 * A note's coverage gaps for its reviewers.
 *
 *  - the pure mapper derives `category` / `safetyCritical` from the fact kind a missing-fact gap
 *    names, or from the deterministic check that raised the gap (allergy agent, dosed drug, vital
 *    reading, a number's unit, the section it sits in);
 *  - gaps sort safety-critical first, then in the note's section order;
 *  - the service reads + decrypts the stored report for a NOTE item only, 404 for anything else or
 *    another tenant's row, gates the admin plane first, and audits counts only — never gap text.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemType, SysEventType } from '@arcaai/domains';
import { ConsultationHistoryService } from '../consultation-history.service';
import { buildNoteCoverageGaps, categorizeCoverageGap } from '../note-coverage-gaps';

const report = (gaps: Array<Record<string, unknown>>, status = 'gaps') => ({
  schema: 'hope.note_coverage.v1',
  status,
  repairPasses: 1,
  criticalFacts: { total: 3, present: 1, missing: ['E1-F2'] },
  numbers: { total: 2, matched: 1, unsupported: 1 },
  citations: { total: 4, resolved: 3, unresolved: ['S99'] },
  gaps,
});

const NOTE = [
  '## History',
  'Cough for 3 days. [S1]',
  '',
  '## Medications & Allergies',
  'Allergic to allopurinol. [S7]',
  '',
  '## Examination',
  'BP 110/60.',
].join('\n');

describe('categorizeCoverageGap', () => {
  it.each([
    [{ kind: 'missing_fact', detail: 'allergy fact is not stated in the note: penicillin.' }, 'allergy'],
    [{ kind: 'missing_fact', detail: 'medication fact is not stated in the note: metformin; 500 mg.' }, 'medication'],
    [{ kind: 'missing_fact', detail: 'dose_change fact is not stated in the note: amlodipine.' }, 'medication'],
    [{ kind: 'missing_fact', detail: 'vital fact is not stated in the note: 152/94.' }, 'vital'],
    [{ kind: 'missing_fact', detail: 'diagnosis fact is not stated in the note: gout.' }, 'other'],
    [
      {
        kind: 'ungrounded',
        sectionKey: 'medications_allergies',
        detail: 'Medications & Allergies states an allergy to allopurinol, but S7 does not state it.',
      },
      'allergy',
    ],
    [{ kind: 'ungrounded', sectionKey: 'plan', detail: 'Plan states metformin with a dose, which no source names.' }, 'medication'],
    [
      {
        kind: 'ungrounded',
        sectionKey: 'examination',
        detail: "Examination states BP 110/60 as this visit's reading, but E2's transcript states BP 152/94.",
      },
      'vital',
    ],
    [
      { kind: 'ungrounded', sectionKey: 'examination', detail: "Examination states pulse 70 from an earlier reading but not this visit's pulse 88." },
      'vital',
    ],
    [{ kind: 'number_mismatch', sectionKey: 'examination', detail: '110/60 mmhg in Examination is not supported by the sources it cites.' }, 'vital'],
    [{ kind: 'number_mismatch', sectionKey: 'plan', detail: '500 mg in Plan is not supported by the sources it cites.' }, 'medication'],
    [{ kind: 'number_mismatch', sectionKey: 'results', detail: '7.2 mmol/l in Results is not supported by the sources it cites.' }, 'other'],
    [{ kind: 'number_mismatch', sectionKey: 'vitals', detail: '98 % in Vitals is not supported by the sources it cites.' }, 'vital'],
    [{ kind: 'unresolved_citation', sectionKey: 'allergies', detail: 'Citation S99 in Allergies does not resolve.' }, 'allergy'],
    [{ kind: 'unresolved_citation', sectionKey: 'history', detail: 'Citation S99 in History does not resolve.' }, 'other'],
    [{ kind: 'ledger_unavailable', detail: 'The fact ledger was not available, so the note was not checked.' }, 'other'],
  ])('%o -> %s', (gap, category) => {
    expect(categorizeCoverageGap(gap as never)).toBe(category);
  });
});

describe('buildNoteCoverageGaps', () => {
  const base = { noteId: 'note-1', consultationId: 'c-1', encounterSeq: 2 };

  it('maps, titles from the note, sorts safety-critical first then section order, and counts', () => {
    const out = buildNoteCoverageGaps({
      ...base,
      noteContent: NOTE,
      report: report([
        { kind: 'missing_fact', factId: 'E1-F1', sectionKey: 'history', detail: 'complaint fact is not stated in the note: fever.' },
        { kind: 'number_mismatch', sectionKey: 'examination', detail: '110/60 mmhg in Examination is not supported by the sources it cites.' },
        {
          kind: 'ungrounded',
          sectionKey: 'medications_allergies',
          detail: 'Medications & Allergies states an allergy to allopurinol, but S7 does not state it.',
        },
        { kind: 'unresolved_citation', sectionKey: 'history', detail: 'Citation S99 E1 in History does not resolve.' },
      ]),
    });
    expect(out).toMatchObject({ noteId: 'note-1', consultationId: 'c-1', encounterSeq: 2, available: true, reviewRequired: true });
    expect(out.counts).toEqual({ total: 4, safetyCritical: 2 });
    expect(out.gaps.map((g) => [g.kind, g.category, g.safetyCritical, g.sectionKey])).toEqual([
      ['ungrounded', 'allergy', true, 'medications_allergies'],
      ['number_mismatch', 'vital', true, 'examination'],
      ['missing_fact', 'other', false, 'history'],
      ['unresolved_citation', 'other', false, 'history'],
    ]);
    expect(out.gaps[0]).toMatchObject({
      sectionTitle: 'Medications & Allergies',
      detail: 'Medications & Allergies states an allergy to allopurinol, but S7 does not state it.',
      source: 'S7',
    });
    expect(out.gaps[3].source).toBe('S99 E1');
    expect(out.gaps[2].source).toBeNull();
  });

  it('a section the note does not carry gets a title from its key; a gap with no section has null title and sorts last', () => {
    const out = buildNoteCoverageGaps({
      ...base,
      noteContent: NOTE,
      report: report([
        { kind: 'ledger_unavailable', detail: 'The fact ledger was not available, so the note was not checked.' },
        { kind: 'missing_fact', sectionKey: 'follow_up', detail: 'follow_up fact is not stated in the note: review in 2 weeks.' },
      ]),
    });
    expect(out.gaps.map((g) => [g.sectionKey, g.sectionTitle])).toEqual([
      ['follow_up', 'Follow up'],
      [null, null],
    ]);
  });

  it('no report, or one that does not match the contract, is unavailable with no gaps', () => {
    for (const r of [null, { schema: 'nope' }]) {
      expect(buildNoteCoverageGaps({ ...base, noteContent: NOTE, report: r })).toEqual({
        ...base,
        available: false,
        status: null,
        reviewRequired: false,
        counts: { total: 0, safetyCritical: 0 },
        gaps: [],
        promptSources: null,
      });
    }
  });

  it('a complete report is available, nothing to review', () => {
    const out = buildNoteCoverageGaps({ ...base, noteContent: null, report: report([], 'complete') });
    expect(out).toMatchObject({ available: true, reviewRequired: false, counts: { total: 0, safetyCritical: 0 }, gaps: [] });
  });
});

// ── Service ──────────────────────────────────────────────────────────────────────────────────

const TENANT = 'tenant-a';
const CID = 'cons-1';
const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };
const events = { emit: vi.fn() };
const roleAssignments = { findAll: vi.fn(async () => [] as unknown[]) };
const consultations = { findByIdOrNull: vi.fn() };
const contextItems = { findEncounterArtifact: vi.fn(), findByIdOrNull: vi.fn() };
const reads = { findItem: vi.fn(), readContents: vi.fn() };
const summaryMetas = { findByContextItem: vi.fn(), decryptFieldsFromEntity: vi.fn() };
const secrets = { encrypt: vi.fn(), decrypt: vi.fn() };

const GAP_TEXT = 'Medications & Allergies states an allergy to allopurinol, but S7 does not state it.';

function makeService(): ConsultationHistoryService {
  return new ConsultationHistoryService(
    consultations as never,
    {} as never,
    {} as never,
    contextItems as never,
    {} as never,
    reads as never,
    events as never,
    cls as never,
    roleAssignments as never,
    undefined,
    undefined,
    undefined,
    undefined,
    summaryMetas as never,
    secrets as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = { id: 'sadmin-1', roles: ['SUPER_ADMIN'] };
  consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: TENANT });
  reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
  reads.readContents.mockResolvedValue(new Map([['note-1', NOTE]]));
  contextItems.findByIdOrNull.mockResolvedValue({ id: 'note-1', encounterSeq: 2 });
  summaryMetas.findByContextItem.mockResolvedValue({ id: 'meta-1', encryptedCoverageReport: 'vault:v1:abc' });
  summaryMetas.decryptFieldsFromEntity.mockResolvedValue({
    citationsMap: null,
    guardrailDecisions: null,
    redactionManifest: null,
    coverageReport: report([{ kind: 'ungrounded', sectionKey: 'medications_allergies', detail: GAP_TEXT }]),
  });
});

describe('ConsultationHistoryService.getNoteCoverageGaps', () => {
  it('BUG-068: adds the warn-only unstated facts from the note’s own encounter ledger', async () => {
    const ledger = {
      schema: 'hope.fact_ledger.v1',
      consultationId: CID,
      encounterSeq: 2,
      inputDigest: 'sha256:x',
      sources: [{ segmentId: 'seg-1', versionNumber: 1, label: 'S50' }],
      attachmentSources: [],
      agent: { slug: 'fact-ledger-extraction', version: 2 },
      model: 'm',
      createdAt: '2026-11-06T00:00:00.000Z',
      facts: [
        {
          factId: 'E2-F1',
          key: 'complaint:knee_swelling',
          kind: 'complaint',
          statement: 'Knee swelling',
          critical: false,
          numbers: [],
          aliases: [],
          citations: ['seg-1'],
        },
      ],
      stats: { segmentCount: 1, attachmentCount: 0, factCount: 1, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
    };
    contextItems.findEncounterArtifact.mockResolvedValue({ id: 'ledger-2' });
    reads.readContents.mockImplementation(
      async (_tenant: string, ids: string[]) => new Map([[ids[0], ids[0] === 'ledger-2' ? JSON.stringify(ledger) : NOTE]]),
    );

    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false });

    expect(contextItems.findEncounterArtifact).toHaveBeenCalledWith(CID, ContextItemType.FACT_LEDGER, 2);
    expect(out.gaps.at(-1)).toMatchObject({ kind: 'unstated_fact', detail: 'complaint may not be in the note: Knee swelling' });
  });

  it('BUG-068: a ledger read that fails leaves the stored gaps as they are', async () => {
    contextItems.findEncounterArtifact.mockRejectedValue(new Error('vault down'));

    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false });

    expect(out.available).toBe(true);
    expect(out.gaps.map((gap) => gap.kind)).toEqual(['ungrounded']);
  });

  it('decrypts the stored report and audits counts only', async () => {
    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: true });
    expect(out).toMatchObject({ noteId: 'note-1', consultationId: CID, encounterSeq: 2, available: true, counts: { total: 1, safetyCritical: 1 } });
    expect(summaryMetas.decryptFieldsFromEntity).toHaveBeenCalledWith(expect.objectContaining({ id: 'meta-1' }), secrets);
    expect(events.emit).toHaveBeenCalledWith(
      SysEventType.ResourceViewed,
      expect.objectContaining({
        data: expect.objectContaining({ view: 'note_coverage_gaps', contextItemId: 'note-1', available: true, gapCount: 1, safetyCriticalCount: 1 }),
      }),
    );
    expect(JSON.stringify(events.emit.mock.calls)).not.toContain('allopurinol');
  });

  it('BUG-440 — returns what the prompt held from the stored report', async () => {
    const promptSources = {
      encounters: [
        { seq: 1, segmentCount: 412, rendered: 'ledger_cited' },
        { seq: 2, segmentCount: 188, rendered: 'verbatim' },
      ],
      resultCount: 0,
      attachmentTranscriptCount: 1,
    };
    summaryMetas.decryptFieldsFromEntity.mockResolvedValue({ coverageReport: { ...report([], 'complete'), promptSources } });
    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false });
    expect(out).toMatchObject({ available: true, status: 'complete', promptSources });
  });

  it('BUG-440 — a report stored before the field reads back with promptSources null', async () => {
    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false });
    expect(out).toMatchObject({ available: true, status: 'gaps', promptSources: null });
    expect(out.counts.total).toBe(1);
  });

  it('BUG-440 — a stored report with text in promptSources serves nothing of it', async () => {
    const leak = 'Patient reports chest pain.';
    summaryMetas.decryptFieldsFromEntity.mockResolvedValue({
      coverageReport: {
        ...report([], 'complete'),
        promptSources: {
          encounters: [{ seq: 1, segmentCount: 1, rendered: 'verbatim', content: leak }],
          resultCount: 0,
          attachmentTranscriptCount: 0,
        },
      },
    });
    const out = await makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false });
    expect(out).toMatchObject({ available: false, promptSources: null });
    expect(JSON.stringify(out)).not.toContain(leak);
  });

  it('a note with no stored report is 200-shaped unavailable', async () => {
    summaryMetas.findByContextItem.mockResolvedValue({ id: 'meta-1', encryptedCoverageReport: null });
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false })).resolves.toMatchObject({
      available: false,
      gaps: [],
      promptSources: null,
    });
    summaryMetas.findByContextItem.mockResolvedValue(null);
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false })).resolves.toMatchObject({ available: false, gaps: [] });
    expect(summaryMetas.decryptFieldsFromEntity).not.toHaveBeenCalled();
  });

  it('an item that is not a NOTE is 404', async () => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: CID, type: ContextItemType.CASE_NOTE, currentVersionNumber: 1 });
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: true })).rejects.toBeInstanceOf(NotFoundException);
  });

  it("another consultation's item, and another tenant's consultation, are 404", async () => {
    reads.findItem.mockResolvedValue({ id: 'note-1', consultationId: 'other', type: ContextItemType.RAW_SUMMARY, currentVersionNumber: 1 });
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: true })).rejects.toBeInstanceOf(NotFoundException);
    consultations.findByIdOrNull.mockResolvedValue({ id: CID, tenantId: 'tenant-b' });
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: false })).rejects.toBeInstanceOf(NotFoundException);
    expect(summaryMetas.findByContextItem).not.toHaveBeenCalled();
  });

  it('admin plane: a doctor is 403 before any row is read', async () => {
    clsStore.user = { id: 'doctor-1', roles: ['DOCTOR'] };
    await expect(makeService().getNoteCoverageGaps(CID, 'note-1', { admin: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(consultations.findByIdOrNull).not.toHaveBeenCalled();
  });
});
