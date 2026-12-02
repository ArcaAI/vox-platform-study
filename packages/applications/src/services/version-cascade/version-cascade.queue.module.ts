import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { JobQueue } from '@arcaai/domains';
import { IVersionCascadeQueue } from './IVersionCascadeQueue';
import { VersionCascadeQueue } from './version-cascade.processor';
import { queueRegistration } from '../baseServices/redis/connection/bullmq-prefix';

/**
 * TASK-1182 Phase C (P-21) — the ENQUEUE half only. The trigger sites (`AgentServiceModule`,
 * `PromptManagementServiceModule`) import this; the executor module imports THEM, so the worker
 * lives in `VersionCascadeServiceModule` and this module depends on nothing but the queue (no DI cycle).
 */
@Module({
  imports: [BullModule.registerQueue(queueRegistration(JobQueue.VersionCascade))],
  providers: [VersionCascadeQueue, { provide: IVersionCascadeQueue, useExisting: VersionCascadeQueue }],
  exports: [IVersionCascadeQueue],
})
export class VersionCascadeQueueModule {}
