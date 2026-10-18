/**
 * TASK-1076 item a — a final the STT stream replays (a reattach after a page reload re-subscribes
 * the same session) is ingested ONCE. A replayed utterance used to be appended to the transcript
 * again, so the next turn saw the passage twice and re-wrote it into the note.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const CID = 'consultation-1076';

function buildService() {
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
  const configService = { get: vi.fn().mockImplementation((k: string) => (k === 'LIVE_DOC_MIN_INTERVAL_MS' ? '0' : undefined)) };
  return new LiveDocumentationService(
    { axiosRef: { post: vi.fn() }, post: vi.fn() } as never,
    configService as never,
    cache as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
  );
}

const partsOf = (service: LiveDocumentationService): string[] =>
  (service as unknown as { sessions: Map<string, { transcriptParts: string[] }> }).sessions.get(CID)!.transcriptParts;

describe('TASK-1076 — replayed finals are idempotent', () => {
  it('the same utterance (index + text) of the same session is appended once', () => {
    const service = buildService();
    service.start({ consultationId: CID, tenantId: 't', sessionId: 'stt-1' } as never);
    const final = { text: 'I have had chest tightness for two days', isFinal: true, utteranceIndex: 3, segmentId: 'utt-3' };
    service.ingestSegment(CID, final);
    service.ingestSegment(CID, { ...final });
    expect(partsOf(service)).toEqual(['I have had chest tightness for two days']);
  });

  it('a repeated phrase at a NEW utterance index is real speech and is kept', () => {
    const service = buildService();
    service.start({ consultationId: CID, tenantId: 't', sessionId: 'stt-1' } as never);
    service.ingestSegment(CID, { text: 'Yes', isFinal: true, utteranceIndex: 1 });
    service.ingestSegment(CID, { text: 'Yes', isFinal: true, utteranceIndex: 2 });
    service.ingestSegment(CID, { text: 'no index', isFinal: true });
    service.ingestSegment(CID, { text: 'no index', isFinal: true });
    expect(partsOf(service)).toEqual(['Yes', 'Yes', 'no index', 'no index']);
  });
});
