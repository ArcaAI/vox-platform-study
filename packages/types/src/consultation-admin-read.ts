/**
 * TASK-1143 — the admin read plane behind the consultation session detail (Recording, Transcript
 * and Context tabs). Every shape here is served under `admin/consultations/:id/...`, reachable by a
 * super admin or a tenant admin of the working tenant, and audited with ids and counts only.
 *
 * Time. `offsetMs`, `startMs` and `recordingOffsetMs` all sit on ONE clock, the recording timeline
 * of `ConsultationRecording.parts`: a part plays `[startMs, startMs + durationMs)`, so a seek to an
 * offset is `part.startMs <= offset < part.startMs + part.durationMs`, and an offset no part
 * contains has no audio (a session whose capture was not stored).
 */
import type { AttachmentKind, AttachmentStatus } from './consultation-lifecycle.js';

/** One stored part of the recording. `url: null` means the object could not be signed: mark it and skip it. */
export interface ConsultationRecordingPart {
  audioRecordingId: string;
  encounterSeq: number;
  startMs: number;
  durationMs: number;
  url: string | null;
  /** When `url` stops working (ISO-8601); read the route again for a fresh link. */
  expiresAt: string | null;
}

/**
 * `GET admin/consultations/:id/recording`. 404 `RECORDING_NOT_READY` when no audio was stored, 410
 * `RECORDING_EXPIRED` when retention removed it. A part that expired alone is left out, and `totalMs` and
 * the other parts' positions do not change.
 */
export interface ConsultationRecording {
  contextItemId: string;
  versionNumber: number;
  codec: string | null;
  totalMs: number;
  parts: ConsultationRecordingPart[];
}

/** One finalized transcript segment, placed on the recording timeline. */
export interface ConsultationTranscriptSegment {
  /** The TRANSCRIPT_SEGMENT context item. */
  id: string;
  /** Consultation-wide segment number: the `7` of a note's `[S7 E1]` label. */
  idx: number;
  encounterSeq: number | null;
  offsetMs: number;
  durationMs: number;
  speaker: string | null;
  /** Decrypted text; null when it could not be read. */
  text: string | null;
  /** True for the suppressed copy of a line another microphone also heard (capture groups). */
  crossMicDuplicate?: boolean;
}

/**
 * `GET admin/consultations/:id/transcript`, in capture order. The text is encrypted at rest, so
 * searching it happens in the client over the pages it has read.
 */
export interface ConsultationTranscriptPage {
  consultationId: string;
  items: ConsultationTranscriptSegment[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** One entry of `GET admin/consultations/:id/attachments`, in creation order, whatever its status. */
export interface AdminConsultationAttachment {
  attachmentId: string;
  kind: AttachmentKind;
  /** `feedback` files were attached to a feedback entry rather than to the session itself. */
  purpose: 'attachment' | 'feedback';
  status: AttachmentStatus;
  failureCode: string | null;
  mime: string;
  sizeBytes: number;
  encounterSeq: number | null;
  /** The client's file name, decrypted; null when none was given or it could not be read. */
  fileName: string | null;
  /** The context item the file became, when it became one; the Timeline lists that item. */
  contextItemId: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** `GET admin/consultations/:id/attachments/:attachmentId`. Only a READY file has a link. */
export interface AdminConsultationAttachmentDetail extends AdminConsultationAttachment {
  url: string | null;
  expiresAt: string | null;
}

/**
 * A transcript segment a note's `citationsMap` cites by id. These are the aggregate transcript's
 * rows (`citationsMap.segmentCitedIds`, `claims[].evidence[].segmentId`), a different identity from
 * `ConsultationTranscriptSegment.id`; a note's inline `[S7 E1]` label resolves through
 * `GET .../transcript?seqs=7` instead.
 */
export interface AdminCitedSegment {
  id: string;
  /** 0-based ordinal within its transcript. */
  idx: number;
  /** Session-relative; use `recordingOffsetMs` to seek. */
  t0Ms: number | null;
  t1Ms: number | null;
  speaker: string | null;
  charStart: number | null;
  charEnd: number | null;
  /** Where this segment plays; null when its session has no stored audio, so there is nothing to seek. */
  recordingOffsetMs: number | null;
}

/**
 * `GET admin/consultations/:id/notes/:noteId/provenance`. A note with no recorded provenance (a
 * signed copy, for one) answers `citationsMap: null` and no cited segments: it has no source.
 */
export interface AdminNoteProvenance {
  contextItemId: string;
  modelName: string | null;
  redactionApplied: boolean | null;
  entityFaithfulnessScore: number | null;
  coverageScore: number | null;
  ragTriadScore: number | null;
  sensorScores: Record<string, unknown> | null;
  citationsMap: unknown;
  generatedAt: string | null;
  citedSegments: AdminCitedSegment[];
}
