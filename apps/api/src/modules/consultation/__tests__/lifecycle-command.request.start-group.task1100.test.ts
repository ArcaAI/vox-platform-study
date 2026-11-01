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
    expect(await errorsFor({ sessionIds: ['s-doc'] })).toEqual([]);
    expect(await errorsFor({ sessionIds: ['s-doc', 's-pat'] })).toEqual([]);
    expect(await errorsFor({ sessionIds: ['a', 'b', 'c', 'd'] })).toEqual([]);
  });

  it('refuses an empty array, more than 4 ids, non-strings, empty strings and a non-array', async () => {
    for (const bad of [[], ['a', 'b', 'c', 'd', 'e'], ['a', 2], ['a', ''], 's-doc', { 0: 'a' }]) {
      expect(await errorsFor({ sessionIds: bad }), JSON.stringify(bad)).toEqual(['sessionIds']);
    }
  });

  it('does not itself refuse sessionId + sessionIds: that is the coded 400 START_SESSION_TARGET_CONFLICT', async () => {
    expect(await errorsFor({ sessionId: 's-1', sessionIds: ['s-2'] })).toEqual([]);
  });
});
