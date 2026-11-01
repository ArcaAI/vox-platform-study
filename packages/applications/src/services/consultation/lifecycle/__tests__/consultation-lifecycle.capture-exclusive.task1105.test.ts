/**
 * TASK-1105 L1 (T2, T4, T16) — the exclusive capture lock in the lifecycle (setting
 * `consultation.capture.exclusive`):
 *
 *   - AC-1 off ⇒ today's behaviour exactly (no claim, no `captureHeld`, publish args unchanged);
 *   - AC-2/3 a different live holder ⇒ 409 `CONSULTATION_CAPTURE_HELD` with the allow-listed holder,
 *     BEFORE any write (no consent, no encounter, no transition, no supersede, no frame);
 *   - AC-4/OD-5 takeover ⇒ the old holder is superseded with reason `takeover` (even when the
 *     durable supersede is off, and never twice), `capture_taken_over` published, audited;
 *   - AC-5 the same holder (joined) is never refused; AC-6/OD-4 a start with no session;
 *   - AC-10/PB-3 the derived live-binding check (Redis down, or a fresh lease);
 *   - a failed start undoes only a lease it created;
 *   - AC-8 stop / close / approve release the lease; AC-9 `captureHeld` on state and frames.
 */
import { ConflictException } from '@nestjs/common';
import { CAPTURE_HELD_HOLDER_KEYS } from '@arcaai/types';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ResourceStatusType, TranscriptionJobType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { STT_SESSION_SUPERSEDED_EVENT } from '../../consultation/stt-session-superseded.event';
import type { CaptureClaimResult, CaptureLease, CapturePeekResult } from '../../capture-lock/consultation-capture-lock.interface';

const TENANT = 'tenant-1';
const CID = 'c-1';
const TARGET = { tenantId: TENANT, consultationId: CID };
const DOCTOR = { credentialClass: 'jwt' as const, principalId: 'doctor-1' };
const SA = { credentialClass: 'service-account' as const, principalId: 'sa-1' };

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockConsultationRepository = {
  findByIdOrNull: vi.fn(),
  updateWithVersion: vi.fn(),
  touchActivity: vi.fn(),
  setProcessing: vi.fn(),
};
const mockStreamingSessions = { getSessionStatus: vi.fn() };
const mockTranscriptionJobs = { findAll: vi.fn(), update: vi.fn() };
const mockEvents = { publish: vi.fn(), auditCaptureTakeover: vi.fn() };
const mockBridge = { writeControlCommand: vi.fn() };
const mockSettings = { resolveEffective: vi.fn() };
const mockApprovals = { approve: vi.fn() };
const mockEncounterService = { lifecycleView: vi.fn(), startStagedEncounter: vi.fn() };
const mockConsent = { recordEncounterConsent: vi.fn() };
const mockLock = { claim: vi.fn(), renew: vi.fn(), release: vi.fn(), peek: vi.fn(), resolvePolicy: vi.fn() };

function lease(over: Partial<CaptureLease> = {}): CaptureLease {
  return {
    holderKey: 'session:s-a',
    sessionIds: ['s-a'],
    principal: DOCTOR,
    since: '2026-11-01T09:59:00.000Z',
    leaseExpiresAt: '2026-11-01T10:00:40.000Z',
    ...over,
  };
}

function makeEntity(
  status: ConsultationStatus = ConsultationStatus.OPEN,
  metadata: Record<string, unknown> | null = null,
  tenantId = TENANT,
): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-11-01'),
    departmentId: null,
    parentConsultationId: null,
    metadata,
    status,
    processing: ConsultationProcessing.IDLE,
    degradedReasons: [],
    currentEncounterSeq: 1,
    recordingCursorMs: 0,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    createdBy: 'doctor-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    metaData: undefined,
    version: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

function makeService(options: { lock?: boolean } = {}) {
  return new ConsultationLifecycleService(
    mockConsultationRepository as any,
    { findBySeq: vi.fn().mockResolvedValue(null), endEncounter: vi.fn().mockResolvedValue(true) } as any,
    { findFullTranscript: vi.fn().mockResolvedValue(null) } as any,
    mockApprovals as any,
    {} as any,
    mockEvents as any,
    mockEventEmitter as any,
    mockClsService as any,
    mockTranscriptionJobs as any,
    mockStreamingSessions as any,
    mockBridge as any,
    undefined,
    mockSettings as any,
    mockEncounterService as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mockConsent as any,
    undefined,
    options.lock === false ? undefined : (mockLock as any),
  );
}

/** An open STREAMING row as `createForStreamSession` writes it (owner = the opening principal). */
function openRow(streamSessionId: string, createdAt: string, owner?: { type: string; id: string }, captureGroupId?: string) {
  return {
    id: `job-${streamSessionId}`,
    jobType: TranscriptionJobType.STREAMING,
    consultationId: CID,
    streamSessionId,
    completedAt: null,
    createdAt: new Date(createdAt),
    metaData: { ...(owner ? { owner } : {}), ...(captureGroupId ? { captureGroupId } : {}) },
  };
}

function rowsAre(rows: ReturnType<typeof openRow>[]) {
  mockTranscriptionJobs.findAll.mockImplementation(async (query: { filters?: { streamSessionId?: string } }) => {
    const sessionId = query?.filters?.streamSessionId;
    if (sessionId) return rows.filter((row) => row.streamSessionId === sessionId).map((row) => ({ ...row, metaData: { ...row.metaData } }));
    return rows;
  });
}

function exclusive(on: boolean) {
  mockLock.resolvePolicy.mockResolvedValue({ exclusive: on, leaseSeconds: 45 });
}

function claimAnswers(result: CaptureClaimResult) {
  mockLock.claim.mockResolvedValue(result);
}

function peekAnswers(result: CapturePeekResult) {
  mockLock.peek.mockResolvedValue(result);
}

const supersedeEmits = () =>
  mockEventEmitter.emit.mock.calls.filter(([event]) => event === STT_SESSION_SUPERSEDED_EVENT).map(([, payload]) => payload);

const publishedTypes = () => mockEvents.publish.mock.calls.map(([, type]) => type);

async function rejectionOf(promise: Promise<unknown>): Promise<ConflictException> {
  try {
    await promise;
  } catch (error) {
    return error as ConflictException;
  }
  throw new Error('expected a rejection');
}

function bodyOf(error: ConflictException) {
  return error.getResponse() as { code?: string; holder?: Record<string, unknown> };
}

function expectNothingWritten() {
  expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
  expect(mockConsultationRepository.touchActivity).not.toHaveBeenCalled();
  expect(mockConsent.recordEncounterConsent).not.toHaveBeenCalled();
  expect(mockEncounterService.startStagedEncounter).not.toHaveBeenCalled();
  expect(mockTranscriptionJobs.update).not.toHaveBeenCalled();
  expect(supersedeEmits()).toEqual([]);
  expect(mockEvents.publish).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mockClsService.get.mockImplementation((key: string) => {
    if (key === 'user') return { id: 'doctor-1' };
    if (key === 'tenantId') return TENANT;
    return undefined;
  });
  mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity());
  mockConsultationRepository.updateWithVersion.mockImplementation(async (_id: string, entity: ConsultationEntity) => entity);
  mockConsultationRepository.touchActivity.mockResolvedValue(true);
  mockConsultationRepository.setProcessing.mockResolvedValue(true);
  mockEvents.publish.mockResolvedValue(undefined);
  mockBridge.writeControlCommand.mockResolvedValue(undefined);
  mockTranscriptionJobs.update.mockImplementation(async (_id: string, job: unknown) => job);
  mockSettings.resolveEffective.mockRejectedValue(new Error('unset'));
  mockEncounterService.lifecycleView.mockResolvedValue(undefined);
  mockEncounterService.startStagedEncounter.mockImplementation(async (entity: ConsultationEntity) => {
    entity.metadata = {} as never;
    return { consultation: entity, encounter: { seq: 1 }, appended: false };
  });
  mockConsent.recordEncounterConsent.mockResolvedValue(undefined);
  mockLock.release.mockResolvedValue({ outcome: 'released' });
  exclusive(true);
  claimAnswers({ outcome: 'acquired', lease: lease({ holderKey: 'session:s-b', sessionIds: ['s-b'] }) });
  peekAnswers({ outcome: 'free' });
  rowsAre([
    openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'doctor-1' }),
    openRow('s-b', '2026-11-01T10:00:00Z', { type: 'user', id: 'doctor-1' }),
  ]);
  mockStreamingSessions.getSessionStatus.mockResolvedValue({ status: 'active' });
});

describe('AC-1 — exclusive off: today exactly', () => {
  it('no claim, no captureHeld, the same publish arguments, the durable supersede unchanged', async () => {
    exclusive(false);

    const state = await makeService().start(CID, { sttSessionId: 's-b', supersedeByDurableBinding: true, capturePrincipal: DOCTOR });

    expect(mockLock.claim).not.toHaveBeenCalled();
    expect(mockLock.peek).not.toHaveBeenCalled();
    expect(state).not.toHaveProperty('captureHeld');
    expect(mockEvents.publish.mock.calls).toEqual([[expect.anything(), 'started']]);
    expect(supersedeEmits()).toEqual([{ tenantId: TENANT, consultationId: CID, supersededSessionId: 's-a', supersedingSessionId: 's-b' }]);
  });

  it('a lock that is not wired is the same as off', async () => {
    const state = await makeService({ lock: false }).start(CID, { sttSessionId: 's-b' });
    expect(state).not.toHaveProperty('captureHeld');
    expect(mockEvents.publish.mock.calls).toEqual([[expect.anything(), 'started']]);
  });

  it('stop / close do not release', async () => {
    exclusive(false);
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    await makeService().stop(CID, { waitForFinal: false });
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));
    await makeService().close(CID);
    expect(mockLock.release).not.toHaveBeenCalled();
  });
});

describe('AC-2 / AC-3 — another live holder: 409 before any write', () => {
  it('refuses with CONSULTATION_CAPTURE_HELD and the allow-listed holder; writes, binds and emits nothing (no consent, no staged encounter)', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING, { pendingEncounter: { seq: 1 } }));
    claimAnswers({ outcome: 'held', holder: lease({ principal: SA, captureGroupId: 'g-1', holderKey: 'group:g-1' }) });

    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b', supersedeByDurableBinding: true, capturePrincipal: DOCTOR }));

    expect(error).toBeInstanceOf(ConflictException);
    const body = bodyOf(error);
    expect(body.code).toBe('CONSULTATION_CAPTURE_HELD');
    expect(Object.keys(body.holder ?? {})).toEqual([...CAPTURE_HELD_HOLDER_KEYS]);
    expect(body.holder).toEqual({
      heldSince: '2026-11-01T09:59:00.000Z',
      leaseExpiresAt: '2026-11-01T10:00:40.000Z',
      credentialClass: 'service-account',
      heldByCaller: false,
      status: ConsultationStatus.RECORDING,
    });
    expect(JSON.stringify(body)).not.toMatch(/s-a|g-1|sa-1|doctor-1/);
    expect(mockLock.claim).toHaveBeenCalledWith(TARGET, { sessionIds: ['s-b'], principal: DOCTOR }, { takeover: false });
    expectNothingWritten();
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('heldByCaller is true when the holder is the caller principal (another tab of the same clinician)', async () => {
    claimAnswers({ outcome: 'held', holder: lease({ principal: DOCTOR }) });
    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR }));
    expect(bodyOf(error).holder).toMatchObject({ heldByCaller: true, credentialClass: 'jwt' });
  });

  it('AC-11 — a service account for the clinician is a different principal than the clinician JWT', async () => {
    claimAnswers({ outcome: 'held', holder: lease({ principal: SA }) });
    const error = await rejectionOf(
      makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: { credentialClass: 'jwt', principalId: 'sa-1' } }),
    );
    expect(bodyOf(error).holder).toMatchObject({ heldByCaller: false });
  });

  it('without capturePrincipal the principal comes from the request (a service account is never the human)', async () => {
    mockClsService.get.mockImplementation((key: string) => {
      if (key === 'user') return { id: 'doctor-1' };
      if (key === 'serviceAccount') return { id: 'sa-1' };
      if (key === 'tenantId') return TENANT;
      return undefined;
    });
    rowsAre([openRow('s-b', '2026-11-01T10:00:00Z', { type: 'serviceAccount', id: 'sa-1' })]);
    await makeService().start(CID, { sttSessionId: 's-b' });
    expect(mockLock.claim).toHaveBeenCalledWith(TARGET, expect.objectContaining({ principal: SA }), { takeover: false });
  });
});

describe('AC-4 / OD-5 — takeover', () => {
  beforeEach(() => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    claimAnswers({
      outcome: 'taken_over',
      lease: lease({ holderKey: 'session:s-b', sessionIds: ['s-b'], principal: SA }),
      replaced: lease({ holderKey: 'session:s-a', sessionIds: ['s-a'] }),
    });
  });

  it('supersedes the old holder with reason takeover even when the durable supersede is off, publishes capture_taken_over and audits', async () => {
    const state = await makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: SA });

    expect(mockLock.claim).toHaveBeenCalledWith(TARGET, { sessionIds: ['s-b'], principal: SA }, { takeover: true });
    expect(supersedeEmits()).toEqual([
      { tenantId: TENANT, consultationId: CID, supersededSessionId: 's-a', supersedingSessionId: 's-b', reason: 'takeover' },
    ]);
    // RECORDING → RECORDING: no `started`, but the takeover frame (state-only) is published.
    expect(publishedTypes()).toEqual(['capture_taken_over']);
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.objectContaining({ id: CID }), 'capture_taken_over', { captureHeld: true });
    expect(mockEvents.auditCaptureTakeover).toHaveBeenCalledWith(expect.objectContaining({ id: CID }), {
      sessionIds: ['s-b'],
      replacedSessionIds: ['s-a'],
    });
    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, sessionId: 's-b', captureHeld: true });
  });

  it('with the durable supersede on, the old holder is announced ONCE, and the takeover reason wins', async () => {
    await makeService().start(CID, { sttSessionId: 's-b', takeover: true, supersedeByDurableBinding: true, capturePrincipal: SA });

    const forA = supersedeEmits().filter((event) => (event as { supersededSessionId: string }).supersededSessionId === 's-a');
    expect(forA).toEqual([expect.objectContaining({ reason: 'takeover' })]);
  });

  it('from PAUSED: capture_taken_over (committed at the claim, review #2) then started are both published', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    // The publisher reads the subject when called: record the status at that moment.
    const statuses: string[] = [];
    mockEvents.publish.mockImplementation(async (subject: { status: string }) => void statuses.push(subject.status));
    await makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: SA });
    expect(publishedTypes()).toEqual(['capture_taken_over', 'started']);
    // The takeover frame reports the consultation as the claim found it; `started` the transition.
    expect(statuses).toEqual([ConsultationStatus.PAUSED, ConsultationStatus.RECORDING]);
  });
});

describe('AC-5 — the holder itself (joined) is never refused', () => {
  it('a resume / idempotent repeat proceeds with captureHeld, no takeover side effects, no undo', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    claimAnswers({ outcome: 'joined', lease: lease({ holderKey: 'session:s-b', sessionIds: ['s-b'] }) });

    const state = await makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR });

    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: true });
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'started', { captureHeld: true });
    expect(mockEvents.auditCaptureTakeover).not.toHaveBeenCalled();
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('a capture group claims as one holder with its group id', async () => {
    rowsAre([openRow('s-doc', '2026-11-01T10:00:00Z'), openRow('s-pat', '2026-11-01T10:00:01Z')]);
    claimAnswers({ outcome: 'joined', lease: lease({ holderKey: 'group:g-1', captureGroupId: 'g-1', sessionIds: ['s-doc', 's-pat'] }) });

    await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: {
        captureGroupId: 'g-1',
        members: [
          { sessionId: 's-doc', micId: 'm1' },
          { sessionId: 's-pat', micId: 'm2' },
        ],
      },
      capturePrincipal: DOCTOR,
    });

    expect(mockLock.claim).toHaveBeenCalledWith(
      TARGET,
      { sessionIds: ['s-doc', 's-pat'], captureGroupId: 'g-1', principal: DOCTOR },
      { takeover: false },
    );
  });
});

describe('AC-6 / OD-4 — a start with no sessionId', () => {
  it('held by another principal → 409, nothing written, nothing claimed', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    peekAnswers({ outcome: 'held', lease: lease({ principal: SA }) });

    const error = await rejectionOf(makeService().start(CID, { capturePrincipal: DOCTOR }));

    expect(bodyOf(error)).toMatchObject({ code: 'CONSULTATION_CAPTURE_HELD', holder: { heldByCaller: false } });
    expect(mockLock.claim).not.toHaveBeenCalled();
    expectNothingWritten();
  });

  it("held by the caller's principal → resumes the holder's capture", async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    peekAnswers({ outcome: 'held', lease: lease({ principal: DOCTOR }) });

    const state = await makeService().start(CID, { capturePrincipal: DOCTOR });

    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: true });
    expect(mockLock.claim).not.toHaveBeenCalled();
  });

  it('no holder → as today (captureHeld false)', async () => {
    const state = await makeService().start(CID, { capturePrincipal: DOCTOR });
    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: false });
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'started', { captureHeld: false });
  });
});

describe('AC-10 / PB-3 — the derived live-binding check', () => {
  it('Redis unavailable + a live bound session of ANOTHER principal → 409 with a derived holder (no lease expiry)', async () => {
    claimAnswers({ outcome: 'unavailable', reason: 'down' });
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'serviceAccount', id: 'sa-1' }), openRow('s-b', '2026-11-01T10:00:00Z')]);

    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR }));

    expect(bodyOf(error).holder).toEqual({
      heldSince: '2026-11-01T09:59:00.000Z',
      leaseExpiresAt: null,
      credentialClass: 'service-account',
      heldByCaller: false,
      status: ConsultationStatus.OPEN,
    });
    expectNothingWritten();
  });

  it('Redis unavailable + a live session of the SAME principal → allowed (PB-3)', async () => {
    claimAnswers({ outcome: 'unavailable', reason: 'down' });
    const state = await makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR });
    expect(state.status).toBe(ConsultationStatus.RECORDING);
  });

  it('Redis unavailable + the other session is not reported active → allowed', async () => {
    claimAnswers({ outcome: 'unavailable', reason: 'down' });
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'u-other' }), openRow('s-b', '2026-11-01T10:00:00Z')]);
    mockStreamingSessions.getSessionStatus.mockImplementation(async (sid: string) => ({ status: sid === 's-a' ? 'closed' : 'active' }));
    const state = await makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR });
    expect(state.status).toBe(ConsultationStatus.RECORDING);
  });

  it('a FRESH lease + a live competitor of another principal → the lease is undone and 409', async () => {
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'u-other' }), openRow('s-b', '2026-11-01T10:00:00Z')]);

    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR }));

    expect(bodyOf(error)).toMatchObject({ code: 'CONSULTATION_CAPTURE_HELD', holder: { credentialClass: 'jwt', leaseExpiresAt: null } });
    expect(mockLock.release).toHaveBeenCalledWith(TARGET, { sessionIds: ['s-b'] });
    expectNothingWritten();
  });

  it('a FRESH lease + a live session of the same principal → allowed, the lease kept', async () => {
    const state = await makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR });
    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: true });
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('a sibling of the claimed group is never a competitor', async () => {
    rowsAre([
      openRow('s-pat', '2026-11-01T09:59:00Z', { type: 'user', id: 'u-other' }, 'g-1'),
      openRow('s-doc', '2026-11-01T10:00:00Z', { type: 'user', id: 'doctor-1' }, 'g-1'),
    ]);
    const state = await makeService().start(CID, {
      sttSessionId: 's-doc',
      captureGroup: {
        captureGroupId: 'g-1',
        members: [
          { sessionId: 's-pat', micId: 'm1' },
          { sessionId: 's-doc', micId: 'm2' },
        ],
      },
      capturePrincipal: DOCTOR,
    });
    expect(state.status).toBe(ConsultationStatus.RECORDING);
  });
});

describe('a failed start undoes only a lease it created', () => {
  it('acquired, then the persist throws → release(own sessions) and the error propagates', async () => {
    mockConsultationRepository.updateWithVersion.mockRejectedValueOnce(new Error('occ'));
    await expect(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR })).rejects.toThrow('occ');
    expect(mockLock.release).toHaveBeenCalledWith(TARGET, { sessionIds: ['s-b'] });
  });

  it('joined, then the persist throws → the holder keeps its lease', async () => {
    claimAnswers({ outcome: 'joined', lease: lease({ holderKey: 'session:s-b', sessionIds: ['s-b'] }) });
    mockConsultationRepository.updateWithVersion.mockRejectedValueOnce(new Error('occ'));
    await expect(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR })).rejects.toThrow('occ');
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('acquired, then the staged encounter consent throws → released', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.OPEN, { pendingEncounter: { seq: 1 } }));
    mockConsent.recordEncounterConsent.mockRejectedValueOnce(new Error('consent down'));
    await expect(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR })).rejects.toThrow('consent down');
    expect(mockLock.release).toHaveBeenCalledWith(TARGET, { sessionIds: ['s-b'] });
  });
});

describe('AC-8 — stop / close / approve release the lease; frames say captureHeld false', () => {
  it('stop releases unconditionally after the persist; stopped carries captureHeld false; no capture_released', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    rowsAre([]);

    const result = await makeService().stop(CID, { waitForFinal: false });

    expect(mockLock.release).toHaveBeenCalledWith(TARGET);
    expect(mockConsultationRepository.updateWithVersion.mock.invocationCallOrder[0]).toBeLessThan(mockLock.release.mock.invocationCallOrder[0]);
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'stopped', { captureHeld: false });
    expect(publishedTypes()).not.toContain('capture_released');
    expect(result).toMatchObject({ captureHeld: false });
  });

  it('close releases; closed carries captureHeld false', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));

    await makeService().close(CID);

    expect(mockLock.release).toHaveBeenCalledWith(TARGET);
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'closed', { userId: 'doctor-1', captureHeld: false });
  });

  it('approve releases after the approval and tells it the frames say captureHeld false', async () => {
    mockApprovals.approve.mockResolvedValue({ id: CID });
    const options = { expectedVersion: 1, caller: { isMachine: false, userId: 'doctor-1' } };

    await makeService().approve(CID, options);

    expect(mockApprovals.approve).toHaveBeenCalledWith(CID, options, { captureHeld: false });
    expect(mockLock.release).toHaveBeenCalledWith(TARGET);
    expect(mockApprovals.approve.mock.invocationCallOrder[0]).toBeLessThan(mockLock.release.mock.invocationCallOrder[0]);
  });

  it('approve with exclusive off: the approval is called exactly as before, nothing released', async () => {
    exclusive(false);
    mockApprovals.approve.mockResolvedValue({ id: CID });
    const options = { expectedVersion: 1, caller: { isMachine: false, userId: 'doctor-1' } };

    await makeService().approve(CID, options);

    expect(mockApprovals.approve.mock.calls).toEqual([[CID, options]]);
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('a release that fails never fails the stop', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    rowsAre([]);
    mockLock.release.mockResolvedValue({ outcome: 'unavailable', reason: 'down' });
    await expect(makeService().stop(CID, { waitForFinal: false })).resolves.toMatchObject({ status: ConsultationStatus.STOPPED });
  });
});

describe('AC-9 — captureHeld on pause; the GET capture view', () => {
  it('pause keeps the lease (the paused session is live) and reports it', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    peekAnswers({ outcome: 'held', lease: lease() });

    const state = await makeService().pause(CID);

    expect(mockLock.release).not.toHaveBeenCalled();
    expect(state).toMatchObject({ status: ConsultationStatus.PAUSED, captureHeld: true });
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'paused', { captureHeld: true });
  });

  it('captureView: off ⇒ undefined; held ⇒ the reader-relative view; free ⇒ held false; unavailable ⇒ undefined', async () => {
    exclusive(false);
    expect(await makeService().captureView(CID, { capturePrincipal: DOCTOR })).toBeUndefined();

    exclusive(true);
    peekAnswers({ outcome: 'held', lease: lease({ principal: DOCTOR }) });
    expect(await makeService().captureView(CID, { capturePrincipal: DOCTOR })).toEqual({
      held: true,
      heldSince: '2026-11-01T09:59:00.000Z',
      leaseExpiresAt: '2026-11-01T10:00:40.000Z',
      heldByCaller: true,
    });
    expect(await makeService().captureView(CID, { capturePrincipal: SA })).toMatchObject({ held: true, heldByCaller: false });

    peekAnswers({ outcome: 'free' });
    expect(await makeService().captureView(CID)).toEqual({ held: false });

    peekAnswers({ outcome: 'unavailable', reason: 'down' });
    expect(await makeService().captureView(CID)).toBeUndefined();
  });

  it('captureView of another tenant consultation is 404 and never peeks (AC-11)', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.OPEN, null, 'tenant-2'));
    await expect(makeService().captureView(CID)).rejects.toThrow('Consultation not found');
    expect(mockLock.peek).not.toHaveBeenCalled();
  });
});

// ── TASK-1105 review fixes ────────────────────────────────────────────────────────────────────

describe('review #1 — takeover when the lease does not know the live holder (flush / failover / Redis down)', () => {
  beforeEach(() => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'u-other' }), openRow('s-b', '2026-11-01T10:00:00Z')]);
  });

  it('acquired + takeover + a live competitor of another principal → superseded (takeover), framed, audited; the lease is kept and the start proceeds', async () => {
    const state = await makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: DOCTOR });

    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, sessionId: 's-b', captureHeld: true });
    expect(supersedeEmits()).toEqual([
      { tenantId: TENANT, consultationId: CID, supersededSessionId: 's-a', supersedingSessionId: 's-b', reason: 'takeover' },
    ]);
    expect(publishedTypes()).toEqual(['capture_taken_over']);
    expect(mockEvents.auditCaptureTakeover).toHaveBeenCalledWith(expect.objectContaining({ id: CID }), {
      sessionIds: ['s-b'],
      replacedSessionIds: ['s-a'],
    });
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('unavailable + takeover + a live competitor → the same takeover, with no lease', async () => {
    claimAnswers({ outcome: 'unavailable', reason: 'down' });

    const state = await makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: DOCTOR });

    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: true });
    expect(supersedeEmits()).toEqual([expect.objectContaining({ supersededSessionId: 's-a', reason: 'takeover' })]);
    expect(publishedTypes()).toEqual(['capture_taken_over']);
    expect(mockEvents.auditCaptureTakeover).toHaveBeenCalledTimes(1);
  });

  it('without takeover the derived competitor is still refused (unchanged)', async () => {
    claimAnswers({ outcome: 'unavailable', reason: 'down' });
    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b', capturePrincipal: DOCTOR }));
    expect(bodyOf(error).code).toBe('CONSULTATION_CAPTURE_HELD');
    expect(mockEvents.auditCaptureTakeover).not.toHaveBeenCalled();
  });
});

describe('review #2 — a takeover is announced and audited before the fallible writes', () => {
  beforeEach(() => {
    claimAnswers({
      outcome: 'taken_over',
      lease: lease({ holderKey: 'session:s-b', sessionIds: ['s-b'], principal: SA }),
      replaced: lease({ holderKey: 'session:s-a', sessionIds: ['s-a'] }),
    });
  });

  it('taken_over, then the persist throws → the takeover was already superseded, framed and audited; the claimant keeps the lease', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    mockConsultationRepository.updateWithVersion.mockRejectedValueOnce(new Error('occ'));

    await expect(makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: SA })).rejects.toThrow('occ');

    expect(supersedeEmits()).toEqual([expect.objectContaining({ supersededSessionId: 's-a', reason: 'takeover' })]);
    expect(publishedTypes()).toEqual(['capture_taken_over']);
    expect(mockEvents.auditCaptureTakeover).toHaveBeenCalledWith(expect.objectContaining({ id: CID }), {
      sessionIds: ['s-b'],
      replacedSessionIds: ['s-a'],
    });
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('taken_over, then the staged-encounter consent throws → audited before the consent write', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.OPEN, { pendingEncounter: { seq: 1 } }));
    mockConsent.recordEncounterConsent.mockRejectedValueOnce(new Error('consent down'));

    await expect(makeService().start(CID, { sttSessionId: 's-b', takeover: true, capturePrincipal: SA })).rejects.toThrow('consent down');

    expect(mockEvents.auditCaptureTakeover).toHaveBeenCalledTimes(1);
    expect(mockEvents.auditCaptureTakeover.mock.invocationCallOrder[0]).toBeLessThan(mockConsent.recordEncounterConsent.mock.invocationCallOrder[0]);
    expect(mockLock.release).not.toHaveBeenCalled();
  });
});

describe('review #3 — a start with no sessionId and no lease still respects a live competitor (OD-4)', () => {
  it('free + a live session of another principal → 409, nothing written', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'u-other' })]);

    const error = await rejectionOf(makeService().start(CID, { capturePrincipal: DOCTOR }));

    expect(bodyOf(error)).toMatchObject({ code: 'CONSULTATION_CAPTURE_HELD', holder: { heldByCaller: false, leaseExpiresAt: null } });
    expectNothingWritten();
  });

  it('free + a live session of the SAME principal → resumes (PB-3)', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    rowsAre([openRow('s-a', '2026-11-01T09:59:00Z', { type: 'user', id: 'doctor-1' })]);

    const state = await makeService().start(CID, { capturePrincipal: DOCTOR });

    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: false });
  });
});

describe("review #4 — naming the holder's session joins only for the holder's own principal", () => {
  beforeEach(() => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));
    claimAnswers({ outcome: 'joined', lease: lease({ holderKey: 'session:s-a', sessionIds: ['s-a'], principal: DOCTOR }) });
  });

  it('own principal → joins and resumes', async () => {
    const state = await makeService().start(CID, { sttSessionId: 's-a', capturePrincipal: DOCTOR });
    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, captureHeld: true });
  });

  it('a foreign principal naming the holder session → 409 held (heldByCaller false), nothing written, nothing released', async () => {
    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-a', capturePrincipal: SA }));

    expect(bodyOf(error)).toMatchObject({ code: 'CONSULTATION_CAPTURE_HELD', holder: { heldByCaller: false, credentialClass: 'jwt' } });
    expectNothingWritten();
    expect(mockLock.release).not.toHaveBeenCalled();
  });

  it('takeover does not turn naming a foreign session into a join', async () => {
    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-a', takeover: true, capturePrincipal: SA }));
    expect(bodyOf(error).code).toBe('CONSULTATION_CAPTURE_HELD');
    expect(mockEvents.auditCaptureTakeover).not.toHaveBeenCalled();
  });
});

describe('review #7 — captureView reads the flag before the consultation', () => {
  it('exclusive off ⇒ undefined without loading the consultation', async () => {
    exclusive(false);
    expect(await makeService().captureView(CID, { capturePrincipal: DOCTOR })).toBeUndefined();
    expect(mockConsultationRepository.findByIdOrNull).not.toHaveBeenCalled();
    expect(mockLock.resolvePolicy).toHaveBeenCalledWith(TENANT);
  });
});
