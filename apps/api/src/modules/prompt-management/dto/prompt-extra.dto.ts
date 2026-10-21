import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PromptTemplateResponse, PromptTemplateWhereUsedResponse } from '@arcaai/applications';

export class PaginatedPromptTemplateResponse {
  @ApiProperty({ description: 'Prompt templates', type: [PromptTemplateResponse] })
  data!: PromptTemplateResponse[];

  @ApiProperty({ description: 'Total count of matching templates' })
  count!: number;

  @ApiProperty({ description: 'Page size limit' })
  limit!: number;

  @ApiProperty({ description: 'Current page number' })
  page!: number;
}

/** Run statistics (`totalUsages`, `lastUsedAt`) plus, since TASK-1081, the where-used lookup. */
export class PromptUsageStatsResponse extends PromptTemplateWhereUsedResponse {
  @ApiProperty({ description: 'Total number of usages' })
  totalUsages!: number;

  @ApiPropertyOptional({ description: 'Last used timestamp', nullable: true })
  lastUsedAt!: string | null;
}
