/**
 * TASK-1100 L1 (AC-2) — `POST consultations/:id/start` accepts `sessionIds: string[]` (1..4
 * ids) beside the single `sessionId`. That the two are mutually exclusive
 * (`START_SESSION_TARGET_CONFLICT`), and the group / size / liveness / ownership checks, are the
 * controller's and the lifecycle service's (L7a); this pins the body shape only.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { StartConsultationRequest } from '../dto/lifecycle-command.request';

// W3 review — stream session ids are platform ids (`uuidv7()` in TranscriptionJobController.createStreamSession).
const S1 = '019a3f10-0000-7000-8000-000000000001';
const S2 = '019a3f10-0000-7000-8000-000000000002';
const S3 = '019a3f10-0000-7000-8000-000000000003';
const S4 = '019a3f10-0000-7000-8000-000000000004';
const S5 = '019a3f10-0000-7000-8000-000000000005';

async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(plainToInstance(StartConsultationRequest, body), { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((e) => e.property);
}

describe('TASK-1100 — StartConsultationRequest.sessionIds', () => {
  it('the single-session forms validate as before', async () => {
    expect(await errorsFor({})).toEqual([]);
    expect(await errorsFor({ sessionId: 's-1' })).toEqual([]);
  });

  it('accepts 1 to 4 session ids', async () => {
    expect(await errorsFor({ sessionIds: [S1] })).toEqual([]);
    expect(await errorsFor({ sessionIds: [S1, S2] })).toEqual([]);
    expect(await errorsFor({ sessionIds: [S1, S2, S3, S4] })).toEqual([]);
  });

  it('refuses an empty array, more than 4 ids, non-strings, empty strings and a non-array', async () => {
    for (const bad of [[], [S1, S2, S3, S4, S5], [S1, 2], [S1, ''], S1, { 0: S1 }]) {
      expect(await errorsFor({ sessionIds: bad }), JSON.stringify(bad)).toEqual(['sessionIds']);
    }
  });

  it('W3 — refuses duplicate ids, non-platform ids and over-long ids', async () => {
    for (const bad of [[S1, S1], ['s-doc'], ['../../etc'], [`${S1}x`], ['x'.repeat(65)], [S1.toUpperCase().replace(/-/g, '')]]) {
      expect(await errorsFor({ sessionIds: bad }), JSON.stringify(bad)).toEqual(['sessionIds']);
    }
  });

  it('does not itself refuse sessionId + sessionIds: that is the coded 400 START_SESSION_TARGET_CONFLICT', async () => {
    expect(await errorsFor({ sessionId: 's-1', sessionIds: [S2] })).toEqual([]);
  });
});
