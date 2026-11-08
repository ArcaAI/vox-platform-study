import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AI_CONNECTION_ACTIONS, type AiConnectionAction, type ConnectionGovernanceStateValue } from '../constants';

/**
 * TASK-1166 AC-E3 / AC-E5 — one entry of an endpoint's governance history.
 *
 * Tenant-visible: it names WHO acted by display name only. The platform admin's user id stays in the
 * row and the audit trail, not in a payload the tenant reads.
 */
export class AiProviderConnectionActionResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'The endpoint’s tenant.' }) tenantId!: string;
  @ApiProperty({ description: 'Soft reference: the endpoint may since have been deleted.' }) connectionId!: string;
  @ApiProperty() connectionSlug!: string;
  @ApiProperty() service!: string;
  @ApiProperty({ enum: AI_CONNECTION_ACTIONS }) action!: AiConnectionAction;
  @ApiProperty() reason!: string;
  @ApiProperty({ description: 'Display name of the platform admin who acted.' }) actorName!: string;
  @ApiProperty({ type: [String], description: 'Fields an EDIT changed; empty for the other actions.' }) changedFields!: string[];
  @ApiProperty({ description: 'ISO-8601.' }) createdAt!: string;
}

/**
 * TASK-1166 AC-E5 — the `governance` block on the tenant's `GET admin/providers/:service/:slug`.
 * `null` there when the platform never acted on the row.
 */
export class ConnectionGovernanceResponse {
  @ApiProperty({ enum: ['SUSPENDED', 'ACTIVE'] }) state!: ConnectionGovernanceStateValue;
  @ApiProperty({ enum: AI_CONNECTION_ACTIONS, description: 'The latest platform action.' }) action!: AiConnectionAction;
  @ApiProperty() reason!: string;
  @ApiProperty() actorName!: string;
  @ApiProperty({ description: 'ISO-8601 time of the latest platform action.' }) at!: string;
}

/** TASK-1166 AC-E1 — the answer to suspend / restore. */
export class AiProviderConnectionGovernanceResponse {
  @ApiProperty() service!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: ['SUSPENDED', 'ENABLED'], description: 'The endpoint’s status after the call.' }) status!: 'SUSPENDED' | 'ENABLED';
  @ApiProperty({ description: '`false` when the endpoint was already in that state: nothing was written, nobody was notified.' })
  changed!: boolean;
  @ApiPropertyOptional({
    type: AiProviderConnectionActionResponse,
    nullable: true,
    description: 'The action recorded, or the latest one on a no-op.',
  })
  action!: AiProviderConnectionActionResponse | null;
}
