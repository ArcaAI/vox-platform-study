import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { ACTIVITY_GUARDRAIL_FILTERS, ACTIVITY_KINDS, RUN_OUTCOMES, type ActivityGuardrailFilter, type RunOutcome } from '@arcaai/types';

const csv = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
    : value;
const int = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);
const bool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export const ACTIVITY_INCLUDES = ['versions'] as const;

/** `GET admin/consultations/:id/activity` and `GET consultations/:id/history`. */
export class ConsultationActivityQuery {
  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page (`nextCursor`).' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Comma-separated activity kinds; absent = all.', enum: ACTIVITY_KINDS, isArray: true })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @IsIn(ACTIVITY_KINDS, { each: true })
  kinds?: string[];

  @ApiPropertyOptional({ minimum: 1, description: 'Only this encounter.' })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(1)
  encounterSeq?: number;

  @ApiPropertyOptional({ description: 'Only items with more than one version.' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  edited?: boolean;

  @ApiPropertyOptional({ description: 'Only items an AI run produced (AI or transcription source).' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  aiRuns?: boolean;

  @ApiPropertyOptional({ enum: ['runs', 'none'], default: 'runs', description: '`runs` collapses consecutive transcript segments of one encounter.' })
  @IsOptional()
  @IsIn(['runs', 'none'])
  grouping?: 'runs' | 'none';

  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive lower bound on the segment sequence (expanding a segment run).' })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(0)
  segmentSeqFrom?: number;

  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive upper bound on the segment sequence.' })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(0)
  segmentSeqTo?: number;

  @ApiPropertyOptional({ description: "Comma-separated extras; `versions` adds each item's version list.", enum: ACTIVITY_INCLUDES, isArray: true })
  @IsOptional()
  @Transform(csv)
  @IsArray()
  @IsIn(ACTIVITY_INCLUDES, { each: true })
  include?: string[];
}

/**
 * TASK-1078 — `GET admin/consultations/:id/activity` only: the run and guardrail filters. The business
 * plane (`GET consultations/:id/history`) sees neither runs nor notices, so it does not filter by them.
 */
export class AdminConsultationActivityQuery extends ConsultationActivityQuery {
  @ApiPropertyOptional({ maxLength: 200, description: 'TASK-1078 — only items an AI run of this agent (slug) produced.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  agent?: string;

  @ApiPropertyOptional({ maxLength: 200, description: 'TASK-1078 — only items an AI run of this workflow node produced.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  node?: string;

  @ApiPropertyOptional({
    enum: RUN_OUTCOMES,
    description:
      'TASK-1078 — only items an AI run with this outcome produced (OK = succeeded, DEGRADED = degraded, ERROR / TIMEOUT = failed, SKIPPED = skipped).',
  })
  @IsOptional()
  @IsIn(RUN_OUTCOMES)
  outcome?: RunOutcome;

  @ApiPropertyOptional({ maxLength: 100, description: 'TASK-1078 — only items an AI run with this stop reason produced (e.g. `stop`, `length`).' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  stopReason?: string;

  @ApiPropertyOptional({
    enum: ACTIVITY_GUARDRAIL_FILTERS,
    description:
      'TASK-1078 — `warned` / `blocked` (blocked or withheld) by the item`s guardrail marker; `open` = an OPEN guardrail notice marks the item.',
  })
  @IsOptional()
  @IsIn(ACTIVITY_GUARDRAIL_FILTERS)
  guardrail?: ActivityGuardrailFilter;
}

/** `GET …/items/:itemId/versions/:n/diff?against=m`. */
export class ItemVersionDiffQuery {
  @ApiProperty({ minimum: 1, description: 'The version to diff against (the `from` side).' })
  @Transform(int)
  @IsInt()
  @Min(1)
  against!: number;
}

/** `GET …/items/:itemId/runs?version=n`. */
export class ItemRunsQuery {
  @ApiPropertyOptional({ minimum: 1, description: 'Item version; absent = the current one.' })
  @IsOptional()
  @Transform(int)
  @IsInt()
  @Min(1)
  version?: number;
}
