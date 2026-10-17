import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsNumber, IsOptional, Max, Min } from 'class-validator';

/** Optional operator-measured decode throughput, replacing the L0 heuristic gain. */
export class NoteParallelSuggestionQuery {
  @ApiPropertyOptional({ description: 'Measured decode speed of ONE stream alone (tokens/s).', example: 55 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(100000)
  perStreamTokS?: number;

  @ApiPropertyOptional({ description: 'Measured aggregate decode speed with the slots busy (tokens/s).', example: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(100000)
  aggregateTokS?: number;
}

export class NoteParallelValuesResponse {
  @ApiProperty({ description: '`notePlan.parallel.enabled`.', example: false })
  enabled!: boolean;

  @ApiProperty({ description: '`notePlan.parallel.maxGroups`.', example: 3 })
  maxGroups!: number;

  @ApiProperty({ description: '`notePlan.parallel.maxConcurrentNotes` (0 = no limit).', example: 1 })
  maxConcurrentNotes!: number;
}

export class NoteParallelGainResponse {
  @ApiProperty({ description: 'Aggregate ÷ one-stream decode speed.', example: 1.8 })
  value!: number;

  @ApiProperty({ enum: ['measured', 'heuristic'], description: '`heuristic` = the L0 measurement on the dev GPU.' })
  source!: 'measured' | 'heuristic';
}

export class NoteParallelNodeResponse {
  @ApiProperty({ description: 'The LM Studio model key the node serves.', example: 'gemma-4-e2b-it-qat' })
  slug!: string;

  @ApiProperty({ type: Number, nullable: true, description: 'The GPU index the plan pins it to, when it pins one.' })
  gpu!: number | null;

  @ApiProperty({ description: 'Decode slots (`parallel`).', example: 8 })
  slots!: number;

  @ApiProperty({ description: 'Slots the live-documentation lane reserves.', example: 2 })
  liveLaneSlots!: number;

  @ApiProperty({ description: 'Slots left for note generation.', example: 6 })
  userLaneSlots!: number;

  @ApiProperty({ description: 'The KV pool (the served context window).', example: 65536 })
  kvPoolTokens!: number;

  @ApiProperty({ description: 'LM Studio shares one pool across every slot.', example: true })
  kvUnified!: boolean;

  @ApiProperty({ description: 'What the note lane may hold in flight.', example: 32768 })
  finalizeKvBudgetTokens!: number;

  @ApiProperty({ type: NoteParallelGainResponse })
  gain!: NoteParallelGainResponse;

  @ApiProperty({ example: true })
  enabled!: boolean;

  @ApiProperty({ example: 3 })
  maxGroups!: number;

  @ApiProperty({ example: 1 })
  maxConcurrentNotes!: number;

  @ApiProperty({ type: [String], description: 'The working, one step per line.' })
  arithmetic!: string[];
}

export class NoteParallelSuggestionResponse {
  @ApiProperty({ type: NoteParallelValuesResponse, description: 'The platform values in force now.' })
  current!: NoteParallelValuesResponse;

  @ApiProperty({
    type: NoteParallelValuesResponse,
    nullable: true,
    description: 'The most conservative node’s suggestion (the settings apply to every node); null when no LM Studio node is served.',
  })
  recommended!: NoteParallelValuesResponse | null;

  @ApiProperty({ type: [NoteParallelNodeResponse] })
  nodes!: NoteParallelNodeResponse[];
}
