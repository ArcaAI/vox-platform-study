/**
 * TASK-1079 round-14 lane V (e) — the live chip filter is CONFIG: `consultation.realtime.entities.stoplist`
 * and `consultation.realtime.entities.minConfidence` (global-kv, open-to-default), merged into the
 * session's entity hygiene beside the selected NER row's own `labelTaxonomy.stoplist`. An unwired or
 * failing settings read degrades to the descriptors' code defaults, never fails the flush.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';
import type { LiveSummaryEntityDto } from '../dto';
import {
  CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT,
  CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY,
  CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT,
  CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY,
} from '../../../settings-registry/descriptors/consultation-realtime.descriptors';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const CID = 'consultation-1079-r14-chips';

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
    routingPolicies: { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault },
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

/** The early `entities` frame of e1-R14A.jsonl (31.8 s) plus the later noise chips. */
const ENTITIES: LiveSummaryEntityDto[] = [
  { text: 'traffic', type: 'DISEASE_DISORDER', confidence: 0.09629172086715698 },
  { text: 'office', type: 'NONBIOLOGICAL_LOCATION', confidence: 0.13174143433570862 },
  { text: 'clear', type: 'LAB_VALUE', confidence: 0.788 },
  { text: 'parents', type: 'FAMILY_HISTORY', confidence: 0.526 },
  { text: 'tightness', type: 'SIGN_SYMPTOM', confidence: 0.938 },
  { text: 'sugars', type: 'SIGN_SYMPTOM', confidence: 0.9 },
] as LiveSummaryEntityDto[];

async function hygieneOf(service: LiveDocumentationService) {
  service.start({ consultationId: CID, tenantId: 't-1' } as never);
  const internals = service as unknown as Internals;
  return { internals, hygiene: await internals.entityHygieneFor(internals.sessions.get(CID)!) };
}

describe('(e) the live chip filter comes from settings', () => {
  it('the code defaults drop the r14 noise chips, beside the NER row’s own stoplist', async () => {
    const { internals, hygiene } = await hygieneOf(buildService());
    expect(hygiene).toMatchObject({ minConfidence: CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT });
    expect(hygiene.stoplist).toEqual(expect.arrayContaining(['sugars', ...CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT]));
    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['tightness']);
  });

  it('the resolved settings win over the code defaults', async () => {
    const resolveEffective = vi.fn(async (key: string) => ({
      value:
        key === CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY ? ['tightness'] : key === CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY ? 0 : undefined,
    }));
    const { internals, hygiene } = await hygieneOf(buildService({ resolveEffective }));
    expect(resolveEffective).toHaveBeenCalledWith(CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY, { tenantId: 't-1' });
    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['traffic', 'office', 'clear', 'parents']);
  });

  it('a failing settings read degrades to the code defaults', async () => {
    const resolveEffective = vi.fn(async () => {
      throw new Error('settings backend down');
    });
    const { internals, hygiene } = await hygieneOf(buildService({ resolveEffective }));
    expect(internals.publishableEntities(ENTITIES, '', true, hygiene).map((e) => e.text)).toEqual(['tightness']);
  });
});
