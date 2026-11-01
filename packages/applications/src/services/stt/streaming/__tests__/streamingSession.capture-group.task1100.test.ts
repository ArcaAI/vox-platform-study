/**
 * TASK-1100 (OD-5, AC-14) — each member of a capture group meters ITSELF.
 *
 * Own `maxConcurrentSessions` slot (nothing here changes quota), own minutes (the existing
 * per-session idempotency key), and a grouped session's `transcribe.stream` row carries
 * `attributesJson.captureGroupId`. An ungrouped row is byte-identical to today. The id is never
 * sent to `apps/stt`.
 */
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingSessionService } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GROUP = '0193a0b1-0000-7000-8000-00000000a0a0';

const resolvedSpec = (): any => ({
  runtimeKey: 'agent-v1',
  schemaVersion: 1,
  agent: { slug: 'ml-en-consult', versionId: 'agent-version-1', versionNumber: 1, tenantId: 'tenant-1', source: 'tenant' },
  models: { asr: { role: 'asr', slug: 'whisper', taskType: 'SPEECH_TO_TEXT', format: 'GGUF', provider: null, libraryName: 'whisper.cpp' } },
  fallback: { kind: 'none', autoSwitch: false, switchAfterConsecutiveFailures: 3, chain: [], spec: null },
});

const open = (id: string, extra: Record<string, unknown> = {}): any => ({
  sessionId: id,
  tenantId: 'tenant-1',
  consultationId: 'consult-1',
  userId: 'doctor-1',
  resolvedSpec: resolvedSpec(),
  ...extra,
});

const summary = (id: string): any => ({
  session_id: id,
  tenant_id: 'tenant-1',
  consultation_id: 'consult-1',
  user_id: 'doctor-1',
  pipeline_id: 'agent-v1',
  closed_at: '2026-09-22T10:01:30',
  audio_seconds: 42.5,
  session_seconds: 90,
  engine: 'whisper_cpp',
  deployment: 'SELF_HOSTED',
});

describe('TASK-1100 — a capture-group member meters itself', () => {
  let httpService: any;
  let ledger: { recordUsage: ReturnType<typeof vi.fn> };
  let jobs: any;

  beforeEach(() => {
    httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
    ledger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o'], events: 1 }) };
    // Stateful stand-in for the job row: createForStreamSession persists the group, complete returns it
    // (the in-process map this used to rely on is gone — the row is the only carrier).
    const rows = new Map<string, { captureGroupId?: string | null; micId?: string | null }>();
    jobs = {
      createForStreamSession: vi.fn(async (input: any) => {
        rows.set(input.streamSessionId, { captureGroupId: input.captureGroupId ?? null, micId: input.micId ?? null });
        return { id: 'job-1' };
      }),
      completeStreamSessionJob: vi.fn(async (sid: string) => ({
        jobId: 'job-1', resolvedSpec: resolvedSpec(), servedBy: null, alreadyCompleted: false, ...(rows.get(sid) ?? {}),
      })),
    };
    httpService.post.mockImplementation((_url: string, body: any) => of({ status: 201, data: { session_id: body.session_id, status: 'active' } }));
  });

  const build = () =>
    new StreamingSessionService(httpService, { config: { STT_URL: 'http://stt:9000' } } as any, ledger as any, undefined, undefined, undefined, undefined, undefined, jobs);

  it('stamps captureGroupId on the usage row of a grouped session', async () => {
    const svc = build();
    await svc.createSession(open('sess-doc', { captureGroupId: GROUP, micId: 'usb-left' }));
    httpService.delete.mockReturnValue(of({ status: 200, data: summary('sess-doc') }));

    await svc.removeSession('sess-doc', false, 'tenant-1');

    const attrs = ledger.recordUsage.mock.calls[0][0].common.attributesJson;
    expect(attrs.captureGroupId).toBe(GROUP);
    expect(attrs).not.toHaveProperty('micId');
  });

  it('each member bills under its OWN session idempotency key', async () => {
    const svc = build();
    await svc.createSession(open('sess-doc', { captureGroupId: GROUP, micId: 'usb-left' }));
    await svc.createSession(open('sess-pat', { captureGroupId: GROUP, micId: 'usb-right' }));
    httpService.delete.mockReturnValueOnce(of({ status: 200, data: summary('sess-doc') })).mockReturnValueOnce(of({ status: 200, data: summary('sess-pat') }));

    await svc.removeSession('sess-doc', false, 'tenant-1');
    await svc.removeSession('sess-pat', false, 'tenant-1');

    const calls = ledger.recordUsage.mock.calls.map((c) => c[0].common);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c: any) => c.idempotencyKey)).size).toBe(2);
    expect(calls.map((c: any) => c.sessionId)).toEqual(['sess-doc', 'sess-pat']);
    expect(calls.every((c: any) => c.attributesJson.captureGroupId === GROUP)).toBe(true);
    // A member is one mic.
    expect(calls.every((c: any) => c.attributesJson.channelCount === 1)).toBe(true);
  });

  it('an ungrouped session writes a row with no captureGroupId key at all', async () => {
    const svc = build();
    await svc.createSession(open('sess-solo'));
    httpService.delete.mockReturnValue(of({ status: 200, data: summary('sess-solo') }));

    await svc.removeSession('sess-solo', false, 'tenant-1');

    expect(ledger.recordUsage.mock.calls[0][0].common.attributesJson).not.toHaveProperty('captureGroupId');
  });

  it('never sends the group to apps/stt', async () => {
    await build().createSession(open('sess-doc', { captureGroupId: GROUP, micId: 'usb-left' }));

    const sent = JSON.stringify(httpService.post.mock.calls[0][1]);
    expect(sent).not.toContain(GROUP);
    expect(sent).not.toContain('usb-left');
  });

  it('reads the group off the job row when this process did not open the session', async () => {
    jobs.completeStreamSessionJob.mockResolvedValue({
      jobId: 'job-1',
      resolvedSpec: resolvedSpec(),
      servedBy: null,
      alreadyCompleted: false,
      captureGroupId: GROUP,
    });
    httpService.delete.mockReturnValue(of({ status: 200, data: summary('sess-other-pod') }));

    await build().removeSession('sess-other-pod', false, 'tenant-1');

    expect(ledger.recordUsage.mock.calls[0][0].common.attributesJson.captureGroupId).toBe(GROUP);
  });
});
