/**
 * TASK-1105 review #5 (owner PB-2: capture events never reach webhooks) — the takeover audit is a
 * `Consultation` `ResourceUpdated` sys-event (`data.action = 'captureTakeover'`). It must still
 * write its audit row, but the webhook matcher (stage 1) must fan out NO delivery for it, while an
 * ordinary Consultation sys-event still fans out. Driven end to end through the real publisher,
 * `SysEventService` and `WebhookDeliveryProcessor`, with the queue round trip replayed.
 */
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JobQueue, ResourceStatusType, SysEventType } from '@arcaai/domains';
import { ConsultationLifecycleEventPublisher } from '../../consultation/lifecycle/lifecycle-event.publisher';
import { SysEventService } from '../../sysEvent/sysEvent.service';
import { WebhookDeliveryProcessor } from '../webhook-delivery.processor';

const TENANT = 'tenant-1';
const subject = { id: 'c-1', tenantId: TENANT, status: 'RECORDING', processing: 'IDLE', currentEncounterSeq: 1, version: 2 };

type QueuedJob = { queueName: string; jobType: string; data: { id?: string; data?: unknown; resourceId?: string } & Record<string, unknown> };

function wire() {
  const emitter = new EventEmitter2();
  const cls = {
    get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'doctor-1' } : undefined)),
    set: vi.fn(),
    getId: vi.fn(),
    run: vi.fn((cb: () => unknown) => cb()),
  };
  const queued: QueuedJob[] = [];
  const redis = { addJob: vi.fn(async (job: QueuedJob) => void queued.push(job)) };
  const sys = new SysEventService(redis as never, { addSubscription: vi.fn() } as never);
  emitter.on(SysEventType.ResourceUpdated, (e) => sys.handleResourceUpdatedEvent(e));
  const publisher = new ConsultationLifecycleEventPublisher(emitter, cls as never);
  const repo = { findAll: vi.fn().mockResolvedValue([{ id: 'wh-1', resourceStatus: ResourceStatusType.ENABLED }]) };
  const deliveryQueue = { add: vi.fn() };
  const matcher = new WebhookDeliveryProcessor(repo as never, cls as never, deliveryQueue as never);
  /** Replay each SysEvent job through the matcher as the queue would deliver it (JSON round trip). */
  const drainSysEvents = async () => {
    for (const job of queued.filter((entry) => entry.queueName === JobQueue.SysEvent)) {
      await matcher.process({ data: JSON.parse(JSON.stringify(job.data)) } as never);
    }
  };
  return { publisher, queued, drainSysEvents, deliveryQueue, repo };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('the capture takeover audit never reaches a webhook (PB-2)', () => {
  it('writes its audit row, but the matcher fans out no delivery (and never queries subscriptions)', async () => {
    const { publisher, queued, drainSysEvents, deliveryQueue, repo } = wire();

    publisher.auditCaptureTakeover(subject, { sessionIds: ['s-b'], replacedSessionIds: ['s-a'] });
    await flush();

    const audits = queued.filter((job) => job.queueName === JobQueue.AuditLog);
    expect(audits).toHaveLength(1);
    expect(audits[0].data).toMatchObject({ resourceId: 'c-1', data: expect.objectContaining({ action: 'captureTakeover' }) });

    await drainSysEvents();
    expect(deliveryQueue.add).not.toHaveBeenCalled();
    expect(repo.findAll).not.toHaveBeenCalled();
  });

  it('an ordinary Consultation lifecycle sys-event still fans out', async () => {
    const { publisher, drainSysEvents, deliveryQueue } = wire();

    await publisher.publish(subject, 'started');
    await flush();
    await drainSysEvents();

    expect(deliveryQueue.add).toHaveBeenCalledTimes(1);
  });
});
