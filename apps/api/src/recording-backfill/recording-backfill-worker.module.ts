import {
  BlobStorageModule,
  CommonServiceModule,
  ConfigModule,
  LoggingServiceModule,
  RecordingBackfillServiceModule,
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
 * The ROOT module of the one-off recording backfill (TASK-1152), booted by
 * `recording-backfill.main.ts` as an application CONTEXT: no HTTP server, no controllers, no guards.
 * The same database, storage and CLS wiring as `ModelPublisherWorkerModule`.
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
    RecordingBackfillServiceModule,
  ],
})
export class RecordingBackfillWorkerModule {}
