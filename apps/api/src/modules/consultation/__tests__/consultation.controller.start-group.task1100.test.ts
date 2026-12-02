/**
 * TASK-1100 L7a — `POST consultations/:id/start { sessionIds }` on the controller seam (AC-2, AC-12).
 *
 * The controller owns what only the gateway can read — the session bindings — and the 404s they
 * prove: an id that is unknown, another tenant's, another principal's or bound to another
 * consultation is 404 (never 403), before the lifecycle runs. It hands the lifecycle the group's
 * ACTIVE members on this consultation; the lifecycle owns liveness (409) → group rules (400) →
 * size (400) → the transition (pinned in `consultation-lifecycle.capture-group.task1100.test.ts`).
 *
 * A single-id start is unchanged (pinned in `consultation.controller.lifecycle.task1045.test.ts`),
 * except that a GROUPED single session hands its group over too, so its supersede spares siblings.
 */
import 'reflect-metadata';
import { AsyncLocalStorage } from 'node:async_hooks';
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { describe, expect, it, vi } from 'vitest';
import { CacheStoreUnavailableError } from '@arcaai/applications';
import { ConsultationController } from '../consultation.controller';

const ID = '01990000-0000-7000-8000-000000000001';
const OTHER_CONSULTATION = '01990000-0000-7000-8000-000000000002';
const GROUP = '01990000-0000-7000-8000-0000000000aa';
const OTHER_GROUP = '01990000-0000-7000-8000-0000000000bb';
const S_DOC = '01990000-0000-7000-8000-00000000d0c1';
const S_PAT = '01990000-0000-7000-8000-00000000ba71';
const S_NURSE = '01990000-0000-7000-8000-0000000000e5';
const DOCTOR = 'doctor-1';
const TENANT = 'tenant-1';

type Binding = { tenantId: string; userId: string | null; captureGroupId?: string; micId?: string; consultationId?: string };

function grouped(micId: string, overrides: Partial<Binding> = {}): Binding {
  return { tenantId: TENANT, userId: DOCTOR, captureGroupId: GROUP, micId, consultationId: ID, ...overrides };
}

function buildController(bindings: Record<string, Binding> = {}, opts: { finalized?: Record<string, Binding>; wired?: boolean } = {}) {
  const lifecycleService = {
    start: vi.fn(async (_id: string, options: { sttSessionId?: string; sttSessionIds?: string[]; captureGroup?: { captureGroupId: string } }) => ({
      consultationId: ID,
      status: 'RECORDING',
      processing: 'IDLE',
      encounterSeq: 1,
      recording: true,
      paused: false,
      version: 4,
      updatedAt: '2026-10-31T10:00:00.000Z',
      ...(options.sttSessionIds
        ? { sessionIds: options.sttSessionIds, captureGroupId: options.captureGroup?.captureGroupId }
        : options.sttSessionId
          ? { sessionId: options.sttSessionId }
          : {}),
    })),
  };
  const consultationService = {
    getById: vi.fn().mockResolvedValue({ id: ID, doctorId: DOCTOR, status: 'OPEN', version: 4 }),
    startRecording: vi.fn().mockResolvedValue({ id: ID, doctorId: DOCTOR, status: 'RECORDING', version: 5 }),
  };
  const liveDocumentationService = {
    whenStopped: vi.fn().mockResolvedValue(undefined),
    isActive: vi.fn().mockReturnValue(false),
    start: vi.fn(),
  };
  const all = { ...bindings };
  const streamSessionBinding = {
    lookupBinding: vi.fn(async (sessionId: string) => all[sessionId] ?? null),
    lookupFinalized: vi.fn(async (sessionId: string) => opts.finalized?.[sessionId] ?? null),
    listGroupMembers: vi.fn(async (tenantId: string, captureGroupId: string) =>
      Object.entries(all)
        .filter(([, b]) => b.tenantId === tenantId && b.captureGroupId === captureGroupId && b.micId)
        .map(([sessionId, b]) => ({ sessionId, userId: b.userId, captureGroupId, micId: b.micId as string, consultationId: b.consultationId })),
    ),
  };
  const cls = new ClsService(new AsyncLocalStorage());
  const controller: ConsultationController = Object.create(ConsultationController.prototype);
  Object.assign(controller as unknown as Record<string, unknown>, {
    consultationService,
    lifecycleService,
    liveDocumentationService,
    cls,
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    ...(opts.wired === false ? {} : { streamSessionBinding }),
  });
  const inRequest = <T>(fn: () => Promise<T>, principal: 'user' | 'service-account' = 'user'): Promise<T> =>
    cls.run(() => {
      cls.set('tenantId', TENANT);
      if (principal === 'user') cls.set('user', { id: DOCTOR } as never);
      else cls.set('serviceAccount' as never, { id: 'sa-1' } as never);
      return fn();
    });
  return { controller, lifecycleService, consultationService, liveDocumentationService, streamSessionBinding, inRequest };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('POST :id/start { sessionIds } — a capture group', () => {
  it('400 START_SESSION_TARGET_CONFLICT when both sessionId and sessionIds are sent, before anything runs', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left') });

    const error = await rejectionOf(t.inRequest(() => t.controller.start(ID, { sessionId: S_DOC, sessionIds: [S_DOC] })));

    expect(error).toBeInstanceOf(BadRequestException);
    expect(((error as BadRequestException).getResponse() as { code?: string }).code).toBe('START_SESSION_TARGET_CONFLICT');
    expect(t.consultationService.getById).not.toHaveBeenCalled();
    expect(t.lifecycleService.start).not.toHaveBeenCalled();
  });

  it("delegates sttSessionIds with the group's active members on THIS consultation, and echoes sessionIds + captureGroupId", async () => {
    const t = buildController({
      [S_DOC]: grouped('usb-left'),
      [S_PAT]: grouped('usb-right'),
      [S_NURSE]: grouped('usb-centre'),
      // Same group id, another consultation's member: never handed over.
      'stray-1': grouped('usb-x', { consultationId: OTHER_CONSULTATION }),
    });

    const result = await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC, S_PAT] }));

    expect(t.streamSessionBinding.listGroupMembers).toHaveBeenCalledWith(TENANT, GROUP);
    const [, options] = t.lifecycleService.start.mock.calls[0];
    expect(options).toEqual({
      sttSessionIds: [S_DOC, S_PAT],
      captureGroup: { captureGroupId: GROUP, members: expect.any(Array) },
      supersedeByDurableBinding: true,
    });
    expect(
      [...(options as unknown as { captureGroup: { members: Array<{ sessionId: string; micId: string }> } }).captureGroup.members].sort((a, b) =>
        a.micId.localeCompare(b.micId),
      ),
    ).toEqual([
      { sessionId: S_NURSE, micId: 'usb-centre' },
      { sessionId: S_DOC, micId: 'usb-left' },
      { sessionId: S_PAT, micId: 'usb-right' },
    ]);
    expect(result).toMatchObject({ consultationId: ID, status: 'RECORDING', sessionIds: [S_DOC, S_PAT], captureGroupId: GROUP });
    expect(t.liveDocumentationService.start).toHaveBeenCalledWith(
      expect.objectContaining({ consultationId: ID, tenantId: TENANT, userId: DOCTOR, sessionId: S_DOC, sessionIds: [S_DOC, S_PAT] }),
    );
  });

  it('a service-account principal starts the group its own sessions belong to', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left', { userId: 'sa-1' }), [S_PAT]: grouped('usb-right', { userId: 'sa-1' }) });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC, S_PAT] }), 'service-account');

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, expect.objectContaining({ sttSessionIds: [S_DOC, S_PAT] }));
  });

  it.each([
    ['unknown', undefined],
    ["another tenant's", grouped('usb-right', { tenantId: 'tenant-2' })],
    ["another principal's", grouped('usb-right', { userId: 'doctor-2' })],
    ['an owner-unproven (legacy)', grouped('usb-right', { userId: null })],
    ["another consultation's", grouped('usb-right', { consultationId: OTHER_CONSULTATION })],
  ])('an %s session is 404 (never 403), and the lifecycle never runs', async (_case, foreign) => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), ...(foreign ? { [S_PAT]: foreign } : {}) });

    const error = await rejectionOf(t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC, S_PAT] })));

    expect(error).toBeInstanceOf(NotFoundException);
    expect(t.lifecycleService.start).not.toHaveBeenCalled();
    expect(t.liveDocumentationService.start).not.toHaveBeenCalled();
  });

  it('a session that already ended (its finalized record is ours) is delegated, so the lifecycle answers 409 STT_SESSION_NOT_ACTIVE', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left') }, { finalized: { [S_PAT]: grouped('usb-right') } });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC, S_PAT] }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, expect.objectContaining({ sttSessionIds: [S_DOC, S_PAT] }));
  });

  it('ids that do not share ONE group are handed over without a group, so the lifecycle answers 400 CAPTURE_GROUP_INVALID', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), [S_PAT]: grouped('usb-right', { captureGroupId: OTHER_GROUP }) });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC, S_PAT] }));

    const [, options] = t.lifecycleService.start.mock.calls[0];
    expect(options).toEqual({ sttSessionIds: [S_DOC, S_PAT], supersedeByDurableBinding: true });
    expect(t.streamSessionBinding.listGroupMembers).not.toHaveBeenCalled();
  });

  it('answers 503 when the session bindings are not wired on this gateway', async () => {
    const t = buildController({}, { wired: false });

    await expect(t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC] }))).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(t.lifecycleService.start).not.toHaveBeenCalled();
  });

  it('TASK-1184 W8 E6 — a binding STORE outage is a retryable 503, never the 404 of a missing session', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left') });
    t.streamSessionBinding.lookupBinding.mockRejectedValueOnce(new CacheStoreUnavailableError('not_connected'));

    const error = await rejectionOf(t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC] })));

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(t.lifecycleService.start).not.toHaveBeenCalled();
  });
});

describe('POST :id/start { sessionId } — a grouped single session', () => {
  it('hands its group over so the supersede spares its siblings; the echo and live session are unchanged', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), [S_PAT]: grouped('usb-right') });

    const result = await t.inRequest(() => t.controller.start(ID, { sessionId: S_PAT }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, {
      sttSessionId: S_PAT,
      supersedeByDurableBinding: true,
      captureGroup: {
        captureGroupId: GROUP,
        members: expect.arrayContaining([
          { sessionId: S_DOC, micId: 'usb-left' },
          { sessionId: S_PAT, micId: 'usb-right' },
        ]),
      },
    });
    expect(result).toMatchObject({ sessionId: S_PAT });
    expect(result).not.toHaveProperty('sessionIds');
    // Review A (finding 1) — the live note gets the group too, so its re-bind spares the sibling
    // (this used to be the bare `sessionId`, which unbound the group and superseded S_DOC).
    expect(t.liveDocumentationService.start).toHaveBeenCalledWith({
      consultationId: ID,
      tenantId: TENANT,
      userId: DOCTOR,
      sessionId: S_PAT,
      captureGroup: {
        captureGroupId: GROUP,
        members: [
          { sessionId: S_PAT, micId: 'usb-right' },
          { sessionId: S_DOC, micId: 'usb-left' },
        ],
      },
    });
  });

  it('an ungrouped single session is delegated exactly as before', async () => {
    const t = buildController({ [S_DOC]: { tenantId: TENANT, userId: DOCTOR } });

    await t.inRequest(() => t.controller.start(ID, { sessionId: S_DOC }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, { sttSessionId: S_DOC, supersedeByDurableBinding: true });
    expect(t.streamSessionBinding.listGroupMembers).not.toHaveBeenCalled();
    expect(t.liveDocumentationService.start).toHaveBeenCalledWith({ consultationId: ID, tenantId: TENANT, userId: DOCTOR, sessionId: S_DOC });
  });

  it("review A (finding 2) — another principal's grouped session is NOT handed its group: the start is the plain single-id one", async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left', { userId: 'doctor-2' }), [S_PAT]: grouped('usb-right', { userId: 'doctor-2' }) });

    await t.inRequest(() => t.controller.start(ID, { sessionId: S_PAT }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, { sttSessionId: S_PAT, supersedeByDurableBinding: true });
    expect(t.streamSessionBinding.listGroupMembers).not.toHaveBeenCalled();
    expect(t.liveDocumentationService.start).toHaveBeenCalledWith({ consultationId: ID, tenantId: TENANT, userId: DOCTOR, sessionId: S_PAT });
  });

  it('a binding lookup that fails never fails the start (the supersede is then ungrouped, as before)', async () => {
    const t = buildController();
    t.streamSessionBinding.lookupBinding.mockRejectedValueOnce(new Error('redis down'));

    await t.inRequest(() => t.controller.start(ID, { sessionId: S_DOC }));

    expect(t.lifecycleService.start).toHaveBeenCalledWith(ID, { sttSessionId: S_DOC, supersedeByDurableBinding: true });
  });

  it('the deprecated recording/start alias forwards the group of a grouped session too', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), [S_PAT]: grouped('usb-right') });

    await t.inRequest(() => t.controller.startRecording(ID, { sessionId: S_PAT }));

    expect(t.consultationService.startRecording).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({
        sttSessionId: S_PAT,
        supersedeByDurableBinding: true,
        captureGroup: expect.objectContaining({ captureGroupId: GROUP }),
      }),
    );
  });
});

/**
 * TASK-1100 review A (finding 1) — every grouped start, even of ONE session, hands the live note the
 * group's live membership as `captureGroup`, the started session(s) first. A member the start
 * replaces on the same mic (a hot-swap) is left out, so the live note supersedes exactly that mic.
 */
describe('POST :id/start — a single-id grouped start hands the live note the whole group', () => {
  const S_DOC_2 = '01990000-0000-7000-8000-00000000d0c2';
  const liveGroupOf = (t: ReturnType<typeof buildController>) =>
    (t.liveDocumentationService.start.mock.calls[0]?.[0] as { captureGroup?: unknown } | undefined)?.captureGroup;

  it('mic hot-swap `start { sessionIds: [A2] }`: A2 replaces A1 on its mic, the sibling stays; the lifecycle still sees A1', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), [S_PAT]: grouped('usb-right'), [S_DOC_2]: grouped('usb-left') });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_DOC_2] }));

    expect(liveGroupOf(t)).toEqual({
      captureGroupId: GROUP,
      members: [
        { sessionId: S_DOC_2, micId: 'usb-left' },
        { sessionId: S_PAT, micId: 'usb-right' },
      ],
    });
    expect(t.liveDocumentationService.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: S_DOC_2 }));
    // The durable supersede needs the old member (it supersedes A1 by its binding).
    const [, options] = t.lifecycleService.start.mock.calls[0];
    expect((options as unknown as { captureGroup: { members: Array<{ sessionId: string }> } }).captureGroup.members.map((m) => m.sessionId).sort()).toEqual(
      [S_DOC, S_DOC_2, S_PAT].sort(),
    );
  });

  it('late joiner `start { sessionIds: [B] }`: B first, the already-started sibling kept', async () => {
    const t = buildController({ [S_DOC]: grouped('usb-left'), [S_PAT]: grouped('usb-right') });

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_PAT] }));

    expect(liveGroupOf(t)).toEqual({
      captureGroupId: GROUP,
      members: [
        { sessionId: S_PAT, micId: 'usb-right' },
        { sessionId: S_DOC, micId: 'usb-left' },
      ],
    });
  });

  it("carries each member's speakerRole from its binding", async () => {
    const t = buildController({ [S_DOC]: { ...grouped('usb-left'), speakerRole: 'CLINICIAN' } as Binding, [S_PAT]: grouped('usb-right') });
    t.streamSessionBinding.listGroupMembers.mockResolvedValueOnce([
      { sessionId: S_DOC, userId: DOCTOR, captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN', consultationId: ID } as never,
      { sessionId: S_PAT, userId: DOCTOR, captureGroupId: GROUP, micId: 'usb-right', consultationId: ID } as never,
    ]);

    await t.inRequest(() => t.controller.start(ID, { sessionIds: [S_PAT] }));

    expect(liveGroupOf(t)).toEqual({
      captureGroupId: GROUP,
      members: [
        { sessionId: S_PAT, micId: 'usb-right' },
        { sessionId: S_DOC, micId: 'usb-left', speakerRole: 'CLINICIAN' },
      ],
    });
  });
});
