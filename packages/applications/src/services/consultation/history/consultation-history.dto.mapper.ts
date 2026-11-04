import { ContextItemType, versionChangeNote } from '@arcaai/domains';
import type {
  ActivityAttachmentFailureEntry,
  ActivityFeedbackEntry,
  ActivityItemGuardrailNotice,
  ActivityKind,
  ActivityLifecycleEntry,
  ActivityRunRecord,
  AdminConsultationAttachment,
  AttachmentKind,
  AttachmentStatus,
  ConsultationProcessing,
  ConsultationStatus,
  EncounterBlock,
  ItemVersionDetail,
  ItemVersionSummary,
  RunOutcome,
  RunSummary,
} from '@arcaai/types';
import type { ActivityRunProducer } from '../../ai-activity-run/IAiActivityRunService';
import type { FeedbackResponse } from '../feedback/dto/feedback.response';
import type { HistoryVersionMetaRow } from './IConsultationHistoryService';
import type { RecapCitation, RecapLine } from '../fact-ledger/encounter-recap.renderer';

/**
 * The item types each activity kind lists. FEEDBACK and LIFECYCLE are not items. A TRANSCRIPT item
 * is the transcript of an uploaded audio attachment (the consultation's own transcript is
 * FULL_TRANSCRIPT), so it lists under ATTACHMENT.
 */
const RUN_OUTCOME_BY_STATUS: Readonly<Record<string, RunOutcome>> = {
  OK: 'succeeded',
  DEGRADED: 'degraded',
  ERROR: 'failed',
  TIMEOUT: 'failed',
  SKIPPED: 'skipped',
};

/** TASK-1078 — `AiActivityRunStatus` → the console's run outcome; an unknown status reads as failed. */
export function runOutcomeOf(status: string): RunOutcome {
  return RUN_OUTCOME_BY_STATUS[String(status).toUpperCase()] ?? 'failed';
}

export const ACTIVITY_KIND_ITEM_TYPES: Readonly<Partial<Record<ActivityKind, readonly ContextItemType[]>>> = {
  TRANSCRIPT_SEGMENT: [ContextItemType.TRANSCRIPT_SEGMENT],
  FULL_TRANSCRIPT: [ContextItemType.FULL_TRANSCRIPT],
  NOTE: [ContextItemType.RAW_SUMMARY, ContextItemType.MODIFIED_SUMMARY, ContextItemType.SIGNED_NOTE],
  PRE_SUMMARY: [ContextItemType.PRE_SUMMARY],
  CASE_NOTE: [ContextItemType.CASE_NOTE, ContextItemType.WORKNOTE],
  ATTACHMENT: [ContextItemType.ATTACHMENT, ContextItemType.TRANSCRIPT],
  RECORDING: [ContextItemType.AUDIO_RECORDING],
  FACT_LEDGER: [ContextItemType.FACT_LEDGER],
  ENCOUNTER_RECAP: [ContextItemType.ENCOUNTER_RECAP],
  STRUCTURED: [ContextItemType.STRUCTURED],
};

const TYPE_KIND = new Map<ContextItemType, ActivityKind>(
  Object.entries(ACTIVITY_KIND_ITEM_TYPES).flatMap(([kind, types]) => (types ?? []).map((type) => [type, kind as ActivityKind] as const)),
);

interface EncounterLike {
  seq: number;
  visitType: string;
  externalRef?: string | null;
  startedAt: Date;
  endedAt?: Date | null;
  recordingStartMs?: number | null;
  recordingEndMs?: number | null;
}

interface ApprovalLike {
  id: string;
  approvedAt: Date;
  approvedBy: string;
}

interface LifecycleAuditLike {
  id: string;
  createdAt: Date;
  data: Record<string, unknown> | null;
  responsibleUserId: string | null;
  responsibleServiceAccountId: string | null;
}

const PROCESSING_CHANGED_EVENT = 'processing_changed';

const HISTORY_LIFECYCLE_EVENTS: ReadonlySet<string> = new Set([
  'opened',
  'encounter_appended',
  'started',
  'paused',
  'stopped',
  'approved',
  'closed',
  'reopened',
]);

/** An attachment row, as the admin plane reads it. */
interface AttachmentLike {
  id: string;
  encounterSeq?: number | null;
  purpose: unknown;
  kind: unknown;
  status: unknown;
  declaredMime: string;
  declaredSizeBytes: number;
  failureCode?: string | null;
  contextItemId?: string | null;
  createdBy?: string | null;
  createdAt: Date;
  updatedAt?: Date | null;
  completedAt?: Date | null;
}

/** A lifecycle entry plus the synthetic id that orders it on the keyset. */
export interface KeyedLifecycleEntry {
  id: string;
  entry: ActivityLifecycleEntry;
}

export const ENCOUNTER_RECAP_V2_SCHEMA = 'hope.encounter_recap.v2';

/** A recap section: `text` is its lines joined, `lines` keeps the citations. */
export interface RecapViewSection {
  key: string;
  label?: string;
  text: string;
  lines: RecapLine[];
}

/** The audited principal of a lifecycle row. */
function auditActorOf(row: LifecycleAuditLike): ActivityLifecycleEntry['actor'] {
  if (row.responsibleUserId) return { userId: row.responsibleUserId };
  return row.responsibleServiceAccountId ? { userId: row.responsibleServiceAccountId, credentialClass: 'service_account' } : undefined;
}

const num = (value: number | null | undefined): number => value ?? 0;
const bigToNumber = (value: bigint | number | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

export class ConsultationHistoryDtoMapper {
  /** The activity kind of an item type, or null for a type the feed does not list. */
  static kindOf(type: ContextItemType): ActivityKind | null {
    return TYPE_KIND.get(type) ?? null;
  }

  /** Encounters in seq order, each with the idle gap before the next one starts. */
  static toEncounterBlocks(encounters: readonly EncounterLike[]): EncounterBlock[] {
    const sorted = [...encounters].sort((a, b) => a.seq - b.seq);
    return sorted.map((encounter, index) => {
      const block: EncounterBlock = {
        seq: encounter.seq,
        visitType: encounter.visitType,
        externalRef: encounter.externalRef ?? null,
        startedAt: encounter.startedAt.toISOString(),
        endedAt: encounter.endedAt ? encounter.endedAt.toISOString() : null,
        recordingStartMs: encounter.recordingStartMs ?? null,
        recordingEndMs: encounter.recordingEndMs ?? null,
      };
      const next = sorted[index + 1];
      if (encounter.endedAt && next) {
        const durationMs = next.startedAt.getTime() - encounter.endedAt.getTime();
        if (durationMs > 0) block.gapAfter = { fromAt: encounter.endedAt.toISOString(), toAt: next.startedAt.toISOString(), durationMs };
      }
      return block;
    });
  }

  /**
   * Lifecycle entries from the durable lifecycle audit rows — every move in time order, a repeated
   * close/reopen included. Capture-internal events (`transcript_final`, `processing_changed`) are
   * not moments of the consultation's life and are left out. The actor is the audited principal.
   */
  static fromLifecycleAudit(rows: readonly LifecycleAuditLike[]): Array<KeyedLifecycleEntry & { at: Date }> {
    const out: Array<KeyedLifecycleEntry & { at: Date }> = [];
    for (const row of rows) {
      const data = row.data ?? {};
      const type = typeof data.event === 'string' ? data.event : '';
      if (!HISTORY_LIFECYCLE_EVENTS.has(type)) continue;
      const actor = auditActorOf(row);
      const seq = typeof data.seq === 'number' ? data.seq : null;
      out.push({
        id: `lifecycle:${seq !== null ? String(seq).padStart(6, '0') : row.id}:${type}`,
        at: row.createdAt,
        entry: {
          entryType: 'lifecycle',
          at: row.createdAt.toISOString(),
          type,
          ...(actor ? { actor } : {}),
          ...(typeof data.closedReason === 'string' ? { closedReason: data.closedReason } : {}),
        },
      });
    }
    return out;
  }

  /** TASK-1143 — admin plane: the `processing_changed` rows `fromLifecycleAudit` leaves out, with the state each moved to. */
  static fromProcessingAudit(rows: readonly LifecycleAuditLike[]): Array<KeyedLifecycleEntry & { at: Date }> {
    return rows.flatMap((row) => {
      const data = row.data ?? {};
      if (data.event !== PROCESSING_CHANGED_EVENT) return [];
      const seq = typeof data.seq === 'number' ? data.seq : null;
      const actor = auditActorOf(row);
      const entry: ActivityLifecycleEntry = {
        entryType: 'lifecycle',
        at: row.createdAt.toISOString(),
        type: PROCESSING_CHANGED_EVENT,
        ...(actor ? { actor } : {}),
        ...(typeof data.status === 'string' ? { status: data.status as ConsultationStatus } : {}),
        ...(typeof data.processing === 'string' ? { processing: data.processing as ConsultationProcessing } : {}),
        ...(typeof data.processingReason === 'string' ? { processingReason: data.processingReason } : {}),
        ...(typeof data.encounterSeq === 'number' ? { encounterSeq: data.encounterSeq } : {}),
      };
      return [{ id: `lifecycle:${seq !== null ? String(seq).padStart(6, '0') : row.id}:${PROCESSING_CHANGED_EVENT}`, at: row.createdAt, entry }];
    });
  }

  /** TASK-1143 — an attachment row as the admin plane lists it; the file name and actor name are resolved by the caller. */
  static toAdminAttachment(row: AttachmentLike, fileName: string | null, createdByName: string | null): AdminConsultationAttachment {
    return {
      attachmentId: row.id,
      kind: String(row.kind).toLowerCase() as AttachmentKind,
      purpose: String(row.purpose).toLowerCase() as AdminConsultationAttachment['purpose'],
      status: String(row.status) as AttachmentStatus,
      failureCode: row.failureCode ?? null,
      mime: row.declaredMime,
      sizeBytes: row.declaredSizeBytes,
      encounterSeq: row.encounterSeq ?? null,
      fileName,
      contextItemId: row.contextItemId ?? null,
      createdBy: row.createdBy ?? null,
      createdByName,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    };
  }

  /** TASK-1143 — a FAILED or EXPIRED upload as a timeline moment: when it ended, or last moved. */
  static toAttachmentFailureEntry(row: AttachmentLike): { at: Date; id: string; entry: ActivityAttachmentFailureEntry } {
    const at = row.completedAt ?? row.updatedAt ?? row.createdAt;
    return {
      at,
      id: `attachment_failure:${row.id}`,
      entry: {
        entryType: 'attachment_failure',
        attachmentId: row.id,
        occurredAt: at.toISOString(),
        kind: String(row.kind).toLowerCase() as AttachmentKind,
        status: String(row.status) as ActivityAttachmentFailureEntry['status'],
        failureCode: row.failureCode ?? null,
        encounterSeq: row.encounterSeq ?? null,
        ...(row.createdBy ? { actor: { userId: row.createdBy } } : {}),
      },
    };
  }

  /**
   * Lifecycle entries derivable from stored rows (the fallback for a consultation with no
   * lifecycle audit rows): each encounter's start (`opened` for the first,
   * `encounter_appended` after) and end (`stopped`), each approval, and the close.
   */
  static toLifecycleEntries(
    encounters: readonly EncounterLike[],
    approvals: readonly ApprovalLike[],
    closedAt: Date | null | undefined,
  ): Array<KeyedLifecycleEntry & { at: Date }> {
    const out: Array<KeyedLifecycleEntry & { at: Date }> = [];
    for (const encounter of encounters) {
      const startType = encounter.seq <= 1 ? 'opened' : 'encounter_appended';
      out.push({
        id: `lifecycle:${startType}:${encounter.seq}`,
        at: encounter.startedAt,
        entry: { entryType: 'lifecycle', at: encounter.startedAt.toISOString(), type: startType },
      });
      if (encounter.endedAt) {
        out.push({
          id: `lifecycle:stopped:${encounter.seq}`,
          at: encounter.endedAt,
          entry: { entryType: 'lifecycle', at: encounter.endedAt.toISOString(), type: 'stopped' },
        });
      }
    }
    for (const approval of approvals) {
      out.push({
        id: `lifecycle:approved:${approval.id}`,
        at: approval.approvedAt,
        entry: { entryType: 'lifecycle', at: approval.approvedAt.toISOString(), type: 'approved', actor: { userId: approval.approvedBy } },
      });
    }
    if (closedAt) out.push({ id: 'lifecycle:closed', at: closedAt, entry: { entryType: 'lifecycle', at: closedAt.toISOString(), type: 'closed' } });
    return out;
  }

  static toFeedbackEntry(feedback: FeedbackResponse): ActivityFeedbackEntry {
    return {
      entryType: 'feedback',
      id: feedback.id,
      occurredAt: feedback.createdAt,
      rating: feedback.rating ?? null,
      reasonCodes: feedback.reasonCodes ?? [],
      comment: feedback.comment ?? null,
      target: feedback.target
        ? {
            kind: feedback.target.kind,
            contextItemId: feedback.target.contextItemId,
            ...(feedback.target.versionNumber != null ? { versionNumber: feedback.target.versionNumber } : {}),
            ...(feedback.target.sectionKey ? { sectionKey: feedback.target.sectionKey } : {}),
            ...(feedback.target.documentKey ? { documentKey: feedback.target.documentKey } : {}),
            ...(feedback.target.entityRef ? { entityRef: feedback.target.entityRef } : {}),
          }
        : null,
      actor: { userId: feedback.actor.userId, credentialClass: feedback.actor.credentialClass },
      ...(feedback.client?.app ? { clientApp: feedback.client.app } : {}),
      ...(feedback.client?.surface ? { surface: feedback.client.surface } : {}),
      ...(feedback.provenance ? { provenance: { ...feedback.provenance } } : {}),
    };
  }

  /** TASK-1078 — a guardrail notice as the feed shows it on an item: status and acknowledgement, no content. */
  static toItemGuardrailNotice(notice: {
    id: string;
    type: unknown;
    status: unknown;
    requiresAcknowledgement?: boolean | null;
    acknowledgedAt?: Date | null;
    acknowledgedBy?: string | null;
    resolution?: string | null;
    resolvedAt?: Date | null;
  }): ActivityItemGuardrailNotice {
    return {
      noticeId: notice.id,
      type: String(notice.type),
      status: String(notice.status),
      requiresAcknowledgement: !!notice.requiresAcknowledgement,
      acknowledgedAt: notice.acknowledgedAt ? notice.acknowledgedAt.toISOString() : null,
      acknowledgedBy: notice.acknowledgedBy ?? null,
      resolution: notice.resolution ?? null,
      resolvedAt: notice.resolvedAt ? notice.resolvedAt.toISOString() : null,
    };
  }

  static toRunSummary(producer: ActivityRunProducer): RunSummary {
    return {
      runId: producer.activityRunId,
      workflowSlug: producer.workflowSlug ?? '',
      workflowVersion: producer.workflowVersion ?? '',
      agentSlug: producer.agentSlug ?? '',
      agentVersion: producer.agentVersion ?? '',
      model: producer.modelName ?? '',
      provider: producer.provider ?? '',
      durationMs: num(producer.durationMs),
      tokensIn: num(producer.tokensIn),
      tokensOut: num(producer.tokensOut),
      contextUsed: num(producer.contextUsed),
      contextWindow: num(producer.contextWindow),
      costMicros: bigToNumber(producer.costMicros),
      costBasis: producer.costBasis ?? null,
      stopReason: producer.stopReason ?? null,
      startedAt: producer.startedAt.toISOString(),
      // TASK-1078 — the node, the outcome and the end time, for the console's detail column and filters.
      ...(producer.nodeId ? { nodeId: producer.nodeId } : {}),
      ...(producer.status ? { status: String(producer.status), outcome: runOutcomeOf(producer.status) } : {}),
      endedAt: producer.endedAt ? producer.endedAt.toISOString() : null,
    };
  }

  static toRunRecord(producer: ActivityRunProducer, versionNumber: number): ActivityRunRecord {
    return {
      ...ConsultationHistoryDtoMapper.toRunSummary(producer),
      id: producer.activityRunId,
      nodeId: producer.nodeId ?? '',
      activityKind: String(producer.activityKind),
      outputCap: producer.outputCap ?? null,
      deployment: producer.deployment ?? null,
      endedAt: (producer.endedAt ?? producer.startedAt).toISOString(),
      versionNumber,
    };
  }

  static toVersionSummary(meta: HistoryVersionMetaRow): ItemVersionSummary {
    return {
      versionNumber: meta.versionNumber,
      changeSource: meta.changeSource ?? 'unknown',
      changedBy: meta.changedBy ?? null,
      changeReason: meta.changeReason ?? null,
      changeNote: meta.changeNote ?? null,
      createdAt: meta.createdAt.toISOString(),
    };
  }

  /**
   * A structured (v2) recap body: its sections, and a plain rendering as `## Label` blocks. Null for
   * anything else (a v1 plain-text recap), which the caller returns as text.
   */
  static parseRecap(content: string | null | undefined): { text: string; sections: RecapViewSection[] } | null {
    if (!content) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return null;
    }
    const body = parsed as { schema?: unknown; sections?: unknown };
    if (!body || typeof body !== 'object' || body.schema !== ENCOUNTER_RECAP_V2_SCHEMA || !Array.isArray(body.sections)) return null;

    const sections: RecapViewSection[] = body.sections
      .filter(
        (section): section is Record<string, unknown> =>
          !!section && typeof section === 'object' && typeof (section as { key?: unknown }).key === 'string',
      )
      .map((section) => {
        const lines: RecapLine[] = (Array.isArray(section.lines) ? section.lines : [])
          .filter(
            (line): line is Record<string, unknown> => !!line && typeof line === 'object' && typeof (line as { text?: unknown }).text === 'string',
          )
          .map((line) => ({ text: line.text as string, citations: Array.isArray(line.citations) ? (line.citations as RecapCitation[]) : [] }));
        return {
          key: section.key as string,
          ...(typeof section.label === 'string' ? { label: section.label } : {}),
          text: lines.map((line) => line.text).join('\n'),
          lines,
        };
      });
    const text = sections.map((section) => [`## ${section.label ?? section.key}`, ...section.lines.map((line) => line.text)].join('\n')).join('\n\n');
    return { text, sections };
  }

  static toVersionDetail(version: {
    contextItemId: string;
    versionNumber: number;
    content?: string | null;
    changeSource?: string | null;
    changedBy?: string | null;
    changeReason?: string | null;
    metaData?: unknown;
    createdAt: Date;
  }): ItemVersionDetail {
    return {
      contextItemId: version.contextItemId,
      versionNumber: version.versionNumber,
      content: version.content ?? null,
      changeSource: version.changeSource ?? 'unknown',
      changedBy: version.changedBy ?? null,
      changeReason: version.changeReason ?? null,
      changeNote: versionChangeNote(version.metaData),
      createdAt: version.createdAt.toISOString(),
    };
  }
}
