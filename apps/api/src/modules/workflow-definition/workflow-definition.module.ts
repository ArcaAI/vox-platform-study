import { Module } from '@nestjs/common';
import {
  AsrLanguageCapabilityServiceModule,
  VersionCascadeServiceModule,
  WorkflowDefinitionServiceModule,
  WorkflowExposureServiceModule,
} from '@arcaai/applications';
import { WorkflowDefinitionController } from './workflow-definition.controller';

@Module({
  // TASK-864: `WorkflowExposureServiceModule` supplies `IWorkflowExposureService` for the
  // inbound webhook secret rotation route.
  // TASK-1004 — `AsrLanguageCapabilityService` for the advisory language warnings on publish.
  // TASK-1182 Phase C — the version cascade WORKER (executor + BullMQ processor) is hosted here, once:
  // it moves workflow and agent versions on prompt approval and agent activation.
  imports: [WorkflowDefinitionServiceModule, WorkflowExposureServiceModule, AsrLanguageCapabilityServiceModule, VersionCascadeServiceModule],
  controllers: [WorkflowDefinitionController],
})
export class WorkflowDefinitionModule {}
