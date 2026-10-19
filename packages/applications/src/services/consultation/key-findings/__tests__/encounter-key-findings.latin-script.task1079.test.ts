/**
 * TASK-1079 r15 (lane K2) — the Key Findings served WITH a note get the live lane's script rule: while
 * the note's output language (`consultation.summary.outputLanguage`, tenant → SYSTEM) is English, a
 * finding in another script (the ml-en run's Malayalam-script chips) is no finding — exactly as
 * `LiveDocumentationService.entityHygieneFor` passes `latinScriptOnly` on the live path.
 */
import { describe, expect, it, vi } from 'vitest';
import { EncounterKeyFindingsService } from '../encounter-key-findings.service';

const NOTE = '## Symptoms\nFever and പനി for two days.\n\n## Plan\nParacetamol.';

function make(settings?: { resolveEffective: ReturnType<typeof vi.fn> }) {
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
  const service = new EncounterKeyFindingsService(contextItems as never, namedEntities as never, cls as never, undefined, settings as never);
  return service;
}

const texts = async (service: EncounterKeyFindingsService) =>
  (await service.forNote({ consultationId: 'c-1', encounterSeq: 1, content: NOTE }))?.keyFindings.map((finding) => finding.text);

describe('EncounterKeyFindingsService — script rule (TASK-1079 r15 K2)', () => {
  it('drops a non-Latin-script finding while the note output language is English', async () => {
    const settings = { resolveEffective: vi.fn().mockResolvedValue({ value: 'en' }) };
    expect(await texts(make(settings))).toEqual(['Fever']);
    expect(settings.resolveEffective).toHaveBeenCalledWith('consultation.summary.outputLanguage', { tenantId: 'tenant-1' });
  });

  it('keeps it when the note is written in another language', async () => {
    expect(await texts(make({ resolveEffective: vi.fn().mockResolvedValue({ value: 'ml' }) }))).toEqual(['Fever', 'പനി']);
  });

  it('applies the English default when the settings graph is unwired', async () => {
    expect(await texts(make())).toEqual(['Fever']);
  });
});
