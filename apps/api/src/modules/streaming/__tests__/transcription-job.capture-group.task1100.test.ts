/**
 * TASK-1100 (AC-1, OD-5) — `POST stream/session` capture-group binding.
 *
 *  · `captureGroupId` and `micId` travel together (400 `CAPTURE_GROUP_INVALID` otherwise)
 *  · a micId is unique within its group, a group belongs to ONE consultation and ONE caller
 *  · a group never outgrows the tenant's `stt.captureGroup.maxMicrophones` (400 `CAPTURE_GROUP_TOO_LARGE`)
 *  · the declaration is stored on the binding + meta and echoed; never sent to `apps/stt`
 *  · a session that declares nothing is exactly what it was
 */
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { CacheStoreUnavailableError } from '@arcaai/applications';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionJobController } from '../transcription-job.controller';

const GROUP = '0193a0b1-0000-7000-8000-00000000a0a0';

const spec = {
  schemaVersion: 1,
  runtimeKey: 'agent-v-1',
  agent: { slug: 'realtime-transcription', versionId: 'agent-v-1', versionNumber: 1, tenantId: '0'.repeat(36), source: 'tenant' },
  models: { asr: { role: 'asr', slug: 'whisper' } },
  audioFrontEnd: {},
  decoding: {},
  postProcessing: {},
  streaming: {},
  instruction: { initialPrompt: null, hotwords: [] },
  fallback: { kind: 'none', autoSwitch: false, switchAfterConsecutiveFailures: 3, spec: null },
};

const member = (sessionId: string, micId: string, extra: Record<string, unknown> = {}) => ({
  sessionId,
  userId: 'user-1',
  captureGroupId: GROUP,
  micId,
  consultationId: 'consult-1',
  ...extra,
});

function build(opts: { members?: unknown[]; max?: unknown; withSettings?: boolean } = {}) {
  const m = {
    jobService: {},
    realtimeService: {},
    sessionService: { createSession: vi.fn().mockResolvedValue({ sessionId: 'sess-new', status: 'active', maxConcurrent: 10, currentActive: 1 }), removeSession: vi.fn() },
    cls: { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : { id: 'user-1', tenantId: 'tenant-1' })) },
    blobStorage: { resolveDescriptor: vi.fn().mockResolvedValue(null) },
    tenantBucketService: { getBucketBySlug: vi.fn(), getBucketByPurpose: vi.fn() },
    streamTicketService: { issueTicket: vi.fn().mockResolvedValue({ ticket: 't', expiresAt: 1 }) },
    binding: { bind: vi.fn(), bindSessionMeta: vi.fn(), clear: vi.fn(), listGroupMembers: vi.fn().mockResolvedValue(opts.members ?? []) },
    entitlements: { assertConcurrencyQuota: vi.fn() },
    asrResolver: { resolve: vi.fn().mockResolvedValue({ spec }) },
    settings: { resolve: vi.fn().mockReturnValue({ value: opts.max, source: 'tenant' }) },
  };
  const controller = new TranscriptionJobController(
    m.jobService as never,
    m.realtimeService as never,
    m.sessionService as never,
    m.cls as never,
    m.blobStorage as never,
    m.tenantBucketService as never,
    m.streamTicketService as never,
    m.binding as never,
    m.entitlements as never,
    undefined,
    m.asrResolver as never,
    undefined,
    undefined,
    undefined,
    opts.withSettings === false ? undefined : (m.settings as never),
  );
  return { controller, m };
}

const body = (extra: Record<string, unknown> = {}) => ({ agentSlug: 'realtime-transcription', consultationId: 'consult-1', ...extra }) as never;

const codeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse();
  }
  throw new Error('expected a 400');
};

beforeEach(() => vi.clearAllMocks());

describe('createStreamSession — capture group declaration (TASK-1100)', () => {
  it('stores the declaration on binding + meta and echoes it', async () => {
    const { controller, m } = build();

    const out = await controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' }));

    expect(m.binding.bind).toHaveBeenCalledWith('sess-new', 'tenant-1', expect.anything(), expect.any(Number), {
      captureGroupId: GROUP,
      micId: 'usb-left',
      speakerRole: 'CLINICIAN',
      consultationId: 'consult-1',
    });
    expect(m.binding.bindSessionMeta).toHaveBeenCalledWith('sess-new', expect.objectContaining({ captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' }));
    expect(out).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN' });
  });

  it('hands the group to the session service for metering, but the declaration is a gateway concern', async () => {
    const { controller, m } = build();

    await controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-left' }));

    expect(m.sessionService.createSession.mock.calls[0][0]).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left' });
  });

  it('an undeclared session is unchanged: plain bind call, no echo, no group lookup', async () => {
    const { controller, m } = build();

    const out = await controller.createStreamSession(body());

    expect(m.binding.bind).toHaveBeenCalledWith('sess-new', 'tenant-1', expect.anything());
    expect(m.binding.listGroupMembers).not.toHaveBeenCalled();
    expect(m.binding.bindSessionMeta.mock.calls[0][1]).not.toHaveProperty('captureGroupId');
    expect(out).not.toHaveProperty('captureGroupId');
    expect(out).not.toHaveProperty('micId');
    expect(out).not.toHaveProperty('speakerRole');
    expect(m.sessionService.createSession.mock.calls[0][0]).not.toHaveProperty('captureGroupId');
  });

  it('a declared speakerRole alone (Option C) is stored on meta and echoed, with no group', async () => {
    const { controller, m } = build();

    const out = await controller.createStreamSession(body({ speakerRole: 'PATIENT' }));

    expect(m.binding.bindSessionMeta.mock.calls[0][1]).toMatchObject({ speakerRole: 'PATIENT' });
    expect(m.binding.bind).toHaveBeenCalledWith('sess-new', 'tenant-1', expect.anything());
    expect(out.speakerRole).toBe('PATIENT');
  });

  it.each([
    ['micId without captureGroupId', { micId: 'usb-left' }],
    ['captureGroupId without micId', { captureGroupId: GROUP }],
  ])('refuses %s with CAPTURE_GROUP_INVALID before any STT call', async (_n, extra) => {
    const { controller, m } = build();

    expect(await codeOf(controller.createStreamSession(body(extra)))).toMatchObject({ code: 'CAPTURE_GROUP_INVALID' });
    expect(m.sessionService.createSession).not.toHaveBeenCalled();
    expect(m.entitlements.assertConcurrencyQuota).not.toHaveBeenCalled();
  });

  it('refuses a group on a workflowSlug session (consultation-only)', async () => {
    const { controller } = build();

    expect(
      await codeOf(controller.createStreamSession({ agentSlug: 'a', workflowSlug: 'w', captureGroupId: GROUP, micId: 'm' } as never)),
    ).toMatchObject({ code: 'CAPTURE_GROUP_INVALID' });
  });

  it('refuses a group with no consultation to bind it to', async () => {
    const { controller } = build();

    expect(await codeOf(controller.createStreamSession({ agentSlug: 'a', captureGroupId: GROUP, micId: 'm' } as never))).toMatchObject({
      code: 'CAPTURE_GROUP_INVALID',
    });
  });

  // Review A (finding 3) — this used to refuse a micId still live in the group, which made the
  // README's mic hot-swap ("new session, same micId") a 400 until the old binding cleared.
  it('admits a hot-swap: the same caller, on the same consultation, reusing a live micId (the later start supersedes the old member)', async () => {
    const { controller, m } = build({ members: [member('s-a', 'usb-left'), member('s-b', 'usb-right')] });

    await expect(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-left' }))).resolves.toMatchObject({ micId: 'usb-left' });
    expect(m.sessionService.createSession).toHaveBeenCalled();
  });

  it('a hot-swap does not count against maxMicrophones: the replaced member is leaving', async () => {
    const { controller } = build({ members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')], max: 3 });

    await expect(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm2' }))).resolves.toMatchObject({ micId: 'm2' });
  });

  it.each([
    ['another caller reusing a live micId', { userId: 'someone-else' }, 'usb-left'],
    ['another consultation reusing a live micId', { consultationId: 'consult-OTHER' }, 'usb-left'],
  ])('still refuses %s', async (_n, foreign, micId) => {
    const { controller, m } = build({ members: [member('s-a', 'usb-left', foreign)] });

    expect(await codeOf(controller.createStreamSession(body({ captureGroupId: GROUP, micId })))).toMatchObject({ code: 'CAPTURE_GROUP_INVALID' });
    expect(m.sessionService.createSession).not.toHaveBeenCalled();
  });

  it('refuses a group already bound to a different consultation', async () => {
    const { controller } = build({ members: [member('s-a', 'usb-left', { consultationId: 'consult-OTHER' })] });

    expect(await codeOf(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-right' })))).toMatchObject({ code: 'CAPTURE_GROUP_INVALID' });
  });

  it('refuses a group whose live members belong to another caller', async () => {
    const { controller } = build({ members: [member('s-a', 'usb-left', { userId: 'someone-else' })] });

    expect(await codeOf(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-right' })))).toMatchObject({ code: 'CAPTURE_GROUP_INVALID' });
  });

  // Review A (finding 4) — the refusal of someone else's group must not say whose it is.
  it('answers a foreign group with ONE generic body: the same for another consultation and another caller, revealing neither', async () => {
    const consultation = build({ members: [member('s-a', 'usb-left', { consultationId: 'consult-OTHER' })] });
    const caller = build({ members: [member('s-a', 'usb-left', { userId: 'someone-else' })] });

    const a = await codeOf(consultation.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-right' })));
    const b = await codeOf(caller.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-right' })));

    expect(a).toEqual(b);
    expect(Object.keys(a as object).sort()).toEqual(['code', 'message']);
    expect((a as { message: string }).message).not.toMatch(/already|bound|consultation|caller|another/i);
  });

  it('TASK-1184 W8 E6 — a binding store outage while reading the group is a retryable 503, and no session is created', async () => {
    const { controller, m } = build();
    m.binding.listGroupMembers.mockRejectedValueOnce(new CacheStoreUnavailableError('command_failed'));

    await expect(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-left' }))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(m.sessionService.createSession).not.toHaveBeenCalled();
  });

  it('accepts a second distinct mic of the same consultation and caller', async () => {
    const { controller, m } = build({ members: [member('s-a', 'usb-left')] });

    await expect(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'usb-right' }))).resolves.toMatchObject({ micId: 'usb-right' });
    expect(m.binding.listGroupMembers).toHaveBeenCalledWith('tenant-1', GROUP);
  });

  it('refuses a member past the default of 3 microphones with CAPTURE_GROUP_TOO_LARGE', async () => {
    const { controller } = build({ members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')], max: undefined });

    expect(await codeOf(controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm4' })))).toMatchObject({
      code: 'CAPTURE_GROUP_TOO_LARGE',
      max: 3,
    });
  });

  it('honours the tenant setting: a max of 2 refuses the third, a max of 4 admits it', async () => {
    const two = build({ members: [member('a', 'm1'), member('b', 'm2')], max: 2 });
    expect(await codeOf(two.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm3' })))).toMatchObject({ code: 'CAPTURE_GROUP_TOO_LARGE', max: 2 });
    expect(two.m.settings.resolve).toHaveBeenCalledWith('stt.captureGroup.maxMicrophones', 'tenant-1');

    const four = build({ members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')], max: 4 });
    await expect(four.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm4' }))).resolves.toBeDefined();
  });

  it('serves the default 3 for a stored value outside 1..4, and when no settings service is wired', async () => {
    const bad = build({ members: [member('a', 'm1'), member('b', 'm2'), member('c', 'm3')], max: 9 });
    expect(await codeOf(bad.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm4' })))).toMatchObject({ code: 'CAPTURE_GROUP_TOO_LARGE', max: 3 });

    const bare = build({ members: [member('a', 'm1'), member('b', 'm2')], withSettings: false });
    await expect(bare.controller.createStreamSession(body({ captureGroupId: GROUP, micId: 'm3' }))).resolves.toBeDefined();
  });
});
