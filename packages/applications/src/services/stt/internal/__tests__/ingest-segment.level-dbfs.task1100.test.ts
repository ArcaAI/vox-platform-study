/**
 * TASK-1100 AC-9 — `POST internal/stt/segments` accepts the optional `levelDbfs` that `apps/stt`
 * (lane L5) now puts on each outbox segment: raw utterance RMS in dBFS, 0.1 resolution, silence
 * clamped to -120. The gateway validates with `whitelist` + `forbidNonWhitelisted`, so an
 * undeclared field would refuse the WHOLE batch — this pins that the field is declared and bounded.
 */
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import { InternalIngestSegmentsRequest } from '../dto/internal.request';

const opts = { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true };

const batch = (segment: Record<string, unknown>) =>
  plainToInstance(InternalIngestSegmentsRequest, {
    tenantId: '01900000-0000-7000-8000-000000000001',
    consultationId: '01900000-0000-7000-8000-0000000000c1',
    sttSessionId: 'stt-session-1',
    audioOffsetMs: 0,
    segments: [{ utteranceIndex: 0, text: 'hello', startMs: 0, endMs: 900, capturedAt: '2026-11-01T09:00:00.000Z', ...segment }],
  });

describe('TASK-1100 — InternalIngestSegment.levelDbfs', () => {
  it('accepts a segment with and without levelDbfs, including the silence floor and full scale', async () => {
    expect(await validate(batch({}), opts)).toEqual([]);
    for (const levelDbfs of [-17.4, -120, 0]) expect(await validate(batch({ levelDbfs }), opts)).toEqual([]);
  });

  it('refuses a level above full scale, below the silence floor, or not a number', async () => {
    for (const levelDbfs of [0.5, -120.1, 'loud', Number.NaN]) expect(await validate(batch({ levelDbfs }), opts)).not.toEqual([]);
  });
});
