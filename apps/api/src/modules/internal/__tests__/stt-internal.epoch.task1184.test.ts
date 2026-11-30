/**
 * TASK-1184 W8 lane B (C-W8-6, owner decision b) — the gateway refuses a segment or transcript
 * write from an STT worker that lost the session.
 *
 * STT sends `X-Hope-Session-Epoch: <int>` on both writes. The gateway compares it with the epoch
 * in `stt:wo:{<sid>}:lease` (through `StreamingSessionService.assertSessionEpochCurrent`) and a
 * lower one is answered 409 `STT_EPOCH_STALE` BEFORE anything is written. A missing header (an STT
 * pod older than W8) is accepted. The segment batch names its session (`sttSessionId`); the
 * streaming transcript names it in its `Idempotency-Key` (`<consultationId>:<sessionId>`).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttInternalController } from '../stt-internal.controller';

const TENANT = '50000000-0000-0000-0000-000000000001';
const GATEWAY_KEY = 'gateway-key';
const CONSULTATION = '01a14d1c-8eb8-7265-8920-91ab4f78319a';
const SESSION = '0f3c6a52-8d7e-4b1c-9a3f-2b6d5e4c1a90';

/** What `StreamingSessionService.assertSessionEpochCurrent` throws (`SttEpochStaleException`). */
const stale = () => new ConflictException({ statusCode: 409, code: 'STT_EPOCH_STALE', message: 'stale' });

const batch = () => ({
  tenantId: TENANT,
  consultationId: CONSULTATION,
  sttSessionId: SESSION,
  segments: [{ utteranceIndex: 0, text: 'x', startMs: 0, endMs: 900 }],
});

describe('SttInternalController — STT write epoch check (C-W8-6)', () => {
  let transcriptRecord: { ingestSegments: ReturnType<typeof vi.fn> };
  let internal: { createTranscript: ReturnType<typeof vi.fn> };
  let streamingSession: { assertSessionEpochCurrent: ReturnType<typeof vi.fn> };
  let controller: SttInternalController;

  const request = () => ({ apiKey: { id: 'k' }, headers: { 'x-internal-service-key': GATEWAY_KEY } }) as any;

  beforeEach(() => {
    const cls = { get: vi.fn(), set: vi.fn(), run: vi.fn(async (fn: () => unknown) => fn()) };
    transcriptRecord = { ingestSegments: vi.fn(async () => ({ accepted: 1, duplicates: 0, lastSegmentSeq: 1 })) };
    internal = { createTranscript: vi.fn(async () => ({ contextItemId: 'ci-1' })) };
    streamingSession = { assertSessionEpochCurrent: vi.fn(async () => undefined) };
    controller = new SttInternalController(
      internal as any,
      undefined,
      cls as any,
      { getSecretOptional: vi.fn(async () => GATEWAY_KEY) } as any,
      streamingSession as any,
      undefined,
      transcriptRecord as any,
    );
  });

  it('segments: a stale epoch is 409 STT_EPOCH_STALE and nothing is ingested', async () => {
    streamingSession.assertSessionEpochCurrent.mockRejectedValue(stale());

    const error = await controller.ingestSegments(request(), batch() as any, TENANT, '3').then(
      () => undefined,
      (e) => e,
    );

    expect(streamingSession.assertSessionEpochCurrent).toHaveBeenCalledWith(SESSION, '3');
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'STT_EPOCH_STALE' });
    expect(transcriptRecord.ingestSegments).not.toHaveBeenCalled();
  });

  it('segments: a current epoch, or no header, is ingested', async () => {
    await controller.ingestSegments(request(), batch() as any, TENANT, '5');
    await controller.ingestSegments(request(), batch() as any, TENANT);

    expect(streamingSession.assertSessionEpochCurrent).toHaveBeenNthCalledWith(1, SESSION, '5');
    expect(streamingSession.assertSessionEpochCurrent).toHaveBeenNthCalledWith(2, SESSION, undefined);
    expect(transcriptRecord.ingestSegments).toHaveBeenCalledTimes(2);
  });

  it('transcripts: the session comes from the Idempotency-Key; a stale epoch is 409 and nothing is created', async () => {
    streamingSession.assertSessionEpochCurrent.mockRejectedValue(stale());
    const dto = { transcriptText: 'x', consultationId: CONSULTATION, tenantId: TENANT, transcriptionSource: 'streaming' };

    await expect(controller.createTranscript(request(), dto as any, `${CONSULTATION}:${SESSION}`, TENANT, '2')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(streamingSession.assertSessionEpochCurrent).toHaveBeenCalledWith(SESSION, '2');
    expect(internal.createTranscript).not.toHaveBeenCalled();
  });

  it('transcripts: a current epoch is created; a batch transcript (no Idempotency-Key) names no session', async () => {
    const dto = { transcriptText: 'x', jobId: 'job-1' };

    await controller.createTranscript(request(), dto as any, undefined, TENANT, undefined);

    expect(streamingSession.assertSessionEpochCurrent).toHaveBeenCalledWith(undefined, undefined);
    expect(internal.createTranscript).toHaveBeenCalledTimes(1);
  });
});
