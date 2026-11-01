/**
 * TASK-1100 L7a — the consultation lifecycle for a CAPTURE GROUP (AC-2, AC-3, AC-4).
 *
 * A capture group is N unmixed per-microphone STT sessions bound to one consultation. `start` with
 * `sttSessionIds` binds every named member at once; the gateway hands the service the group's
 * ACTIVE members (`captureGroup`, read off its session bindings), and the service owns the rules:
 *
 *   - order: every named session live (409 `STT_SESSION_NOT_ACTIVE`) → one group, every id a
 *     member, distinct mics (400 `CAPTURE_GROUP_INVALID`) → at most `stt.captureGroup.maxMicrophones`
 *     (400 `CAPTURE_GROUP_TOO_LARGE`) → the transition. A refused start writes nothing;
 *   - supersede is group-aware: a start binding group G supersedes every older live bound session
 *     OUTSIDE G, plus an older session IN G that carries the same `micId` as a started one. A sibling
 *     in G is never superseded. An ungrouped start is a group of one (pinned unchanged by the
 *     TASK-1003 suite);
 *   - pause / resume / stop reach every live member (they address every live binding).
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConsultationEntity, ConsultationStatus, ResourceStatusType, TranscriptionJobType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { STT_SESSION_SUPERSEDED_EVENT } from '../../consultation/stt-session-superseded.event';
import { STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY } from '../../../settings-registry/descriptors/stt-capture-group.descriptors';
import { STREAM_SESSION_AUDIO_KEY_PREFIX } from '../../../stt/streaming/stream-metadata-timeline';

const TENANT = 'tenant-1';
const CID = 'c-1';
const GROUP = '01990000-0000-7000-8000-0000000000aa';
const OTHER_GROUP = '01990000-0000-7000-8000-0000000000bb';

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
const mockEvents = { publish: vi.fn() };
const mockBridge = { writeControlCommand: vi.fn() };
const mockTranscriptRecord = { awaitFinal: vi.fn() };
const mockSettings = { resolveEffective: vi.fn() };
const mockMarkers = { eval: vi.fn(), exists: vi.fn() };

function makeEntity(status: ConsultationStatus = ConsultationStatus.OPEN): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-31'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    status,
    degradedReasons: [],
    currentEncounterSeq: 2,
    recordingCursorMs: 4500,
    createdAt: new Date('2026-10-31T00:00:00Z'),
    updatedAt: new Date('2026-10-31T00:00:00Z'),
    createdBy: 'user-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    metaData: undefined,
    version: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

function makeService() {
  return new ConsultationLifecycleService(
    mockConsultationRepository as any,
    { findBySeq: vi.fn().mockResolvedValue(null), endEncounter: vi.fn().mockResolvedValue(true) } as any,
    { findFullTranscript: vi.fn().mockResolvedValue(null) } as any,
    {} as any,
    {} as any,
    mockEvents as any,
    mockEventEmitter as any,
    mockClsService as any,
    mockTranscriptionJobs as any,
    mockStreamingSessions as any,
    mockBridge as any,
    mockTranscriptRecord as any,
    mockSettings as any,
    undefined,
    mockMarkers as any,
  );
}

/** An open STREAMING row, the shape `createForStreamSession` writes. */
function openRow(streamSessionId: string, createdAt: string, metaData: Record<string, unknown> = {}) {
  return {
    id: `job-${streamSessionId}`,
    jobType: TranscriptionJobType.STREAMING,
    consultationId: CID,
    streamSessionId,
    completedAt: null,
    createdAt: new Date(createdAt),
    metaData,
  };
}

/** Rows of the consultation; a `streamSessionId` lookup (the offset stamp) answers that session's own row. */
function rowsAre(rows: ReturnType<typeof openRow>[]) {
  mockTranscriptionJobs.findAll.mockImplementation(async (query: { filters?: { streamSessionId?: string; consultationId?: string } }) => {
    const sessionId = query?.filters?.streamSessionId;
    if (sessionId) return rows.filter((row) => row.streamSessionId === sessionId).map((row) => ({ ...row, metaData: { ...row.metaData } }));
    return rows;
  });
}

function sttStatuses(byId: Record<string, 'active' | 'finalizing' | 'closed' | null | Error>) {
  mockStreamingSessions.getSessionStatus.mockImplementation(async (sessionId: string) => {
    const status = byId[sessionId];
    if (status instanceof Error) throw status;
    return status === null || status === undefined ? null : { sessionId, status };
  });
}

const supersedeEmits = () =>
  mockEventEmitter.emit.mock.calls.filter(([event]) => event === STT_SESSION_SUPERSEDED_EVENT).map(([, payload]) => payload);

const bindingReads = () =>
  mockTranscriptionJobs.findAll.mock.calls.filter(([query]) => (query as { filters?: { consultationId?: string } })?.filters?.consultationId === CID);

function group(members: Array<[sessionId: string, micId: string]>, captureGroupId = GROUP) {
  return { captureGroupId, members: members.map(([sessionId, micId]) => ({ sessionId, micId })) };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

function codeOf(error: unknown): unknown {
  return ((error as BadRequestException | ConflictException).getResponse() as { code?: string }).code;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockClsService.get.mockImplementation((key: string) => {
    if (key === 'user') return { id: 'doctor-1' };
    if (key === 'tenantId') return TENANT;
    return null;
  });
  mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity());
  mockConsultationRepository.updateWithVersion.mockImplementation(async (_id: string, entity: ConsultationEntity) => entity);
  mockConsultationRepository.touchActivity.mockResolvedValue(true);
  mockConsultationRepository.setProcessing.mockResolvedValue(true);
  mockEvents.publish.mockResolvedValue(undefined);
  mockBridge.writeControlCommand.mockResolvedValue(undefined);
  mockTranscriptRecord.awaitFinal.mockResolvedValue('complete');
  mockTranscriptionJobs.update.mockImplementation(async (_id: string, job: unknown) => job);
  mockSettings.resolveEffective.mockRejectedValue(new Error('unset'));
  rowsAre([openRow('s-doc', '2026-10-31T10:05:00Z'), openRow('s-pat', '2026-10-31T10:05:01Z')]);
  sttStatuses({ 's-doc': 'active', 's-pat': 'active' });
  mockMarkers.eval.mockResolvedValue(1);
  mockMarkers.exists.mockResolvedValue(false);
});

describe('ConsultationLifecycleService.start — a capture group (sttSessionIds)', () => {
  it('binds every member: OPEN → RECORDING once, each member job stamped with the recording offset and encounter, echoes the ids and the group', async () => {
    const state = await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
    });

    expect(mockConsultationRepository.updateWithVersion).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({
      consultationId: CID,
      status: ConsultationStatus.RECORDING,
      recording: true,
      sessionIds: ['s-doc', 's-pat'],
      captureGroupId: GROUP,
    });
    expect(state).not.toHaveProperty('sessionId');
    const stamped = mockTranscriptionJobs.update.mock.calls.map(([id, job]) => [id, (job as { metaData: Record<string, unknown> }).metaData]);
    expect(stamped).toEqual(
      expect.arrayContaining([
        ['job-s-doc', expect.objectContaining({ recordingOffsetMs: 4500, encounterSeq: 2 })],
        ['job-s-pat', expect.objectContaining({ recordingOffsetMs: 4500, encounterSeq: 2 })],
      ]),
    );
    expect(stamped).toHaveLength(2);
    expect(mockEvents.publish).toHaveBeenCalledWith(expect.anything(), 'started');
  });

  it('refuses a member apps/stt reports not active with 409 STT_SESSION_NOT_ACTIVE — before the group rules, and writes nothing', async () => {
    sttStatuses({ 's-doc': 'active', 's-gone': 'closed' });

    // `s-gone` is also not a member: liveness answers first.
    const error = await rejectionOf(makeService().start(CID, { sttSessionIds: ['s-doc', 's-gone'], captureGroup: group([['s-doc', 'usb-left']]) }));

    expect(error).toBeInstanceOf(ConflictException);
    expect(codeOf(error)).toBe('STT_SESSION_NOT_ACTIVE');
    expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(mockTranscriptionJobs.update).not.toHaveBeenCalled();
  });

  it.each([
    ['the ids share no capture group', undefined],
    ['an id is not an active member of the group', group([['s-doc', 'usb-left']])],
    [
      'two ids carry the same micId',
      group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-left'],
      ]),
    ],
  ])('400 CAPTURE_GROUP_INVALID when %s, and writes nothing', async (_case, captureGroup) => {
    const error = await rejectionOf(makeService().start(CID, { sttSessionIds: ['s-doc', 's-pat'], captureGroup }));

    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('CAPTURE_GROUP_INVALID');
    expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('400 START_SESSION_TARGET_CONFLICT when both the single id and the ids are named', async () => {
    const error = await rejectionOf(
      makeService().start(CID, { sttSessionId: 's-doc', sttSessionIds: ['s-doc'], captureGroup: group([['s-doc', 'usb-left']]) }),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('START_SESSION_TARGET_CONFLICT');
    expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it("400 CAPTURE_GROUP_TOO_LARGE above the tenant's stt.captureGroup.maxMicrophones", async () => {
    mockSettings.resolveEffective.mockImplementation(async (key: string) => {
      if (key === STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY) return { key, value: 1 };
      throw new Error('unset');
    });

    const error = await rejectionOf(
      makeService().start(CID, {
        sttSessionIds: ['s-doc', 's-pat'],
        captureGroup: group([
          ['s-doc', 'usb-left'],
          ['s-pat', 'usb-right'],
        ]),
      }),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'CAPTURE_GROUP_TOO_LARGE', max: 1, requested: 2 });
    expect(mockSettings.resolveEffective).toHaveBeenCalledWith(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, expect.objectContaining({ tenantId: TENANT }));
    expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
  });

  it.each([
    ['unresolvable', new Error('unset')],
    ['out of range', { key: STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, value: 9 }],
  ])('an %s maxMicrophones serves the default of 3', async (_case, answer) => {
    if (answer instanceof Error) mockSettings.resolveEffective.mockRejectedValue(answer);
    else mockSettings.resolveEffective.mockResolvedValue(answer);
    const ids = ['m-1', 'm-2', 'm-3', 'm-4'];
    sttStatuses(Object.fromEntries(ids.map((id) => [id, 'active' as const])));
    const members = group(ids.map((id, i) => [id, `mic-${i}`] as [string, string]));

    expect(codeOf(await rejectionOf(makeService().start(CID, { sttSessionIds: ids, captureGroup: members })))).toBe('CAPTURE_GROUP_TOO_LARGE');
    await expect(makeService().start(CID, { sttSessionIds: ids.slice(0, 3), captureGroup: members })).resolves.toMatchObject({
      sessionIds: ids.slice(0, 3),
    });
  });
});

describe('ConsultationLifecycleService.start — group-aware supersede by the durable binding', () => {
  it('supersedes every older live session OUTSIDE the group, never a sibling (named or not)', async () => {
    rowsAre([
      openRow('s-pat', '2026-10-31T10:05:01Z'),
      openRow('s-doc', '2026-10-31T10:05:00Z'),
      openRow('s-nurse', '2026-10-31T10:04:00Z'), // sibling in G, not named in this start
      openRow('s-old', '2026-10-31T10:00:00Z'), // ungrouped, older
    ]);
    sttStatuses({ 's-doc': 'active', 's-pat': 'active', 's-nurse': 'active', 's-old': 'active' });

    await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
        ['s-nurse', 'usb-centre'],
      ]),
      supersedeByDurableBinding: true,
    });

    expect(supersedeEmits()).toEqual([{ tenantId: TENANT, consultationId: CID, supersededSessionId: 's-old', supersedingSessionId: 's-doc' }]);
  });

  it('a new group supersedes the previous group, member by member', async () => {
    rowsAre([
      openRow('g2-b', '2026-10-31T10:10:01Z'),
      openRow('g2-a', '2026-10-31T10:10:00Z'),
      openRow('g1-b', '2026-10-31T10:00:01Z'),
      openRow('g1-a', '2026-10-31T10:00:00Z'),
    ]);
    sttStatuses({ 'g2-a': 'active', 'g2-b': 'active', 'g1-a': 'active', 'g1-b': 'active' });

    await makeService().start(CID, {
      sttSessionIds: ['g2-a', 'g2-b'],
      captureGroup: group(
        [
          ['g2-a', 'usb-left'],
          ['g2-b', 'usb-right'],
        ],
        OTHER_GROUP,
      ),
      supersedeByDurableBinding: true,
    });

    expect(supersedeEmits().map((event) => (event as { supersededSessionId: string }).supersededSessionId)).toEqual(['g1-b', 'g1-a']);
  });

  it('a mic hot-swap supersedes only the OLDER session of that mic, superseded by its replacement', async () => {
    rowsAre([
      openRow('s-doc-2', '2026-10-31T10:07:00Z'), // replacement for usb-left
      openRow('s-pat', '2026-10-31T10:05:01Z'),
      openRow('s-doc', '2026-10-31T10:05:00Z'),
    ]);
    sttStatuses({ 's-doc-2': 'active', 's-pat': 'active', 's-doc': 'active' });

    await makeService().start(CID, {
      sttSessionIds: ['s-doc-2'],
      captureGroup: group([
        ['s-doc-2', 'usb-left'],
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
      supersedeByDurableBinding: true,
    });

    expect(supersedeEmits()).toEqual([{ tenantId: TENANT, consultationId: CID, supersededSessionId: 's-doc', supersedingSessionId: 's-doc-2' }]);
  });

  it('never supersedes a NEWER session outside the group, so racing starts cannot supersede each other', async () => {
    rowsAre([
      openRow('s-newer', '2026-10-31T10:09:00Z'),
      openRow('s-pat', '2026-10-31T10:05:01Z'),
      openRow('s-doc', '2026-10-31T10:05:00Z'),
      openRow('s-old', '2026-10-31T10:00:00Z'),
    ]);
    sttStatuses({ 's-newer': 'active', 's-pat': 'active', 's-doc': 'active', 's-old': 'active' });

    await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
      supersedeByDurableBinding: true,
    });

    expect(supersedeEmits().map((event) => (event as { supersededSessionId: string }).supersededSessionId)).toEqual(['s-old']);
  });

  it('a single-id start of a grouped session spares its siblings (a group of one is only an UNGROUPED start)', async () => {
    rowsAre([openRow('s-pat', '2026-10-31T10:05:01Z'), openRow('s-doc', '2026-10-31T10:05:00Z'), openRow('s-old', '2026-10-31T10:00:00Z')]);
    sttStatuses({ 's-doc': 'active', 's-pat': 'active', 's-old': 'active' });

    const state = await makeService().start(CID, {
      sttSessionId: 's-pat',
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
      supersedeByDurableBinding: true,
    });

    expect(supersedeEmits().map((event) => (event as { supersededSessionId: string }).supersededSessionId)).toEqual(['s-old']);
    // The single-id echo is unchanged.
    expect(state).toMatchObject({ sessionId: 's-pat' });
    expect(state).not.toHaveProperty('sessionIds');
  });

  it('an ungrouped single-id start keeps last-writer-wins: every older live session is superseded', async () => {
    rowsAre([openRow('s-new', '2026-10-31T10:05:00Z'), openRow('s-doc', '2026-10-31T10:01:00Z'), openRow('s-pat', '2026-10-31T10:01:01Z')]);
    sttStatuses({ 's-new': 'active', 's-doc': 'active', 's-pat': 'active' });

    await makeService().start(CID, { sttSessionId: 's-new', supersedeByDurableBinding: true });

    expect(supersedeEmits().map((event) => (event as { supersededSessionId: string }).supersededSessionId)).toEqual(['s-doc', 's-pat']);
  });

  it('supersedes nothing unless asked', async () => {
    await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
    });

    expect(bindingReads()).toEqual([]);
    expect(supersedeEmits()).toEqual([]);
  });

  it('a failed row read never fails a group start', async () => {
    mockTranscriptionJobs.findAll.mockRejectedValue(new Error('db down'));

    await expect(
      makeService().start(CID, {
        sttSessionIds: ['s-doc', 's-pat'],
        captureGroup: group([
          ['s-doc', 'usb-left'],
          ['s-pat', 'usb-right'],
        ]),
        supersedeByDurableBinding: true,
      }),
    ).resolves.toMatchObject({ sessionIds: ['s-doc', 's-pat'] });
    expect(supersedeEmits()).toEqual([]);
  });
});

describe('ConsultationLifecycleService — pause / resume / stop reach every member (AC-4)', () => {
  it('pause sends the pause control to every live member', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));

    await makeService().pause(CID);

    expect(mockBridge.writeControlCommand.mock.calls).toEqual(
      expect.arrayContaining([
        ['s-doc', 'pause'],
        ['s-pat', 'pause'],
      ]),
    );
    expect(mockBridge.writeControlCommand).toHaveBeenCalledTimes(2);
  });

  it('a start from PAUSED resumes every live member', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.PAUSED));

    await makeService().start(CID, {
      sttSessionIds: ['s-doc', 's-pat'],
      captureGroup: group([
        ['s-doc', 'usb-left'],
        ['s-pat', 'usb-right'],
      ]),
    });

    const resumed = mockBridge.writeControlCommand.mock.calls.filter(([, action]) => action === 'resume').map(([id]) => id);
    expect(resumed.sort()).toEqual(['s-doc', 's-pat']);
  });

  it('stop finalizes every live member and awaits the final transcript over all of them', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));

    await makeService().stop(CID);

    const finalized = mockBridge.writeControlCommand.mock.calls.filter(([, action]) => action === 'finalize').map(([id]) => id);
    expect(finalized.sort()).toEqual(['s-doc', 's-pat']);
    expect(mockTranscriptRecord.awaitFinal).toHaveBeenCalledWith(
      CID,
      expect.arrayContaining(['s-doc', 's-pat']),
      expect.any(Number),
      expect.objectContaining({ settledWithoutFinal: expect.any(Function) }),
    );
    expect((mockTranscriptRecord.awaitFinal.mock.calls[0] as unknown[])[1]).toHaveLength(2);
  });
});

// TASK-1100 follow-up — a stop on members that never streamed audio no longer waits the whole
// final-transcript timeout: a member counts as settled once apps/stt no longer reports it active AND
// the gateway never marked it as having forwarded audio. A member that streamed is still awaited.
describe('ConsultationLifecycleService.stop — members that never streamed audio', () => {
  async function settledPredicate(): Promise<(sttSessionId: string) => Promise<boolean>> {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.RECORDING));
    await makeService().stop(CID);
    const options = (mockTranscriptRecord.awaitFinal.mock.calls[0] as unknown[])[3] as { settledWithoutFinal?: (id: string) => Promise<boolean> };
    expect(options?.settledWithoutFinal).toBeTypeOf('function');
    return options.settledWithoutFinal!;
  }

  const audioMarked = (...ids: string[]) =>
    mockMarkers.exists.mockImplementation(async (key: string) => ids.some((id) => key === `${STREAM_SESSION_AUDIO_KEY_PREFIX}${id}`));

  it('settles a member with no audio marker once apps/stt has finalized it (closed, finalizing or gone)', async () => {
    const settled = await settledPredicate();
    sttStatuses({ 's-doc': null, 's-pat': 'closed' });
    expect(await settled('s-doc')).toBe(true);
    expect(await settled('s-pat')).toBe(true);
    sttStatuses({ 's-doc': 'finalizing' });
    expect(await settled('s-doc')).toBe(true);
    expect(mockMarkers.exists).toHaveBeenCalledWith(`${STREAM_SESSION_AUDIO_KEY_PREFIX}s-doc`);
  });

  it('never settles a member that forwarded audio, without asking apps/stt', async () => {
    const settled = await settledPredicate();
    audioMarked('s-doc');
    sttStatuses({ 's-doc': null });
    mockStreamingSessions.getSessionStatus.mockClear();
    expect(await settled('s-doc')).toBe(false);
    expect(mockStreamingSessions.getSessionStatus).not.toHaveBeenCalled();
  });

  it('does not settle a member apps/stt still reports active, or cannot be asked about', async () => {
    const settled = await settledPredicate();
    sttStatuses({ 's-doc': 'active', 's-pat': new Error('stt down') });
    expect(await settled('s-doc')).toBe(false);
    expect(await settled('s-pat')).toBe(false);
  });

  it('does not settle when the audio marker cannot be read', async () => {
    const settled = await settledPredicate();
    mockMarkers.exists.mockRejectedValue(new Error('redis down'));
    sttStatuses({ 's-doc': null });
    expect(await settled('s-doc')).toBe(false);
  });
});
