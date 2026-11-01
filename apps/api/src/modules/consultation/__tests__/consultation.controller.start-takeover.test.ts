/**
 * TASK-1105 L3 — the controller seam of the exclusive capture lock.
 *
 * - `start { takeover }` is handed to the lifecycle (OD-5); `takeover` absent stays absent (AC-1).
 * - The CREDENTIAL principal (OD-4, AC-11) is read off the request: service account, else API key
 *   (the key's own id, never its bound user), else the JWT user. No request (in-process) ⇒ no
 *   `capturePrincipal`, and the lifecycle reads CLS exactly as before.
 * - A 409 `CONSULTATION_CAPTURE_HELD` / `CONSULTATION_STOP_FINAL` passes through untouched, and the
 *   live-documentation session is never started for a refused capture.
 * - `GET consultations/:id` carries `capture` only when the lifecycle's `captureView` decides one (AC-9).
 */
import 'reflect-metadata';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ClsService } from 'nestjs-cls';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationController } from '../consultation.controller';
import { StartConsultationRequest } from '../dto/lifecycle-command.request';

const ID = '01990000-0000-7000-8000-000000000001';
const DOCTOR = 'doctor-1';
const TENANT = 'tenant-1';

type Req = Parameters<ConsultationController['start']>[2];

const userReq = { user: { id: DOCTOR } } as unknown as Req;
const apiKeyReq = { apiKey: { id: 'key-1', userId: DOCTOR }, user: { id: DOCTOR } } as unknown as Req;
const serviceAccountReq = { serviceAccount: { id: 'sa-1' }, user: { id: DOCTOR } } as unknown as Req;

function buildController(overrides: { start?: ReturnType<typeof vi.fn>; captureView?: ReturnType<typeof vi.fn> } = {}) {
  const lifecycleService = {
    start:
      overrides.start ??
      vi.fn(async () => ({
        consultationId: ID,
        status: 'RECORDING',
        processing: 'IDLE',
        encounterSeq: 1,
        recording: true,
        paused: false,
        version: 4,
        updatedAt: '2026-11-01T10:00:00.000Z',
      })),
    captureView: overrides.captureView ?? vi.fn().mockResolvedValue(undefined),
  };
  const consultationService = {
    getById: vi.fn().mockResolvedValue({ id: ID, doctorId: DOCTOR, status: 'OPEN', version: 4 }),
    getByIdWithRelations: vi.fn(async () => ({ id: ID, doctorId: DOCTOR, status: 'RECORDING' })),
    startRecording: vi.fn().mockResolvedValue({ id: ID, doctorId: DOCTOR, status: 'RECORDING', version: 5 }),
  };
  const liveDocumentationService = { whenStopped: vi.fn().mockResolvedValue(undefined), isActive: vi.fn().mockReturnValue(false), start: vi.fn() };
  const cls = new ClsService(new AsyncLocalStorage());
  const controller: ConsultationController = Object.create(ConsultationController.prototype);
  Object.assign(controller as unknown as Record<string, unknown>, {
    consultationService,
    lifecycleService,
    liveDocumentationService,
    cls,
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  });
  const inRequest = <T>(fn: () => Promise<T>): Promise<T> =>
    cls.run(() => {
      cls.set('tenantId', TENANT);
      cls.set('user', { id: DOCTOR } as never);
      return fn();
    });
  return { controller, lifecycleService, consultationService, liveDocumentationService, inRequest };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('TASK-1105 — StartConsultationRequest.takeover', () => {
  async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
    const errors = await validate(plainToInstance(StartConsultationRequest, body), { whitelist: true, forbidNonWhitelisted: true });
    return errors.map((e) => e.property);
  }

  it('accepts a boolean takeover, alone or beside sessionId / sessionIds', async () => {
    expect(await errorsFor({ takeover: true })).toEqual([]);
    expect(await errorsFor({ sessionId: 's-1', takeover: false })).toEqual([]);
    expect(await errorsFor({ sessionIds: ['019a3f10-0000-7000-8000-000000000001'], takeover: true })).toEqual([]);
  });

  it('refuses a non-boolean takeover', async () => {
    for (const bad of ['true', 1, 'yes', {}]) {
      expect(await errorsFor({ takeover: bad }), JSON.stringify(bad)).toEqual(['takeover']);
    }
  });
});

describe('TASK-1105 — POST :id/start hands takeover and the credential principal to the lifecycle', () => {
  it('takeover: true reaches the lifecycle with the JWT principal', async () => {
    const t = buildController();

    await t.inRequest(() => t.controller.start(ID, { sessionId: 'stt-b', takeover: true }, userReq));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, {
      sttSessionId: 'stt-b',
      supersedeByDurableBinding: true,
      takeover: true,
      capturePrincipal: { credentialClass: 'jwt', principalId: DOCTOR },
    });
  });

  it('an API key is its own principal (the key id, never the bound user)', async () => {
    const t = buildController();

    await t.inRequest(() => t.controller.start(ID, { sessionId: 'stt-b' }, apiKeyReq));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, {
      sttSessionId: 'stt-b',
      supersedeByDurableBinding: true,
      capturePrincipal: { credentialClass: 'api-key', principalId: 'key-1' },
    });
  });

  it('a service account is its own principal, distinct from the clinician it acts for (AC-11)', async () => {
    const t = buildController();

    await t.inRequest(() => t.controller.start(ID, {}, serviceAccountReq));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, {
      sttSessionId: undefined,
      supersedeByDurableBinding: true,
      capturePrincipal: { credentialClass: 'service-account', principalId: 'sa-1' },
    });
  });

  it('a group start carries takeover and the principal too', async () => {
    const t = buildController();
    const s1 = '019a3f10-0000-7000-8000-000000000001';
    // No binding service wired: the group cannot be resolved, so it reaches the lifecycle ungrouped.
    Object.assign(t.controller as unknown as Record<string, unknown>, {
      streamSessionBinding: {
        lookupBinding: vi.fn(async () => ({ tenantId: TENANT, userId: DOCTOR, consultationId: ID })),
        lookupFinalized: vi.fn(async () => null),
        listGroupMembers: vi.fn(async () => []),
      },
    });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [s1], takeover: true }, userReq));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ sttSessionIds: [s1], takeover: true, capturePrincipal: { credentialClass: 'jwt', principalId: DOCTOR } }),
    );
  });

  it('no request (in-process) and no takeover ⇒ the options are exactly as before (AC-1)', async () => {
    const t = buildController();

    await t.inRequest(() => t.controller.start(ID, { sessionId: 'stt-1' }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, { sttSessionId: 'stt-1', supersedeByDurableBinding: true });
  });

  it.each([
    [
      'CONSULTATION_CAPTURE_HELD',
      { holder: { heldSince: 'x', leaseExpiresAt: 'y', credentialClass: 'jwt', heldByCaller: false, status: 'RECORDING' } },
    ],
    ['CONSULTATION_STOP_FINAL', { status: 'STOPPED' }],
  ])('a 409 %s passes through untouched and starts no live session', async (code, details) => {
    const refusal = new ConflictException({ code, message: 'refused', ...details });
    const t = buildController({ start: vi.fn().mockRejectedValue(refusal) });

    const error = await rejectionOf(t.inRequest(() => t.controller.start(ID, { sessionId: 'stt-b' }, userReq)));

    expect(error).toBe(refusal);
    expect(t.liveDocumentationService.start).not.toHaveBeenCalled();
  });
});

describe('TASK-1105 — POST :id/recording/start (deprecated alias) carries the principal, never takeover', () => {
  it('passes capturePrincipal from the request', async () => {
    const t = buildController();

    await t.inRequest(() => t.controller.startRecording(ID, { sessionId: 'stt-1' } as never, apiKeyReq));

    expect(t.consultationService.startRecording).toHaveBeenCalledWith(ID, {
      sttSessionId: 'stt-1',
      supersedeByDurableBinding: true,
      capturePrincipal: { credentialClass: 'api-key', principalId: 'key-1' },
    });
  });
});

describe('TASK-1105 — GET :id carries `capture` only when exclusive capture decided one (AC-9)', () => {
  it('adds the capture view, read for the caller principal', async () => {
    const view = { held: true, heldSince: '2026-11-01T10:00:00.000Z', leaseExpiresAt: '2026-11-01T10:00:45.000Z', heldByCaller: false };
    const t = buildController({ captureView: vi.fn().mockResolvedValue(view) });
    Object.assign(t.controller as unknown as Record<string, unknown>, { verifyConsultationAccess: vi.fn().mockResolvedValue(undefined) });

    const result = await t.inRequest(() => t.controller.getById(ID, serviceAccountReq));

    expect(t.lifecycleService.captureView).toHaveBeenCalledWith(ID, {
      capturePrincipal: { credentialClass: 'service-account', principalId: 'sa-1' },
    });
    expect(result.capture).toEqual(view);
  });

  it('exclusive off (undefined view) ⇒ no `capture` key at all', async () => {
    const t = buildController();
    Object.assign(t.controller as unknown as Record<string, unknown>, { verifyConsultationAccess: vi.fn().mockResolvedValue(undefined) });

    const result = await t.inRequest(() => t.controller.getById(ID, userReq));

    expect('capture' in result).toBe(false);
  });

  it('an unwired lifecycle leaves GET :id as it was', async () => {
    const t = buildController();
    Object.assign(t.controller as unknown as Record<string, unknown>, {
      lifecycleService: undefined,
      verifyConsultationAccess: vi.fn().mockResolvedValue(undefined),
    });

    const result = await t.inRequest(() => t.controller.getById(ID));

    expect(result).toEqual({ id: ID, doctorId: DOCTOR, status: 'RECORDING' });
  });
});
