import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

/** TASK-1131 AC-11 — the shortest reason an override accepts, counted after trimming. */
export const SCREENING_OVERRIDE_REASON_MIN_LENGTH = 20;

/**
 * TASK-1131 AC-11 (OD-2) — approve a template the medical-scope check refused. SUPER_ADMIN only, for
 * every tenant. `password` is the same step-up re-authentication the setting reveal route takes:
 * verified against the stored hash, never logged, never persisted.
 */
export class ApprovePromptTemplateOverrideRequest {
  @ApiProperty({
    description: 'Why the refused text is approved anyway. Recorded in the audit log and shown on the template.',
    minLength: SCREENING_OVERRIDE_REASON_MIN_LENGTH,
    maxLength: 500,
  })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(SCREENING_OVERRIDE_REASON_MIN_LENGTH)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({
    description:
      "The caller's current account password (step-up re-authentication). Verified server-side against the stored hash; never logged, never persisted.",
    example: 'my-current-password',
  })
  @IsString()
  @IsNotEmpty()
  password!: string;
}

/**
 * body for `POST admin/prompt-templates/:id/approve`
 * (SUPER_ADMIN only). Approval flips the template to `status = APPROVED` (the
 * gate `prompt-resolution` requires for clinical flows), pins a `PromptVersion`
 * snapshot, and emits the audit sys-event. `expectedVersion` is the OCC token
 * (folded from the `If-Match` header by the `@RequiresIfMatch()` route; body
 * fallback for service-to-service callers).
 */
export class ApprovePromptTemplateRequest {
  @ApiPropertyOptional({ description: 'Free-text approval reason, recorded on the pinned PromptVersion + audit event.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({ description: 'Current row version (from the prior GET). Approve fails 412 if it drifted.', example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @ApiPropertyOptional({
    description:
      'Audited override of a medical-scope refusal. SUPER_ADMIN only. The screen still runs: this lifts `PROMPT_SCREENING_UNSAFE` from `medical_scope` and nothing else, and is ignored when the screen passes.',
    type: ApprovePromptTemplateOverrideRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovePromptTemplateOverrideRequest)
  override?: ApprovePromptTemplateOverrideRequest;
}
