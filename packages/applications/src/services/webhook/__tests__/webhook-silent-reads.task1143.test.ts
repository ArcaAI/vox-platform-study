/**
 * TASK-1143 S1 — the audited reads this ticket added are `ResourceViewed` sys-events on a
 * `Consultation`, so every recording opened or transcript line read would reach every subscribed
 * webhook. They must still write their audit row, and the matcher must fan out nothing for them.
 * Driven through the real `SysEventService` and `WebhookDeliveryProcessor`, with the queue round trip
 * replayed. The actions named here are the ones the services emit: their own tests pin that side.
 */
import { describe, expect, it, vi } from 'vitest';
import { JobQueue, ResourceStatusType, ResourceType } from '@arcaai/domains';
import { SysEventService } from '../../sysEvent/sysEvent.service';
import { WebhookDeliveryProcessor } from '../webhook-delivery.processor';

const TENANT = 'tenant-1';

type QueuedJob = { queueName: string; data: Record<string, unknown> };

function wire() {
  const cls = { get: vi.fn(), set: vi.fn(), getId: vi.fn(), run: vi.fn((cb: () => unknown) => cb()) };
  const queued: QueuedJob[] = [];
  const redis = { addJob: vi.fn(async (job: QueuedJob) => void queued.push(job)) };
  const sys = new SysEventService(redis as never, { addSubscription: vi.fn() } as never);
  const repo = { findAll: vi.fn().mockResolvedValue([{ id: 'wh-1', resourceStatus: ResourceStatusType.ENABLED }]) };
  const deliveryQueue = { add: vi.fn() };
  const matcher = new WebhookDeliveryProcessor(repo as never, cls as never, deliveryQueue as never);

  const read = async (data: Record<string, unknown>) => {
    await sys.handleResourceViewedEvent({
      id: 'evt-1',
      tenantId: TENANT,
      resourceType: ResourceType.Consultation,
      resourceId: 'c-1',
      forceAuditLog: true,
      createdBy: 'admin-1',
      data,
    } as never);
    for (const job of queued.filter((entry) => entry.queueName === JobQueue.SysEvent)) {
      await matcher.process({ data: JSON.parse(JSON.stringify(job.data)) } as never);
    }
  };
  return { read, queued, deliveryQueue };
}

describe('the session-detail and live reads are audit-only', () => {
  it.each(['consultation_session_detail_read', 'consultation_live_list_read', 'consultation_live_transcript_opened'])(
    '%s writes its audit row and reaches no webhook',
    async (action) => {
      const { read, queued, deliveryQueue } = wire();
      await read({ action, consultationId: 'c-1' });
      expect(queued.filter((job) => job.queueName === JobQueue.AuditLog)).toHaveLength(1);
      expect(deliveryQueue.add).not.toHaveBeenCalled();
    },
  );

  it('leaves the older history read as it is: it still reaches a subscribed webhook', async () => {
    const { read, queued, deliveryQueue } = wire();
    await read({ action: 'consultation_history_read', view: 'activity', consultationId: 'c-1' });
    expect(queued.filter((job) => job.queueName === JobQueue.AuditLog)).toHaveLength(1);
    expect(deliveryQueue.add).toHaveBeenCalledTimes(1);
  });
});
