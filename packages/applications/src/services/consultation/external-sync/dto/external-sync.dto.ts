import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/**
 * TASK-1103 (OD-5 a) — the EMR-sync status of ONE note version for ONE target system.
 *
 * Stored as a `Tag` row on the `ContextItemVersion` (the version row itself is immutable — the
 * `context_item_version_immutability_guard` trigger), so these DTOs are the whole contract.
 */
export const EXTERNAL_SYNC_STATUSES = ['COMMITTED', 'FAILED', 'ISOLATED'] as const;
export type ExternalSyncStatus = (typeof EXTERNAL_SYNC_STATUSES)[number];

/** A target system slug: lower-case, starts with a letter, 2..32 chars (`behive`, `epic-prod`). */
export const EXTERNAL_SYNC_TARGET_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
export const EXTERNAL_SYNC_EXTERNAL_REF_MAX = 128;

/** `PUT …/summary/:contextItemId/versions/:versionNumber/external-sync` body. */
export class SetExternalSyncRequest {
  @ApiProperty({ description: 'Target system slug (`^[a-z][a-z0-9-]{1,31}$`). One status is kept per (version, target).', example: 'behive' })
  @IsString()
  @Matches(EXTERNAL_SYNC_TARGET_PATTERN, { message: 'target must match ^[a-z][a-z0-9-]{1,31}$' })
  target: string;

  @ApiProperty({ enum: EXTERNAL_SYNC_STATUSES, example: 'COMMITTED' })
  @IsIn(EXTERNAL_SYNC_STATUSES as unknown as string[])
  status: ExternalSyncStatus;

  @ApiProperty({ description: 'When the target system accepted (or refused) the note, ISO 8601.', example: '2026-10-26T09:12:00Z' })
  @IsISO8601({ strict: true })
  syncedAt: string;

  @ApiPropertyOptional({
    description: `The target system's own id for the stored note (≤ ${EXTERNAL_SYNC_EXTERNAL_REF_MAX} chars). NOT PHI by contract: never put patient data here.`,
    example: 'CN-778812',
  })
  @IsOptional()
  @IsString()
  @MaxLength(EXTERNAL_SYNC_EXTERNAL_REF_MAX)
  externalRef?: string;
}

/** One target's status on a version (`ContextItemVersionResponse.externalSync[]`). */
export class ExternalSyncEntryResponse {
  @ApiProperty({ example: 'behive' })
  target: string;

  @ApiProperty({ enum: EXTERNAL_SYNC_STATUSES, example: 'COMMITTED' })
  status: ExternalSyncStatus;

  @ApiProperty({ example: '2026-10-26T09:12:00.000Z' })
  syncedAt: string;

  @ApiProperty({ nullable: true, type: String, example: 'CN-778812' })
  externalRef: string | null;
}

/** The PUT answer: the recorded status plus the version it is on. */
export class ExternalSyncResponse extends ExternalSyncEntryResponse {
  @ApiProperty({ example: 3 })
  versionNumber: number;
}

/**
 * `ConsultationResponse.noteSync` on list answers — the sync state of the consultation's CURRENT
 * note at its NEWEST version. `targets` is empty when that version was never synced (for example
 * after an edit made since the last sync).
 */
export class ConsultationNoteSyncResponse {
  @ApiProperty({ description: 'The note (summary context item).' })
  contextItemId: string;

  @ApiProperty({ description: 'Its newest version number.', example: 3 })
  versionNumber: number;

  @ApiProperty({ type: () => [ExternalSyncEntryResponse] })
  targets: ExternalSyncEntryResponse[];
}
