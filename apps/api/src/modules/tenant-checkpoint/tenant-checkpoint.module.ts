import { Module } from '@nestjs/common';
import { TenantCheckpointServiceModule } from '@arcaai/applications';
import { TenantCheckpointPlatformController } from './tenant-checkpoint-platform.controller';
import { TenantCheckpointController } from './tenant-checkpoint.controller';

@Module({
  imports: [TenantCheckpointServiceModule],
  controllers: [TenantCheckpointPlatformController, TenantCheckpointController],
})
export class TenantCheckpointModule {}
