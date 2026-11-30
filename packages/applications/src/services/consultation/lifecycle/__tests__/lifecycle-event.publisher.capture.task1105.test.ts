/**
 * TASK-1105 L1 (T8) — the publisher and the capture-ownership frames:
 *   - `captureHeld` rides on a frame only when the caller decided one (exclusive on); absent, the
 *     frame is the pre-TASK-1105 frame (AC-9);
 *   - `capture_taken_over` / `capture_released` are sequenced, buffered and published on the SSE
 *     channel like every frame, but emit NO lifecycle sys-event (PB-2: never to webhooks);
 *   - a takeover is audited by one `captureTakeover` sys-event, ids only (OD-5).
 */
import { SysEventType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLifecycleEventPublisher } from '../lifecycle-event.publisher';

const subject = {
  id: 'c-1',
  tenantId: 'tenant-1',
  status: 'RECORDING',
  processing: 'IDLE',
  currentEncounterSeq: 1,
  version: 3,
};

const eventEmitter = { emit: vi.fn() };
const clsService = { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'doctor-1' } : undefined)) };
const cache = { incr: vi.fn(), eval: vi.fn() };

function make() {
  return new ConsultationLifecycleEventPublisher(eventEmitter as never, clsService as never, cache as never, undefined);
}

const sysEvents = () => eventEmitter.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceUpdated).map(([, payload]) => payload);
// TASK-1184 W5b — a publish runs one script per slot; the per-consultation frames are the calls whose
// first key is the consultation buffer (the tenant half follows on its own keys).
const pushedFrames = () =>
  cache.eval.mock.calls
    .filter((call) => String(call[2]).startsWith('consultation:lifecycle:'))
    .map((call) => JSON.parse(call.find((arg) => typeof arg === 'string' && arg.startsWith('{')) as string));

beforeEach(() => {
  vi.clearAllMocks();
  cache.incr.mockResolvedValue(7);
  cache.eval.mockResolvedValue(1);
});

describe('captureHeld on the frame', () => {
  it('absent unless given (the frame is byte-identical to before)', async () => {
    const event = await make().publish(subject, 'started');
    expect(event).not.toHaveProperty('captureHeld');
    expect(Object.keys(event)).toEqual(['type', 'consultationId', 'status', 'processing', 'encounterSeq', 'version', 'at', 'seq']);
  });

  it('carried, in place after encounterSeq, when given', async () => {
    const event = await make().publish(subject, 'stopped', { captureHeld: false });
    expect(event.captureHeld).toBe(false);
    expect(Object.keys(event)).toEqual(['type', 'consultationId', 'status', 'processing', 'encounterSeq', 'captureHeld', 'version', 'at', 'seq']);
    expect(pushedFrames()[0]).toMatchObject({ type: 'stopped', captureHeld: false });
  });
});

describe('capture-ownership frames', () => {
  it.each(['capture_taken_over', 'capture_released'] as const)('%s is sequenced and pushed, but emits no lifecycle sys-event', async (type) => {
    const event = await make().publish(subject, type, { captureHeld: type === 'capture_taken_over' });

    expect(event.seq).toBe(7);
    expect(pushedFrames()).toEqual([expect.objectContaining({ type, seq: 7 })]);
    expect(sysEvents()).toEqual([]);
  });

  it('a capture frame announced by another service (seq 0) is sequenced, also without a sys-event', async () => {
    await make().onLifecycleChanged({
      consultationId: 'c-1',
      tenantId: 'tenant-1',
      timestamp: '2026-11-01T10:00:00.000Z',
      event: { type: 'capture_released', consultationId: 'c-1', status: 'RECORDING', processing: 'IDLE', version: 3, at: 'x', seq: 0 } as never,
    });
    expect(pushedFrames()).toEqual([expect.objectContaining({ type: 'capture_released', seq: 7 })]);
    expect(sysEvents()).toEqual([]);
  });

  it('an ordinary frame still emits its lifecycle sys-event', async () => {
    await make().publish(subject, 'started');
    expect(sysEvents()).toEqual([expect.objectContaining({ data: expect.objectContaining({ action: 'lifecycle', event: 'started' }) })]);
  });
});

describe('auditCaptureTakeover (OD-5)', () => {
  it('one Consultation sys-event, action captureTakeover, ids only, actor from the request', () => {
    make().auditCaptureTakeover(subject, { sessionIds: ['s-b'], replacedSessionIds: ['s-a'] });

    expect(sysEvents()).toEqual([
      expect.objectContaining({
        resourceId: 'c-1',
        resourceType: 'Consultation',
        responsibleEntityId: 'doctor-1',
        data: { action: 'captureTakeover', status: 'RECORDING', encounterSeq: 1, sessionIds: ['s-b'], replacedSessionIds: ['s-a'] },
      }),
    ]);
  });

  it('never throws', () => {
    eventEmitter.emit.mockImplementationOnce(() => {
      throw new Error('bus down');
    });
    expect(() => make().auditCaptureTakeover(subject, { sessionIds: ['s-b'], replacedSessionIds: ['s-a'] })).not.toThrow();
  });
});
