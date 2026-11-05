import {
  BlobStorageModule,
  CommonServiceModule,
  ConfigModule,
  LoggingServiceModule,
  RecordingOrphanCleanupServiceModule,
  SysEventServiceModule,
} from '@arcaai/applications';
import { CoreDatabaseModule } from '@arcaai/domains';
import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ClsModule } from 'nestjs-cls';
import { TenantContextProviderModule } from '../database/tenant-context.provider';
import { VaultPrismaFactoryModule } from '../vault-prisma.module';

/**
 * The ROOT module of the one-off recording cleanup (TASK-1153), booted by `recording-cleanup.main.ts`
 * as an application CONTEXT: no HTTP server, no controllers, no guards. Wired as the backfill is.
 */
@Module({
  imports: [
    LoggingServiceModule,
    ConfigModule.forRoot(),
    ClsModule.forRoot({ global: true }),
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    VaultPrismaFactoryModule,
    BlobStorageModule.forRoot(),
    TenantContextProviderModule,
    CoreDatabaseModule,
    CommonServiceModule,
    SysEventServiceModule,
    RecordingOrphanCleanupServiceModule,
  ],
})
export class RecordingCleanupWorkerModule {}
