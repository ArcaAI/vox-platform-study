import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ApproveResolveHoldRequest, CAPTURE_GROUP_MAX_MICROPHONES_CEILING, PLATFORM_ID_PATTERN, StopRecordingRequest } from '@arcaai/applications';

/** Body of `POST consultations/:id/start`. */
export class StartConsultationRequest {
  @ApiPropertyOptional({
    description:
      'The STT streaming session the audio arrives on (from `POST audio/transcription-jobs/stream/session`). A session that is no longer live is 409 `STT_SESSION_NOT_ACTIVE`.',
  })
  @IsOptional()
  @IsString()
  sessionId?: string;

  /**
   * TASK-1100 (AC-2) — start a CAPTURE GROUP: every member session of one group (one per
   * microphone), bound to this consultation together. Mutually exclusive with `sessionId` (400
   * `START_SESSION_TARGET_CONFLICT`). In order: an id that is not this consultation's or not the
   * caller's is 404 (never 403); one that is not live is 409 `STT_SESSION_NOT_ACTIVE`; ids that do
   * not share one `captureGroupId`, or repeat a `micId`, are 400 `CAPTURE_GROUP_INVALID`; more than
   * the tenant's `stt.captureGroup.maxMicrophones` is 400 `CAPTURE_GROUP_TOO_LARGE`. At most 4
   * (the protocol ceiling) by shape.
   */
  @ApiPropertyOptional({
    description:
      'The STT sessions of one capture group (one per microphone) to bind together. Mutually exclusive with sessionId (400 START_SESSION_TARGET_CONFLICT). ' +
      'Each must be live (409 STT_SESSION_NOT_ACTIVE) and belong to this consultation and caller (404 otherwise); all must share one captureGroupId with ' +
      'distinct micIds (400 CAPTURE_GROUP_INVALID), and number at most the tenant setting stt.captureGroup.maxMicrophones (400 CAPTURE_GROUP_TOO_LARGE).',
    type: [String],
    minItems: 1,
    maxItems: CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
    uniqueItems: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CAPTURE_GROUP_MAX_MICROPHONES_CEILING)
  // W3 review — distinct, bounded, and platform ids: a stream session id is `uuidv7()`
  // (`TranscriptionJobController.createStreamSession`), so anything else names no session.
  @ArrayUnique()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(64, { each: true })
  @Matches(PLATFORM_ID_PATTERN, { each: true, message: 'each sessionIds entry must be a 36-character hyphenated hex id' })
  sessionIds?: string[];

  /**
   * TASK-1105 (OD-5, AC-4) — take the exclusive capture over from a different live holder. Read
   * only while the tenant's `consultation.capture.exclusive` is on; any caller that may write the
   * consultation may take over, and the takeover is audited.
   */
  @ApiPropertyOptional({
    description:
      "Take the capture over from another live session (only meaningful while the tenant's exclusive capture setting " +
      '`consultation.capture.exclusive` is on). Without it, a start while another session holds the capture is 409 ' +
      '`CONSULTATION_CAPTURE_HELD`. The previous session is finalized (nothing is lost) and its socket closes 4409 `CAPTURE_TAKEN_OVER`. Audited.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  takeover?: boolean;
}

/**
 * Body of `POST consultations/:id/stop`. Extends the recording-stop body (`persistSnapshot`,
 * `acceptedProposals`) with `waitForFinal`.
 */
export class StopConsultationRequest extends StopRecordingRequest {
  @ApiPropertyOptional({
    description:
      'Hold the response (up to the tenant`s final-transcript timeout) until the final transcript is rebuilt. Default true. ' +
      'When the wait ends first, `finalTranscript.state` is `pending`: re-POST stop (an idempotent no-op on a STOPPED consultation) or wait for the `transcript_final` lifecycle event.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  waitForFinal?: boolean;
}

/** Body of `POST consultations/:id/approve`. */
export class ApproveConsultationRequest {
  @ApiPropertyOptional({
    description:
      'The clinician who approves. REQUIRED for a machine credential (API key / service account) — a machine is never the attesting clinician; ' +
      'a human may name another clinician only while holding SUPER_ADMIN or TENANT_ADMIN, and omits it to act as themselves.',
  })
  @IsOptional()
  @IsString()
  clinicianUserId?: string;

  @ApiPropertyOptional({ description: 'Approve despite an open safety flag on the note (recorded on the attestation).' })
  @IsOptional()
  @IsBoolean()
  overrideSafetyFlag?: boolean;

  @ApiPropertyOptional({
    description:
      'TASK-1050 — the client showed the outstanding guardrail warnings in its confirm step. Either way every open warning is acknowledged in the approve transaction (by the approver) and listed in `acknowledgedNotices`; warnings never block approve.',
  })
  @IsOptional()
  @IsBoolean()
  acknowledgeGuardrailNotices?: boolean;

  @ApiPropertyOptional({
    description:
      'TASK-1050 — resolve an INBOUND guardrail hold (`acknowledged` or `item_excluded`) and approve in the same transaction. An outbound hold must be resumed and the note regenerated first (409 `GUARDRAIL_HOLD`).',
    type: () => ApproveResolveHoldRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApproveResolveHoldRequest)
  resolveHold?: ApproveResolveHoldRequest;
}

/** Body of `POST consultations/:id/reopen`. */
export class ReopenConsultationRequest {
  @ApiPropertyOptional({
    description:
      'The clinician this reopen is attributed to, under the attribution rule of `close`. Optional for every caller: a service account ' +
      'that omits it reopens for the clinician the consultation names (a machine is never the clinician); a human or API key acts for themselves.',
  })
  @IsOptional()
  @IsString()
  clinicianUserId?: string;

  @ApiPropertyOptional({ description: 'Why the consultation is reopened (audited). At most 256 characters.', maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  reason?: string;
}
