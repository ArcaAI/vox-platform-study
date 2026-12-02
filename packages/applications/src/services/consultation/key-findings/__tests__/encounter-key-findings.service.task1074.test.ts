/**
 * TASK-1074 (key-findings contract) — an encounter's Key Findings are the live entities stored on
 * THAT encounter's live-note snapshot (one LIVE_SOAP_SNAPSHOT row per encounter, its NamedEntity
 * rows), cleaned and located in the note they are served with. Encounter 2's findings never reach
 * encounter 1's note.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { EncounterKeyFindingsService } from '../encounter-key-findings.service';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const SNAPSHOT = { subType: 'LIVE_SOAP_SNAPSHOT' };
const NOTE_1 = '## Allergies\nAllergic to penicillin.\n\n## Plan\nECG and troponin.';

function make(overrides: { routingMeta?: unknown; routingFails?: boolean; entitiesFail?: boolean } = {}) {
  const preSummaries = [
    { id: 'snap-1', encounterSeq: 1, metaData: SNAPSHOT },
    { id: 'snap-2', encounterSeq: 2, metaData: SNAPSHOT },
    { id: 'presum', encounterSeq: 1, metaData: {} },
  ];
  const entitiesByItem: Record<string, Array<{ text: string; className: string }>> = {
    'snap-1': [
      { text: 'penicillin', className: 'DISEASE_DISORDER' },
      { text: 'Penicillin', className: 'DISEASE_DISORDER' },
      { text: 'The patient says the tightness is a bit better today than it was yesterday evening', className: 'SIGN_SYMPTOM' },
      { text: 'troponin', className: 'DIAGNOSTIC_PROCEDURE' },
    ],
    'snap-2': [{ text: 'sugars', className: 'LAB_VALUE' }],
    presum: [{ text: 'should-not-appear', className: 'X' }],
  };
  const contextItems = { findPreSummaries: vi.fn().mockResolvedValue(preSummaries) };
  const namedEntities = {
    findByContextItem: vi.fn(async (id: string) => {
      if (overrides.entitiesFail) throw new Error('db down');
      return entitiesByItem[id] ?? [];
    }),
  };
  const routing = {
    openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: overrides.routingFails
      ? vi.fn().mockRejectedValue(new Error('no election'))
      : vi.fn().mockResolvedValue({
          tenantId: SYSTEM_TENANT_ID,
          model: {
            sourceUri: 'blaze999/Medical-NER',
            metaData: overrides.routingMeta ?? { labelTaxonomy: { lexicon: { MEDICATION: { terms: ['penicillin'], from: ['DISEASE_DISORDER'] } } } },
          },
        }),
  };
  const cls = { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() };
  const service = new EncounterKeyFindingsService(contextItems as never, namedEntities as never, cls as never, routing as never);
  return { service, contextItems, namedEntities };
}

describe('EncounterKeyFindingsService.forNote', () => {
  it('serves only the note`s own encounter`s live entities, cleaned, relabelled and located', async () => {
    const { service, namedEntities } = make();
    const result = await service.forNote({ consultationId: 'c-1', encounterSeq: 1, content: NOTE_1 });
    expect(result?.keyFindingsEncounterSeq).toBe(1);
    expect(result?.keyFindings.map((f) => [f.text, f.type, f.sectionKey])).toEqual([
      ['penicillin', 'MEDICATION', 'allergies'],
      ['troponin', 'DIAGNOSTIC_PROCEDURE', 'plan'],
    ]);
    expect(namedEntities.findByContextItem).toHaveBeenCalledWith('snap-1');
    expect(namedEntities.findByContextItem).not.toHaveBeenCalledWith('snap-2');
    expect(namedEntities.findByContextItem).not.toHaveBeenCalledWith('presum');
  });

  it('encounter 2 gets encounter 2`s findings', async () => {
    const { service } = make();
    const result = await service.forNote({ consultationId: 'c-1', encounterSeq: 2, content: 'Your sugars are high.' });
    expect(result?.keyFindings.map((f) => f.text)).toEqual(['sugars']);
    expect(result?.keyFindingsEncounterSeq).toBe(2);
  });

  it('an encounter with no stored live entities answers an EMPTY list (not absent)', async () => {
    const { service } = make();
    expect(await service.forNote({ consultationId: 'c-1', encounterSeq: 3, content: 'x' })).toEqual({ keyFindings: [], keyFindingsEncounterSeq: 3 });
  });

  it('a note with no encounter answers nothing', async () => {
    const { service } = make();
    expect(await service.forNote({ consultationId: 'c-1', encounterSeq: null, content: NOTE_1 })).toBeNull();
  });

  it('an unresolvable NER election degrades to no label rules, never fails the read', async () => {
    const { service } = make({ routingFails: true });
    const result = await service.forNote({ consultationId: 'c-1', encounterSeq: 1, content: NOTE_1 });
    expect(result?.keyFindings[0]).toMatchObject({ text: 'penicillin', type: 'DISEASE_DISORDER' });
  });

  it('a failed entity read answers nothing (the client keeps what it has)', async () => {
    const { service } = make({ entitiesFail: true });
    expect(await service.forNote({ consultationId: 'c-1', encounterSeq: 1, content: NOTE_1 })).toBeNull();
  });
});

describe('EncounterKeyFindingsService.forNotes (TASK-1079 r14-u — batched read)', () => {
  it('serves N notes with ONE snapshot read, ONE entity read per snapshot and ONE hygiene election', async () => {
    const { service, contextItems, namedEntities } = make();
    const results = await service.forNotes([
      { consultationId: 'c-1', encounterSeq: 1, content: NOTE_1 },
      { consultationId: 'c-1', encounterSeq: 1, content: NOTE_1 },
      { consultationId: 'c-1', encounterSeq: 2, content: 'Your sugars are high.' },
      { consultationId: 'c-1', encounterSeq: null, content: 'x' },
    ]);
    expect(results.map((r) => r?.keyFindingsEncounterSeq ?? null)).toEqual([1, 1, 2, null]);
    expect(results[0]?.keyFindings.map((f) => f.text)).toEqual(['penicillin', 'troponin']);
    expect(contextItems.findPreSummaries).toHaveBeenCalledTimes(1);
    expect(namedEntities.findByContextItem).toHaveBeenCalledTimes(2);
  });
});
