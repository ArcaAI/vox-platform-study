import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CONSULTATION_PROCESSING,
  CONSULTATION_STATUSES,
  type ActivityEntry,
  type ActivityRunRecord,
  type Aggregates,
  type ConsultationActivityPage,
  type ConsultationProcessing,
  type ConsultationStatus,
  type EncounterBlock,
  type EncounterRecap,
  type ItemVersionDetail,
  type ItemVersionSummary,
  type RunSummary,
  RUN_OUTCOMES,
  type ActivityItemGuardrailNotice,
  type RunOutcome,
} from '@arcaai/types';

export class EncounterGapResponse {
  @ApiProperty() fromAt!: string;
  @ApiProperty() toAt!: string;
  @ApiProperty() durationMs!: number;
}

export class EncounterBlockResponse implements EncounterBlock {
  @ApiProperty() seq!: number;
  @ApiProperty() visitType!: string;
  @ApiProperty({ type: String, nullable: true }) externalRef!: string | null;
  @ApiProperty() startedAt!: string;
  @ApiProperty({ type: String, nullable: true }) endedAt!: string | null;
  @ApiProperty({ type: Number, nullable: true }) recordingStartMs!: number | null;
  @ApiProperty({ type: Number, nullable: true }) recordingEndMs!: number | null;
  @ApiPropertyOptional({ type: EncounterGapResponse, description: "Idle time between this encounter's end and the next one's start." })
  gapAfter?: EncounterGapResponse;
}

export class RunSummaryResponse implements RunSummary {
  @ApiProperty() runId!: string;
  @ApiProperty() workflowSlug!: string;
  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }] }) workflowVersion!: number | string;
  @ApiProperty() agentSlug!: string;
  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }] }) agentVersion!: number | string;
  @ApiProperty() model!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() durationMs!: number;
  @ApiProperty() tokensIn!: number;
  @ApiProperty() tokensOut!: number;
  @ApiProperty() contextUsed!: number;
  @ApiProperty() contextWindow!: number;
  @ApiProperty({ type: Number, nullable: true }) costMicros!: number | null;
  @ApiProperty({ type: String, nullable: true }) costBasis!: string | null;
  @ApiProperty({ type: String, nullable: true }) stopReason!: string | null;
  @ApiProperty() startedAt!: string;
  @ApiPropertyOptional({ description: 'TASK-1078 — the workflow node that ran.' }) nodeId?: string;
  @ApiPropertyOptional({ description: 'TASK-1078 — the node`s display label, when known.' }) nodeLabel?: string;
  @ApiPropertyOptional({
    enum: RUN_OUTCOMES,
    description: 'TASK-1078 — OK = succeeded, DEGRADED = degraded, ERROR / TIMEOUT = failed, SKIPPED = skipped.',
  })
  outcome?: RunOutcome;
  @ApiPropertyOptional({ description: 'TASK-1078 — the recorded run status (`OK` | `ERROR` | `DEGRADED` | `TIMEOUT` | `SKIPPED`).' }) status?: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'TASK-1078 — when the run ended.' }) endedAt?: string | null;
}

/** TASK-1078 — a guardrail notice marking a feed item (`items[].guardrailNotices`), with its acknowledgement. */
export class ActivityItemGuardrailNoticeResponse implements ActivityItemGuardrailNotice {
  @ApiProperty() noticeId!: string;
  @ApiProperty({ description: 'e.g. `guardrail.warned`, `guardrail.blocked`.' }) type!: string;
  @ApiProperty({ enum: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] }) status!: string;
  @ApiProperty() requiresAcknowledgement!: boolean;
  @ApiProperty({ type: String, nullable: true }) acknowledgedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) acknowledgedBy!: string | null;
  @ApiProperty({ type: String, nullable: true, description: '`item_excluded` | `item_edited` | `acknowledged`.' }) resolution!: string | null;
  @ApiProperty({ type: String, nullable: true }) resolvedAt!: string | null;
}

export class ActivityRunRecordResponse extends RunSummaryResponse implements ActivityRunRecord {
  @ApiProperty() id!: string;
  @ApiProperty({ required: true, description: 'The workflow node that ran (empty when unrecorded).' }) override nodeId!: string;
  @ApiProperty() activityKind!: string;
  @ApiProperty({ type: Number, nullable: true }) outputCap!: number | null;
  @ApiProperty({ type: String, nullable: true }) deployment!: string | null;
  @ApiProperty({ required: true, type: String, nullable: false, description: 'When the run ended (its start when unrecorded).' })
  override endedAt!: string;
  @ApiProperty() versionNumber!: number;
}

/** TASK-1050 §9.6 — the consultation's guardrail counts (no content). */
export class ActivityGuardrailAggregatesResponse {
  @ApiProperty({ description: 'Guardrail evaluations recorded for the consultation (one per request × direction).' }) evaluations!: number;
  @ApiProperty({ description: 'Evaluations decided warn.' }) warn!: number;
  @ApiProperty({ description: 'Evaluations decided block.' }) block!: number;
  @ApiProperty({ description: 'Evaluations where a check could not run and degraded (unverified).' }) unverified!: number;
  @ApiProperty({ description: 'Guardrail notices not yet acknowledged or resolved.' }) openNotices!: number;
}

export class ActivityAggregatesResponse implements Aggregates {
  @ApiProperty() aiRunCount!: number;
  @ApiProperty() tokensIn!: number;
  @ApiProperty() tokensOut!: number;
  @ApiProperty() costMicros!: number;
  @ApiProperty({ type: [String] }) costBasis!: string[];
  @ApiProperty() editedItems!: number;
  @ApiProperty() feedbackUp!: number;
  @ApiProperty() feedbackDown!: number;
  @ApiPropertyOptional({ type: () => ActivityGuardrailAggregatesResponse, description: 'TASK-1050 — the guardrail counts, when recorded.' })
  guardrail?: ActivityGuardrailAggregatesResponse;
}

export class ItemVersionSummaryResponse implements ItemVersionSummary {
  @ApiProperty() versionNumber!: number;
  @ApiProperty() changeSource!: string;
  @ApiProperty({ type: String, nullable: true }) changedBy!: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'TASK-1079 — `changedBy` as a display name: the user`s name, a service account`s display name, `System` for platform writes; null when unresolvable.',
  })
  changedByName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) changeReason?: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'TASK-1079 r9 — a human-readable note on what this version changed (e.g. `Append 2nd encounter transcript` on the full transcript); null on a recorded version without one, absent on a synthesized version.',
  })
  changeNote?: string | null;
  @ApiProperty() createdAt!: string;
  @ApiPropertyOptional({
    description:
      'TASK-1079 — true when no version row was recorded for this current version and the item itself is served in its place (no recorded history).',
  })
  synthesized?: boolean;
}

export class ItemVersionDetailResponse extends ItemVersionSummaryResponse implements ItemVersionDetail {
  @ApiProperty() contextItemId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'Decrypted snapshot.' }) content!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) mediaId?: string | null;
}

export class ConsultationActivityPageResponse implements ConsultationActivityPage {
  @ApiProperty() consultationId!: string;
  @ApiProperty({ enum: CONSULTATION_STATUSES }) status!: ConsultationStatus;
  @ApiProperty({ enum: CONSULTATION_PROCESSING }) processing!: ConsultationProcessing;
  @ApiPropertyOptional() processingReason?: string;
  @ApiProperty({ type: [EncounterBlockResponse] }) encounters!: EncounterBlockResponse[];
  @ApiProperty({
    type: 'array',
    items: { type: 'object' },
    description:
      'Oldest first. Each entry is discriminated by `entryType`: `item` (a context item with its latest version), `segment_run` (consecutive transcript segments of one encounter), `feedback`, or `lifecycle`. ' +
      'An `item` carries `guardrailStatus` (`CLEAN` | `WARNED` | `BLOCKED` | `WITHHELD`, TASK-1050), and on the admin plane `guardrailNotices` (`ActivityItemGuardrailNoticeResponse[]`, the notices marking it with their acknowledgement, TASK-1078) and `run` (`RunSummaryResponse`). ' +
      'A `NOTE` item with content also carries `keyFindings` (`{ text, type, start?, end?, sectionKey? }[]`, offsets into its content) and `keyFindingsEncounterSeq` — its own encounter`s Key Findings (TASK-1074); absent when unavailable. ' +
      'An `item` whose metadata names a sub-type carries `metadata: { subType }` (TASK-1092) — `LIVE_SOAP_SNAPSHOT` marks the live-note snapshot, filed as a `PRE_SUMMARY` item but not a pre-summary; absent otherwise. ' +
      'The admin plane also lists `processing_changed` lifecycle entries (with `status`, `processing`, `encounterSeq`) and `attachment_failure` entries (a FAILED or EXPIRED upload, under the `ATTACHMENT` kind), names actors in `actorName`, and sets `recordingOffsetMs` on any entry inside a recorded part (TASK-1143).',
  })
  items!: ActivityEntry[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
  @ApiPropertyOptional({ type: ActivityAggregatesResponse, description: 'Admin plane, first page only.' })
  aggregates?: ActivityAggregatesResponse;
}

export class EncounterRecapCitationResponse {
  @ApiProperty() itemId!: string;
  @ApiProperty() versionNumber!: number;
  @ApiProperty() label!: string;
  @ApiProperty({ enum: ['segment', 'attachment'] }) kind!: 'segment' | 'attachment';
  @ApiPropertyOptional() t0Ms?: number;
}

export class EncounterRecapLineResponse {
  @ApiProperty() text!: string;
  @ApiProperty({ type: [EncounterRecapCitationResponse] }) citations!: EncounterRecapCitationResponse[];
}

export class EncounterRecapSectionResponse {
  @ApiProperty({ description: 'reason, findings, medicines, sent_for, since_then, still_open' }) key!: string;
  @ApiPropertyOptional() label?: string;
  @ApiProperty({ description: "The section's lines joined by newlines." }) text!: string;
  @ApiProperty({ type: [EncounterRecapLineResponse] }) lines!: EncounterRecapLineResponse[];
}

export class EncounterRecapResponse implements EncounterRecap {
  @ApiProperty() encounterSeq!: number;
  @ApiProperty() contextItemId!: string;
  @ApiProperty() versionNumber!: number;
  @ApiProperty({ description: 'Display-only plain rendering (`## Label` blocks for a structured recap); never an input to generation.' })
  text!: string;
  @ApiPropertyOptional({ type: [EncounterRecapSectionResponse] }) sections?: EncounterRecapSectionResponse[];
  @ApiProperty() generatedAt!: string;
  @ApiProperty() ledgerContextItemId!: string;
}
