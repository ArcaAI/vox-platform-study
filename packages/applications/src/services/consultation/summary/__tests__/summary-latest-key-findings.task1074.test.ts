/**
 * TASK-1074 (key-findings contract) — `GET consultations/:id/summary/latest` serves the note's own
 * encounter's Key Findings (`keyFindings` + `keyFindingsEncounterSeq`), optional and additive.
 * Absent when the per-encounter read is unavailable, so an older client keeps its cache.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { SummaryService } from '../summary.service';
import { HARNESS_DRAFT_SUBTYPE } from '../../harness/harness-draft.constants';
import { EncounterKeyFindingsService } from '../../key-findings/encounter-key-findings.service';

const TENANT = '50000000-0000-0000-0000-000000001074';
const CID = '0199a000-0000-7000-8000-000000001074';
const CONTENT = '## Allergies\nAllergic to penicillin.\n\n## Plan\nReview in four weeks.';

function latestService(keyFindings: Partial<EncounterKeyFindingsService> | null, encounterSeq: number | null = 2) {
  const entity = {
    id: 'note-1',
    consultationId: CID,
    type: 'summary',
    content: CONTENT,
    dnaWritingStyleId: null,
    createdAt: new Date('2026-10-18T04:00:00.000Z'),
    updatedAt: new Date('2026-10-18T04:00:00.000Z'),
    version: 3,
    currentVersionNumber: 1,
    encounterSeq,
    metaData: { subType: HARNESS_DRAFT_SUBTYPE },
  };
  // `moduleRef` is the LAST constructor parameter.
  const args: unknown[] = new Array(SummaryService.length).fill(undefined);
  args[0] = { findLatestModifiedSummary: vi.fn().mockResolvedValue(null), findLatestRawSummary: vi.fn().mockResolvedValue(entity) };
  args[1] = { findById: vi.fn(async () => null) };
  args[5] = { get: vi.fn(() => undefined) };
  args[6] = { emit: vi.fn() };
  args[7] = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : null)), set: vi.fn(), run: vi.fn((cb: () => unknown) => cb()) };
  args[SummaryService.length - 1] = {
    get: vi.fn((token: unknown) => {
      if (token === EncounterKeyFindingsService && keyFindings) return keyFindings;
      throw new Error('not provided');
    }),
  };
  return new (SummaryService as unknown as new (...a: unknown[]) => SummaryService)(...args);
}

describe('GET summary/latest — keyFindings', () => {
  it('serves the note`s encounter`s findings, located in THIS content', async () => {
    const forNote = vi.fn().mockResolvedValue({
      keyFindings: [{ text: 'penicillin', type: 'MEDICATION', start: 25, end: 35, sectionKey: 'allergies' }],
      keyFindingsEncounterSeq: 2,
    });
    const response = (await latestService({ forNote } as never).getLatestSummary(CID))!;
    expect(response.keyFindings).toEqual([{ text: 'penicillin', type: 'MEDICATION', start: 25, end: 35, sectionKey: 'allergies' }]);
    expect(response.keyFindingsEncounterSeq).toBe(2);
    expect(forNote).toHaveBeenCalledWith(expect.objectContaining({ consultationId: CID, encounterSeq: 2, content: CONTENT }));
    // The sections the response carries are the ones the findings are keyed against.
    expect(forNote.mock.calls[0][0].sections.map((s: { sectionKey: string }) => s.sectionKey)).toEqual(['allergies', 'plan']);
  });

  it('absent when the key-findings read answers nothing', async () => {
    const response = (await latestService({ forNote: vi.fn().mockResolvedValue(null) } as never).getLatestSummary(CID))!;
    expect(response).not.toHaveProperty('keyFindings');
    expect(response).not.toHaveProperty('keyFindingsEncounterSeq');
  });

  it('absent (and the note still served) when the service is not provided or throws', async () => {
    expect(await latestService(null).getLatestSummary(CID)).not.toHaveProperty('keyFindings');
    const throwing = latestService({ forNote: vi.fn().mockRejectedValue(new Error('boom')) } as never);
    expect((await throwing.getLatestSummary(CID))!.content).toBe(CONTENT);
  });
});
