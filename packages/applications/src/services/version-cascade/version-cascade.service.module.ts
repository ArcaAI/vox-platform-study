import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AuthorizationModule } from '../../authorization/authorization.module';
import { CoreDatabaseModule, JobQueue } from '@arcaai/domains';
import { AgentServiceModule } from '../agent/agent.service.module';
import { NotificationServiceModule } from '../notification/notification.service.module';
import { TenantLockModule } from '../tenant-checkpoint/lock/tenant-lock.module';
import { WorkflowDefinitionServiceModule } from '../workflow-definition/workflow-definition.service.module';
import { VersionCascadeProcessor } from './version-cascade.processor';
import { VersionCascadeService } from './version-cascade.service';
import { VersionCascadeActorAuthorizer } from './version-cascade-actor.authorizer';
import { queueRegistration } from '../baseServices/redis/connection/bullmq-prefix';

/**
 * TASK-1182 Phase C — the version cascade WORKER: the executor and its BullMQ processor. Imported once
 * by the API host (processors run in the gateway process). The enqueue half is
 * `VersionCascadeQueueModule`.
 */
@Module({
  imports: [
    CoreDatabaseModule,
    // OD-12 — `PolicyEngine` for the actor re-resolution. Named for the same reason AgentServiceModule names it.
    AuthorizationModule,
    AgentServiceModule,
    WorkflowDefinitionServiceModule,
    // OD-11 — the held / failed notification.
    NotificationServiceModule,
    // Postpones a job while a restore holds the tenant's CONFIG_CONTENT lock.
    TenantLockModule,
    BullModule.registerQueue(queueRegistration(JobQueue.VersionCascade)),
  ],
  // OD-12 — `VersionCascadeActorAuthorizer` re-resolves the actor (PolicyEngine is @Global via AuthorizationModule).
  providers: [VersionCascadeService, VersionCascadeProcessor, VersionCascadeActorAuthorizer],
  exports: [VersionCascadeService],
})
export class VersionCascadeServiceModule {}
