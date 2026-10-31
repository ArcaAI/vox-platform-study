import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** A price-book ESTIMATE of what a run cost, in whole currency units (not micros). */
export class RunCostEstimateResponse {
  @ApiProperty({
    description: 'Estimated cost in currency units, from the COST-plane price book. An estimate, never an invoice line.',
    example: 0.0042,
  })
  amount: number;

  @ApiProperty({ description: 'ISO currency code of the price-book row that rated the run', example: 'USD' })
  currency: string;
}

/**
 * Server-measured metrics for ONE test run (TASK-1083).
 *
 * Every value is measured or looked up by the platform, never reported by the browser. A value the
 * platform could not measure is `null` — never `0` — so a console can leave it out instead of
 * claiming an instant, free run. Carries NOTHING but these seven keys: no prompt, output or id, so
 * it is safe to persist on a usage record and to relay on a stream.
 */
export class RunMetricsResponse {
  @ApiProperty({ type: Number, nullable: true, description: 'Wall-clock milliseconds the generation took, measured by the TEXT service.' })
  latencyMs: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Milliseconds to the first streamed token. Null for a blocking call or when unmeasured.',
  })
  ttftMs: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Prompt tokens the provider billed.' })
  inputTokens: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Completion tokens the provider billed.' })
  outputTokens: number | null;

  @ApiProperty({
    type: RunCostEstimateResponse,
    nullable: true,
    description: 'Price-book cost estimate. Null when the price book has no row for a unit the run consumed.',
  })
  costEstimate: RunCostEstimateResponse | null;

  @ApiProperty({ type: String, nullable: true, description: 'The provider that served the run, as TEXT reports it.' })
  provider: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The provider-native model id that served the run.' })
  model: string | null;

  // TASK-1114 OD-12 — the non-LLM facts a NER (token-classification) run reports. OPTIONAL and
  // absent for an LLM run; a NER run sets only the ones apps/nlp actually reported.

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Model inference milliseconds the NLP service measured (NER runs).' })
  inferenceMs?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'The compute device the model ran on: `cuda` | `mps` | `cpu` (NER runs).' })
  device?: string | null;

  @ApiPropertyOptional({ type: Number, description: 'Characters sent for classification, the unit NER is metered on (NER runs).' })
  charCount?: number;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'The model version the NLP service reported (NER runs).' })
  modelVersion?: string | null;
}
