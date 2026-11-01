/**
 * TASK-1100 (OD-5, AC-14) — the capture-group membership rides the stream job row's `metaData`,
 * so a teardown on ANOTHER pod (empty in-process state) still stamps the usage row.
 */
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { StreamingSessionService } from '../../streaming/streamingSession.service';
import { TranscriptionJobService } from '../transcriptionJob.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GROUP = '0193a0b1-0000-7000-8000-00000000a0a0';

function makeJobService(store: { rows: any[] }): TranscriptionJobService {
  const jobRepository: any = {
    create: vi.fn(async (job: any) => {
      store.rows.push(job);
      return job;
    }),
    findAll: vi.fn(async () => store.rows.slice(0, 1)),
    update: vi.fn(),
  };
  const svc = new TranscriptionJobService(jobRepository, { emit: vi.fn() } as any, { get: vi.fn() } as any);
  (svc as any).broadcastSysEvent = vi.fn();
  return svc;
}

const summary = (id: string): any => ({
  session_id: id, tenant_id: 'tenant-1', consultation_id: 'c-1', user_id: 'doctor-1', pipeline_id: 'agent-v1',
  closed_at: '2026-09-22T10:01:30', audio_seconds: 42.5, session_seconds: 90, engine: 'whisper_cpp', deployment: 'SELF_HOSTED',
});

describe('TASK-1100 — capture-group fields persisted on the stream job row', () => {
  it('writes captureGroupId + micId into metaData and returns them at completion', async () => {
    const store = { rows: [] as any[] };
    const jobs = makeJobService(store);
    await jobs.createForStreamSession({ tenantId: 'tenant-1', streamSessionId: 'sess-1', captureGroupId: GROUP, micId: 'usb-left' });

    expect(store.rows[0].metaData).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left' });
    const done = await jobs.completeStreamSessionJob('sess-1', { engine: 'whisper_cpp' });
    expect(done).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left' });
  });

  it('an ungrouped row carries no capture keys', async () => {
    const store = { rows: [] as any[] };
    const jobs = makeJobService(store);
    await jobs.createForStreamSession({ tenantId: 'tenant-1', streamSessionId: 'sess-1' });

    const done = await jobs.completeStreamSessionJob('sess-1', { engine: 'whisper_cpp' });
    expect(done?.captureGroupId ?? null).toBeNull();
    expect(JSON.stringify(store.rows[0].metaData ?? {})).not.toContain('captureGroupId');
  });

  it('teardown on another pod (empty in-process state) still stamps captureGroupId', async () => {
    const store = { rows: [] as any[] };
    const jobs = makeJobService(store);
    // Pod A opens the session (writes the row); pod B tears it down with a fresh service instance.
    await jobs.createForStreamSession({ tenantId: 'tenant-1', streamSessionId: 'sess-x', captureGroupId: GROUP, micId: 'usb-left' });

    const httpService: any = { get: vi.fn(), post: vi.fn(), delete: vi.fn().mockReturnValue(of({ status: 200, data: summary('sess-x') })) };
    const ledger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o'], events: 1 }) };
    const podB = new StreamingSessionService(
      httpService, { config: { STT_URL: 'http://stt:9000' } } as any, ledger as any, undefined, undefined, undefined, undefined, undefined, jobs as any,
    );

    await podB.removeSession('sess-x', false, 'tenant-1');

    const attrs = ledger.recordUsage.mock.calls[0][0].common.attributesJson;
    expect(attrs.captureGroupId).toBe(GROUP);
    expect(attrs).not.toHaveProperty('micId');
  });
});
