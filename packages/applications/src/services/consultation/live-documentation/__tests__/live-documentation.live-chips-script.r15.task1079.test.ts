/**
 * TASK-1079 round-15 lane V (f) — Malayalam-script chips in the ml-en run (`mlen-R15ML.jsonl`, the
 * `entities` frames: "ാധി", "ാപ്പ", "വിരുത്താടുക" …) beside an English note. The session's entity hygiene
 * sets `latinScriptOnly` while the platform output language (`consultation.summary.outputLanguage`) is
 * English — the owner's English-only rule — so a chip in another script is not published.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';
import type { LiveSummaryEntityDto } from '../dto';
import { CONSULTATION_OUTPUT_LANGUAGE_KEY } from '../../../settings-registry/descriptors/consultation-output-language.descriptors';

const CID = 'consultation-1079-r15-chips';

function buildService(settings?: { resolveEffective: (key: string, ctx: unknown) => Promise<{ value: unknown }> }) {
  const cache = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
  const service = new LiveDocumentationService(
    { axiosRef: { post: vi.fn() }, post: vi.fn() } as never,
    { get: vi.fn() } as never,
    cache as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
  );
  const resolveDefault = vi.fn(async () => ({ model: { sourceUri: 'blaze999/Medical-NER', metaData: { labelTaxonomy: { stoplist: ['sugars'] } } } }));
  Object.assign(service as object, {
    routingPolicies: { resolveDefault },
    cls: { run: (cb: () => unknown) => cb(), set: vi.fn(), get: vi.fn() },
    ...(settings ? { effectiveSettings: settings } : {}),
  });
  return service;
}

type Internals = {
  sessions: Map<string, { generation: number }>;
  entityHygieneFor(session: unknown): Promise<Record<string, unknown>>;
  publishableEntities(entities: LiveSummaryEntityDto[], note: string, flushFailed: boolean, hygiene?: unknown): LiveSummaryEntityDto[];
};

const ENTITIES: LiveSummaryEntityDto[] = [
  { text: 'ാധി', type: 'THERAPEUTIC_PROCEDURE', confidence: 0.33 },
  { text: 'വിരുത്താടുക', type: 'FAMILY_HISTORY', confidence: 0.4 },
  { text: 'chest pain', type: 'SIGN_SYMPTOM', confidence: 0.9 },
] as LiveSummaryEntityDto[];

async function hygieneOf(service: LiveDocumentationService) {
  service.start({ consultationId: CID, tenantId: 't-1' } as never);
  const internals = service as unknown as Internals;
  return { internals, hygiene: await internals.entityHygieneFor(internals.sessions.get(CID)!) };
}

describe('(f) an English note publishes no other script’s chip', () => {
  it('English (the code default): the Malayalam-script chips are dropped', async () => {
    const { internals, hygiene } = await hygieneOf(buildService());
    expect(hygiene).toMatchObject({ latinScriptOnly: true });
    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['chest pain']);
  });

  it('a non-English platform output language: script is not judged', async () => {
    const resolveEffective = vi.fn(async (key: string) => ({ value: key === CONSULTATION_OUTPUT_LANGUAGE_KEY ? 'ml' : undefined }));
    const { internals, hygiene } = await hygieneOf(buildService({ resolveEffective }));
    expect(hygiene.latinScriptOnly).toBeFalsy();
    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['ാധി', 'വിരുത്താടുക', 'chest pain']);
  });
});
