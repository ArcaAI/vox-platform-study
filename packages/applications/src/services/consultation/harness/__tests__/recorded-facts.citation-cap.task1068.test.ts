/**
 * TASK-1068 (e2e 2026-10-14, consultation 01a13991…): a clinic that repeats the same exchange had
 * "Today's Recorded Facts" cite every repetition — "amlodipine 5mg once daily … started [S6 E1, S14
 * E1, S24 E1, S34 E1, S44 E1, S56 E1, S66 E1, S76 E1]". One citation names at most three labels,
 * the earliest first.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1 } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts } from '../recorded-facts';

const LABELS = ['S6', 'S14', 'S24', 'S34', 'S44', 'S56', 'S66', 'S76'];
const TEXT = 'I am also starting amlodipine 5mg once daily for the blood pressure';

const ledger: FactLedgerV1 = {
  schema: 'hope.fact_ledger.v1',
  consultationId: 'c-1',
  encounterSeq: 1,
  inputDigest: 'sha256:x',
  sources: LABELS.map((label) => ({ segmentId: `seg-${label}`, versionNumber: 1, label })),
  attachmentSources: [],
  agent: { slug: 'fact-ledger-extraction', version: 2 },
  model: 'm',
  createdAt: '2026-10-14T08:40:00.000Z',
  facts: [
    {
      factId: 'E1-F1',
      kind: 'medication',
      key: 'medication:amlodipine',
      statement: 'amlodipine 5mg once daily for the blood pressure started',
      critical: false,
      numbers: [],
      aliases: [],
      citations: LABELS.map((label) => `seg-${label}`),
    },
  ],
  stats: { segmentCount: 8, attachmentCount: 0, factCount: 1, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
};

describe("Today's Recorded Facts — a citation is capped", () => {
  it('names at most three labels, earliest first', () => {
    const block = renderRecordedFacts([{ ledger, current: new Map(LABELS.map((label) => [`seg-${label}`, { versionNumber: 1, text: TEXT }])) }])!;

    expect(block).toContain('- amlodipine 5mg once daily for the blood pressure started [S6 E1, S14 E1, S24 E1]');
    expect(block).not.toContain('S34');
  });
});
