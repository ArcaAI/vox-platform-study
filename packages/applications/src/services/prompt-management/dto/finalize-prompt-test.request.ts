import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import { InlinePromptTestOverride } from './inline-prompt-test.dto';

/**
 * Request body for `POST /admin/prompt-templates/:id/test/finalize`.
 *
 * BUG-018 — closes the two-call test run: the gateway fetches the FINISHED
 * generation from TEXT server-side (`GET /api/v1/tasks/<taskId>`), scores it, and
 * persists `lastTestScore/lastTestOutput/lastTestAt` under optimistic
 * concurrency.
 *
 * The generated text is DELIBERATELY not accepted from the client — the browser
 * saw the same tokens over SSE, but taking them from the request body would let
 * any caller forge `lastTestOutput` on the row.
 */
export class FinalizePromptTestRequest {
  @ApiProperty({ description: 'TEXT generation task id returned by the `:id/test` ack', example: '0f1c…' })
  @IsString()
  taskId: string;

  @ApiPropertyOptional({
    description: 'Row version for optimistic concurrency control. Echoed from `If-Match: "<version>"` (header wins when both are present).',
    example: 7,
  })
  @IsOptional()
  @IsInt()
  expectedVersion?: number;

  /**
   * Echo of the `versionNumber` the run was STARTED with. Scoring reads the
   * tested content/variables, so a run against a pinned `PromptVersion` must be
   * scored against that same snapshot — without this the split would silently
   * score a pinned run against the mutable draft.
   */
  @ApiPropertyOptional({
    description:
      'The `versionNumber` the matching `:id/test` call was started with, when it pinned a `PromptVersion`. ' +
      'Omit for a draft run. Scoring uses this snapshot, so it must match the submitted run.',
    example: 3,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  versionNumber?: number;

  /**
   * TASK-1085 — echo of the `inline` edit the matching `:id/test` call ran. Scoring reads the tested
   * content/declarations, so an inline run is scored against the edit; and because the edit is not
   * saved, an inline finalize does NOT stamp `lastTest*` onto the row — it records the run only.
   */
  @ApiPropertyOptional({
    type: InlinePromptTestOverride,
    description:
      'The `inline` edit the matching `:id/test` call was started with. Scores against it, records the run as an inline ' +
      'test, and leaves the saved row untouched (no `lastTest*` stamp, no version bump). Mutually exclusive with `versionNumber`.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => InlinePromptTestOverride)
  inline?: InlinePromptTestOverride;
}
