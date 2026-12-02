import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** TASK-1188 C-4 — one cap, with this month's platform-funded spend against it. */
export class ProviderSpendCapResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'The capped tenant.' }) tenantId!: string;
  @ApiProperty({ example: 'llm' }) service!: string;
  @ApiProperty({ example: 'azure' }) provider!: string;
  @ApiPropertyOptional({ description: 'The capped SYSTEM connection; null = every platform connection of the provider.', nullable: true })
  connectionId!: string | null;
  @ApiProperty({ description: 'Monthly cap, integer micros (SELL side).' }) monthlyCapMicros!: number;
  @ApiProperty({ type: [Number], example: [80, 100] }) notifyAtPct!: number[];
  @ApiProperty({ enum: ['ENABLED', 'DISABLED', 'DELETED'] }) resourceStatus!: string;
  @ApiProperty({ description: 'The month the spend figures cover, `YYYY-MM` (UTC).', example: '2026-11' }) period!: string;
  @ApiPropertyOptional({
    description: 'Month-to-date platform-funded spend against this cap, integer micros; null while the cap is disabled.',
    nullable: true,
  })
  spentMicros!: number | null;
  @ApiPropertyOptional({ description: 'Whole percent of the cap spent (may exceed 100); null while disabled.', nullable: true })
  spentPct!: number | null;
  @ApiProperty({ description: 'True while the cap is reached: platform-funded candidates on it are refused (`SPEND_CAP_REACHED`).' })
  reached!: boolean;
  @ApiPropertyOptional({ nullable: true, description: 'Highest threshold already notified in `lastNotifiedPeriod`.' })
  lastNotifiedPct!: number | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-11' }) lastNotifiedPeriod!: string | null;
  @ApiProperty({ description: 'Optimistic-concurrency version (also the ETag).' }) version!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}
