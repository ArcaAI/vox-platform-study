/**
 * TASK-1076 — the live view applies the selected NER row's entity hygiene (`_metadata.labelTaxonomy`:
 * stoplist / fillerWords / minChars) on EVERY pass, not only inside the extraction tool: the findings
 * parse, the union sanitise of a failed / no-note flush, and the grounding in the note. The row is
 * read once per flush generation.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';
import { parseImportantFindings } from '../realtime/parse-findings';
import type { LiveSummaryEntityDto } from '../dto';
import {
  CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT,
  CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT,
} from '../../../settings-registry/descriptors/consultation-realtime.descriptors';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const CID = 'consultation-1076-ner';

function buildService(metaData: unknown) {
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
  const resolveDefault = vi.fn(async () => ({ model: { sourceUri: 'blaze999/Medical-NER', metaData } }));
  Object.assign(service as object, {
    routingPolicies: { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault },
    cls: { run: (cb: () => unknown) => cb(), set: vi.fn(), get: vi.fn() },
  });
  return { service, resolveDefault };
}

type Internals = {
  sessions: Map<string, { generation: number }>;
  entityHygieneFor(session: unknown): Promise<Record<string, unknown>>;
  publishableEntities(entities: LiveSummaryEntityDto[], note: string, flushFailed: boolean, hygiene?: unknown): LiveSummaryEntityDto[];
};

const ROW = { labelTaxonomy: { stoplist: ['sugars', 'blood pressure'], minChars: 3 } };
const ENTITIES: LiveSummaryEntityDto[] = [
  { text: 'sugars', type: 'SYMPTOM' },
  { text: 'chest tightness', type: 'SYMPTOM' },
  { text: 'blood pressure', type: 'DIAGNOSTIC_PROCEDURE' },
];

describe('TASK-1076 — the live view applies the NER row hygiene', () => {
  it('the findings parse drops a stoplisted finding', () => {
    const content = JSON.stringify({
      findings: [
        { text: 'sugars', type: 'SYMPTOM' },
        { text: 'chest tightness', type: 'SYMPTOM' },
      ],
    });
    expect(parseImportantFindings(content, 10, { stoplist: ['sugars'] }).map((f) => f.text)).toEqual(['chest tightness']);
  });

  it('the row is read once per flush generation, and its stoplist drops entities on the no-note path', async () => {
    const { service, resolveDefault } = buildService(ROW);
    service.start({ consultationId: CID, tenantId: 't' } as never);
    const internals = service as unknown as Internals;
    const session = internals.sessions.get(CID)!;

    const hygiene = await internals.entityHygieneFor(session);
    await internals.entityHygieneFor(session);
    expect(resolveDefault).toHaveBeenCalledTimes(1);
    // TASK-1079 r14 lane V (e) — the live chip filter's stoplist is merged beside the row's.
    expect(hygiene).toMatchObject({ minChars: 3 });
    expect(hygiene.stoplist).toEqual(expect.arrayContaining(['sugars', 'blood pressure']));
    session.generation += 1;
    await internals.entityHygieneFor(session);
    expect(resolveDefault).toHaveBeenCalledTimes(2);

    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['chest tightness']);
  });

  it('the grounding in the note applies it too', async () => {
    const { service } = buildService(ROW);
    service.start({ consultationId: CID, tenantId: 't' } as never);
    const internals = service as unknown as Internals;
    const hygiene = await internals.entityHygieneFor(internals.sessions.get(CID)!);
    const note = 'Chest tightness for two days. Your sugars are high. Blood pressure 150/95.';
    expect(internals.publishableEntities(ENTITIES, note, false, hygiene).map((e) => e.text)).toEqual(['chest tightness']);
  });

  it('an unresolvable NER selection falls back to the code defaults, never fails the flush', async () => {
    const { service } = buildService(ROW);
    Object.assign(service as object, { routingPolicies: undefined });
    service.start({ consultationId: CID, tenantId: 't' } as never);
    const internals = service as unknown as Internals;
    // TASK-1079 r14 lane V (e) — the code defaults now include the live chip filter's (no row hygiene).
    await expect(internals.entityHygieneFor(internals.sessions.get(CID)!)).resolves.toEqual({
      stoplist: [...CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT],
      minConfidence: CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT,
      // TASK-1092 NL — no script rule (owner: "Do NOT filter any words").
    });
  });
});
