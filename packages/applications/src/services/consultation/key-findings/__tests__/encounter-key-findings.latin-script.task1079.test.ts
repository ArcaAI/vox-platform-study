/**
 * TASK-1079 r15 (lane K2) dropped a Key Finding in another script while the note's output language was
 * English. TASK-1092 NL (owner directive 2026-10-22: "For English transcription, we accept the
 * Malayalam-mixed text as a model limitation. Do NOT filter any words.") retires that rule: a
 * Malayalam-script finding is served like any other, whatever the output language, and the settings
 * plane is not consulted for it.
 */
import { describe, expect, it, vi } from 'vitest';
import { EncounterKeyFindingsService } from '../encounter-key-findings.service';

// The note is English (the platform default output language) and carries the ml-en ASR's Malayalam word.
const NOTE = '## Symptoms\nFever and പനി for two days.\n\n## Plan\nParacetamol.';

function make() {
  const contextItems = {
    findPreSummaries: vi.fn().mockResolvedValue([{ id: 'snap-1', encounterSeq: 1, metaData: { subType: 'LIVE_SOAP_SNAPSHOT' } }]),
  };
  const namedEntities = {
    findByContextItem: vi.fn().mockResolvedValue([
      { text: 'Fever', className: 'SIGN_SYMPTOM' },
      { text: 'പനി', className: 'SIGN_SYMPTOM' },
    ]),
  };
  const cls = { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : undefined)) };
  const service = new EncounterKeyFindingsService(contextItems as never, namedEntities as never, cls as never, undefined);
  return service;
}

const texts = async (service: EncounterKeyFindingsService) =>
  (await service.forNote({ consultationId: 'c-1', encounterSeq: 1, content: NOTE }))?.keyFindings.map((finding) => finding.text);

describe('EncounterKeyFindingsService — Malayalam-mixed findings pass through (TASK-1092 NL)', () => {
  it('keeps a Malayalam-script finding beside the English one, verbatim', async () => {
    expect(await texts(make())).toEqual(['Fever', 'പനി']);
  });
});
