import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

export class StartBulkRunRequest {
  @ApiProperty({ description: 'Capture media bytes (audio, documents) as well as database rows. This takes more time and storage.', example: true })
  @IsBoolean()
  includesMedia!: boolean;
}

export class BulkRunStartedResponse {
  @ApiProperty({ description: 'Id of the run' })
  bulkRunId!: string;

  @ApiProperty({ description: 'Tenants queued for a checkpoint' })
  queued!: number;

  @ApiProperty({ description: 'Tenants skipped because an export or restore was already running' })
  skipped!: number;

  @ApiProperty({ description: 'Tenants that could not join the run' })
  failed!: number;
}

export class BulkRunItemResponse {
  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ nullable: true, type: String })
  tenantName!: string | null;

  @ApiProperty()
  checkpointId!: string;

  @ApiProperty({ description: 'Checkpoint status' })
  status!: string;

  @ApiProperty({ nullable: true, type: String })
  failureReason!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Archive size in bytes, as a string' })
  sizeBytes!: string | null;
}

export class BulkRunResponse {
  @ApiProperty()
  bulkRunId!: string;

  @ApiProperty({ enum: ['RUNNING', 'COMPLETED', 'COMPLETED_WITH_FAILURES'] })
  status!: string;

  @ApiProperty({ description: 'MANUAL for a run an admin started, SCHEDULED for the schedule' })
  kind!: string;

  @ApiProperty()
  includesMedia!: boolean;

  @ApiProperty()
  startedAt!: Date;

  @ApiProperty({ type: [BulkRunItemResponse] })
  items!: BulkRunItemResponse[];
}

export class RecoverableArchiveResponse {
  @ApiProperty({ description: 'Key of the archive in the checkpoint bucket' })
  objectKey!: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  checkpointId!: string;

  @ApiProperty({ description: 'False when the object has no readable header' })
  readable!: boolean;

  @ApiPropertyOptional({ description: 'From the unverified header' })
  tenantKey?: string;

  @ApiPropertyOptional({ description: 'From the unverified header' })
  createdAt?: string;

  @ApiPropertyOptional({ description: 'From the unverified header' })
  includesMedia?: boolean;

  @ApiProperty({ description: 'False when the tenant must be recovered before a restore' })
  tenantExists!: boolean;

  @ApiProperty({ nullable: true, type: String, description: 'Checkpoint status once adopted or uploaded; null while no record holds the archive' })
  checkpointStatus!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Why verification refused the archive' })
  failureReason!: string | null;
}

export class AdoptArchiveRequest {
  @ApiProperty({ description: 'Key of the archive in the checkpoint bucket', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  objectKey!: string;
}

export class InitRecoveryUploadRequest {
  @ApiProperty({ description: 'The tenant the archive belongs to. It need not exist yet; verification refuses a mismatch.' })
  @IsUUID()
  tenantId!: string;

  @ApiProperty({ description: 'Name of the .hcp file being uploaded', maxLength: 255 })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename!: string;

  @ApiProperty({ description: 'Size of the file in bytes', minimum: 1 })
  @IsInt()
  @Min(1)
  sizeBytes!: number;
}

export class RecoverTenantRequest {
  // Optional at the DTO layer ON PURPOSE: the service maps a missing confirmation to 428.
  @ApiPropertyOptional({ description: "Caller's CURRENT password (step-up re-authentication; never logged)" })
  @IsOptional()
  @IsString()
  password?: string;

  @ApiPropertyOptional({ description: "The tenant's key, typed to confirm" })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  confirmationName?: string;
}

export class RecoveredTenantResponse {
  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  tenantKey!: string;

  @ApiProperty()
  tenantName!: string;

  @ApiProperty({ description: 'The checkpoint to restore next' })
  checkpointId!: string;

  @ApiProperty({ description: 'What no restore brings back', type: [String] })
  notRestored!: string[];
}
