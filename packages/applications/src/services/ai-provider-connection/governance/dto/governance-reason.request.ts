import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { GOVERNANCE_REASON_MAX_LENGTH, GOVERNANCE_REASON_MIN_LENGTH } from '../constants';

/**
 * TASK-1166 AC-E1 — body of `POST admin/providers/:service/:slug/suspend` and `…/restore`.
 *
 * The 10–500 character rule is enforced by the SERVICE, not here, so a missing, blank, short or long
 * reason gets the one coded answer (400 `GOVERNANCE_REASON_REQUIRED`) rather than the validation
 * pipe's generic message. `@MaxLength` only bounds what the pipe accepts at all.
 */
export class GovernanceReasonRequest {
  @ApiPropertyOptional({
    description:
      `Why the platform is acting on this tenant endpoint (${GOVERNANCE_REASON_MIN_LENGTH} to ${GOVERNANCE_REASON_MAX_LENGTH} ` +
      'characters, required). Shown to the tenant’s admins and kept in the audit trail.',
    minLength: GOVERNANCE_REASON_MIN_LENGTH,
    maxLength: GOVERNANCE_REASON_MAX_LENGTH,
    example: 'Endpoint is sending prompts to an unapproved region; suspended pending review.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
