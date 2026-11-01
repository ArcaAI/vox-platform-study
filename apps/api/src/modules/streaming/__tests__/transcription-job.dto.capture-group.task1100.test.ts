/**
 * TASK-1100 L1 (AC-1) — `POST audio/transcription-jobs/stream/session` accepts the optional
 * capture-group fields `captureGroupId` (platform id, never `@IsUUID`: seeded ids are not RFC
 * UUIDs), `micId` (1–64 of `[A-Za-z0-9._-]`) and `speakerRole` (SpeakerRole), and the response
 * types their echo. Cross-field rules (micId without a group, a group on a workflow session) are
 * the controller's (L3) and are not asserted here.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { CreateStreamSessionRequest, StreamSessionResponse } from '../dto/transcription-job.dto';

const GROUP = '0193a0a0-0000-7000-8000-000000000001';
const SEEDED = '50000000-0000-0000-0000-0000000000a0';

async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(plainToInstance(CreateStreamSessionRequest, body), { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((e) => e.property);
}

describe('TASK-1100 — CreateStreamSessionRequest capture-group fields', () => {
  it('a body without them validates exactly as before', async () => {
    expect(await errorsFor({})).toEqual([]);
    expect(await errorsFor({ consultationId: 'c-1', channelCount: 1 })).toEqual([]);
  });

  it('accepts a full member declaration, including a seeded (non-RFC) platform id', async () => {
    expect(await errorsFor({ consultationId: 'c-1', captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' })).toEqual([]);
    expect(await errorsFor({ consultationId: 'c-1', captureGroupId: SEEDED, micId: 'mic_2', speakerRole: 'ATTENDANT' })).toEqual([]);
  });

  it('accepts every SpeakerRole and refuses anything else', async () => {
    for (const role of ['CLINICIAN', 'PATIENT', 'ATTENDANT', 'OTHER']) expect(await errorsFor({ speakerRole: role })).toEqual([]);
    for (const bad of ['NURSE', 'clinician', 'Doctor', '', 3]) expect(await errorsFor({ speakerRole: bad })).toEqual(['speakerRole']);
  });

  it('refuses a captureGroupId that is not an 8-4-4-4-12 hex id', async () => {
    for (const bad of ['group-1', '0193a0a0000070008000000000000001', `${GROUP}x`, 42]) {
      expect(await errorsFor({ captureGroupId: bad })).toEqual(['captureGroupId']);
    }
  });

  it('refuses a micId outside [A-Za-z0-9._-]{1,64}', async () => {
    for (const bad of ['', 'usb left', 'a/b', 'x'.repeat(65), 7]) expect(await errorsFor({ captureGroupId: GROUP, micId: bad })).toEqual(['micId']);
    expect(await errorsFor({ captureGroupId: GROUP, micId: 'x'.repeat(64) })).toEqual([]);
  });

  it('the response types the echo of all three fields', () => {
    const response: Pick<StreamSessionResponse, 'captureGroupId' | 'micId' | 'speakerRole'> = {
      captureGroupId: GROUP,
      micId: 'usb-left',
      speakerRole: 'PATIENT',
    };
    expect(response.speakerRole).toBe('PATIENT');
  });
});
