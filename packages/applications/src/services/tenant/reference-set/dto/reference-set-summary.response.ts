import { ApiProperty } from '@nestjs/swagger';
import type { ReferenceSetKind, ReferenceSetKindOutcome, ReferenceSetSyncMode } from '../ITenantReferenceSetService';

/** TASK-1188 J4 — one cloned agent bound to a model the tenant may not use. */
export class ReferenceSetModelFlagResponse {
  @ApiProperty() agentSlug!: string;
  @ApiProperty() modelSlug!: string;
  @ApiProperty({ enum: ['primary', 'fallback'] }) binding!: 'primary' | 'fallback';
  @ApiProperty({ description: 'The gate reason, e.g. `NOT_PUBLISHED`.' }) reason!: string;
}

/** What one provisioning / re-sync run did, per kind (TASK-890 §3.4). */
export class ReferenceSetSummaryResponse {
  @ApiProperty({ description: 'The tenant the run acted on.' })
  tenantId!: string;

  @ApiProperty({ description: 'The mode the run used.', enum: ['missing-only', 'refresh-locked'] })
  mode!: ReferenceSetSyncMode;

  @ApiProperty({
    description: 'Per kind: rows added, rows left alone, rows whose copy failed.',
    type: 'object',
    additionalProperties: { type: 'object' },
  })
  kinds!: Record<ReferenceSetKind, ReferenceSetKindOutcome>;

  @ApiProperty({ description: 'One line per failure — a report a human can act on.', type: [String] })
  warnings!: string[];

  @ApiProperty({
    description:
      'TASK-1188 J4 — agents this run cloned that are bound (primary or fallback) to a model the tenant may not use, with the gate reason ' +
      '(`NOT_PUBLISHED`, `NOT_IN_PLAN`, …). They were cloned all the same; the tenant admins are notified.',
    type: [ReferenceSetModelFlagResponse],
  })
  modelFlags!: ReferenceSetModelFlagResponse[];
}
