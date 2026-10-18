/**
 * TASK-1072 — resuming a guardrail hold.
 *
 * - A gateway-derived run-scoped notice (`metaData.pausedOnNoticeId`) is resumed by signalling the
 *   run with the id it is PARKED on: the harness admits a resolution only for that id, and silently
 *   drops any other — the run would wait out the 24 h hold timeout.
 * - Releasing a hold that paused capture restarts it (e2e V-1: "Acknowledge and continue" during
 *   recording left HOPE PAUSED while audio kept arriving). A clinician's own pause is left alone.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('./support/w0-domains')),
}));

import {
  ConsultationEntity,
  ConsultationProcessing,
  ConsultationStatus,
  GuardrailDirection,
  GuardrailNoticeFactory,
  GuardrailNoticeType,
  type GuardrailNoticeEntity,
} from '@arcaai/domains';
import { GuardrailNoticeService } from '../guardrail-notice.service';
import { GUARDRAIL_PAUSED_ON_NOTICE_KEY } from '../guardrail-hold.service';

const TENANT = 'tenant-1';
const CONSULTATION = 'c-1';
const DOCTOR = 'doctor-1';
const PARKED = '01927f6e-9999-8000-8000-0000000000aa';

function makeNotice(metaData?: Record<string, unknown>): GuardrailNoticeEntity {
  return GuardrailNoticeFactory.CreateGuardrailNotice({
    ...(metaData ? { metaData } : {}),
    tenantId: TENANT,
    consultationId: CONSULTATION,
    runId: 'run-1',
    nodeId: 'n_finalize',
    type: GuardrailNoticeType.BLOCKED,
    direction: GuardrailDirection.INBOUND,
    action: 'block',
    checks: [{ checkId: 'prompt_safety', category: 'unsafe', severity: 'high' }] as never,
    itemIds: ['seg-1'],
    messageKey: 'guardrail.blocked.inbound',
    severity: 'high',
    requiresAcknowledgement: true,
    resumable: true,
    policyVersion: 'pv-1',
    dedupeKey: 'dk',
  });
}

function makeHarness(notice: GuardrailNoticeEntity) {
  const consultations = {
    findByIdOrNull: vi.fn(
      async () =>
        new ConsultationEntity({
          id: CONSULTATION,
          tenantId: TENANT,
          patientId: 'patient-1',
          doctorId: DOCTOR,
          appointmentDate: new Date('2026-10-17'),
          status: ConsultationStatus.PAUSED,
          processing: ConsultationProcessing.AWAITING_REVIEW,
          processingReason: 'GUARDRAIL_HOLD',
          currentEncounterSeq: 1,
          version: 7,
          createdAt: new Date('2026-10-17'),
          updatedAt: new Date('2026-10-17'),
        } as never),
    ),
    setProcessing: vi.fn(async () => true),
  };
  const notices = {
    findByIdOrNull: vi.fn(async (id: string) => (id === notice.id ? notice : null)),
    findAll: vi.fn(async () => []),
    updateWithVersion: vi.fn(async (_id: string, entity: GuardrailNoticeEntity) => entity),
  };
  const harnessGateway = { signalGuardrailResolution: vi.fn(async () => ({ signaled: true })) };
  const holds = { resumeCaptureAfterRelease: vi.fn(async () => true) };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR, roles: [] } : undefined)), set: vi.fn() };
  const service = new GuardrailNoticeService(
    consultations as never,
    notices as never,
    { findByConsultation: vi.fn(async () => []) } as never,
    { findAll: vi.fn(async () => []), setGuardrailStatusMany: vi.fn() } as never,
    { emit: vi.fn() } as never,
    cls as never,
    undefined,
    { publish: vi.fn(async () => ({})) } as never,
    { append: vi.fn(async () => ({})) } as never,
    harnessGateway as never,
    { supersedeGoverningRun: vi.fn(async () => ({ superseded: true })) } as never,
    { findAll: vi.fn(async () => []) } as never,
    undefined,
    undefined,
    undefined,
    holds as never,
  );
  return { service, harnessGateway, holds };
}

const human = { userId: DOCTOR, isMachine: false };

describe('GuardrailNoticeService.resumeHold — TASK-1072', () => {
  it('signals the run with the notice id it is parked on, for a gateway-derived run-scoped notice', async () => {
    const notice = makeNotice({ [GUARDRAIL_PAUSED_ON_NOTICE_KEY]: PARKED });
    const h = makeHarness(notice);
    await h.service.resumeHold(CONSULTATION, { noticeId: notice.id, resolution: 'acknowledged' }, { expectedVersion: 7, caller: human });
    expect(h.harnessGateway.signalGuardrailResolution).toHaveBeenCalledWith('run-1', expect.objectContaining({ noticeId: PARKED, resolution: 'acknowledged' }), TENANT);
  });

  it('signals with the notice`s own id otherwise (unchanged)', async () => {
    const notice = makeNotice();
    const h = makeHarness(notice);
    await h.service.resumeHold(CONSULTATION, { noticeId: notice.id, resolution: 'item_excluded' }, { expectedVersion: 7, caller: human });
    expect(h.harnessGateway.signalGuardrailResolution).toHaveBeenCalledWith('run-1', expect.objectContaining({ noticeId: notice.id }), TENANT);
  });

  it('a release restarts the capture the hold paused', async () => {
    const notice = makeNotice();
    const h = makeHarness(notice);
    await h.service.resumeHold(CONSULTATION, { noticeId: notice.id, resolution: 'item_excluded' }, { expectedVersion: 7, caller: human });
    expect(h.holds.resumeCaptureAfterRelease).toHaveBeenCalledWith(TENANT, CONSULTATION);
  });
});
