import type { ActivityEntry, ActivityKind, ActivityLifecycleEntry, ConsultationProcessing } from '@arcaai/types';
import { formatNumber } from '@/shared/format';

const EM_DASH = '—';

export const KIND_LABEL: Record<ActivityKind, string> = {
  TRANSCRIPT_SEGMENT: 'Transcript segment',
  FULL_TRANSCRIPT: 'Full transcript',
  NOTE: 'Note',
  PRE_SUMMARY: 'Pre-summary',
  CASE_NOTE: 'Case note',
  ATTACHMENT: 'Attachment',
  RECORDING: 'Recording',
  FACT_LEDGER: 'Fact ledger',
  ENCOUNTER_RECAP: 'Encounter recap',
  STRUCTURED: 'Structured data',
  FEEDBACK: 'Feedback',
  LIFECYCLE: 'Lifecycle',
};

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind as ActivityKind] ?? kind;
}

const ATTACHMENT_KIND_LABEL: Record<string, string> = { document: 'Document', image: 'Image', audio: 'Audio', case_note: 'Case note' };

export function attachmentKindLabel(kind: string): string {
  return ATTACHMENT_KIND_LABEL[kind] ?? humanizeEventType(kind);
}

const ATTACHMENT_FAILURE: Record<string, string> = {
  ATTACHMENT_TOO_LARGE: 'This file is too large.',
  ATTACHMENT_TYPE_UNSUPPORTED: 'This file type is not supported.',
  ATTACHMENT_KIND_UNSUPPORTED: 'This kind of file is not supported.',
  ATTACHMENT_CONTENT_MISMATCH: 'The content of this file does not match its type.',
  ATTACHMENT_TRANSCRIPTION_FAILED: 'This audio could not be transcribed.',
  ATTACHMENT_TRANSCRIPT_EMPTY: 'No speech could be transcribed from this audio.',
};

/** Why a file never reached the note, in words. An unknown code is humanised, never hidden. */
export function attachmentFailureReason(failureCode: string | null | undefined, status: string): string {
  if (status === 'EXPIRED') return 'The upload was started but never finished, so its content did not reach the note.';
  const words = failureCode ? (ATTACHMENT_FAILURE[failureCode] ?? `${humanizeEventType(failureCode.toLowerCase())}.`) : 'This file could not be processed.';
  return `${words} Its content did not reach the note.`;
}

/** `encounter_appended` -> `Encounter appended`. */
export function humanizeEventType(type: string): string {
  const spaced = type.replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : type;
}

/** `note-writer` -> `Note writer`. For a slug when the gateway sends nothing better: it has no display name to give. */
export function humanizeSlug(slug: string): string {
  return humanizeEventType(slug.replace(/-/g, ' '));
}

/** `missing_information` -> `Missing information`. Reason codes are tenant-configurable, so there is no fixed list. */
export function feedbackReasonsText(reasonCodes: readonly string[]): string {
  return reasonCodes.map(humanizeEventType).join(', ');
}

const CODEC_NAME: Record<string, string> = { opus: 'Opus' };

/** A recording's format in words: `opus` -> `Opus audio`. */
export function recordingFormatLabel(codec: string | null): string | null {
  return codec ? `${CODEC_NAME[codec.toLowerCase()] ?? codec.toUpperCase()} audio` : null;
}

/** A file's type in words: `application/pdf` -> `PDF`, `image/jpeg` -> `JPEG image`; anything else by what kind of file it is. */
export function fileTypeLabel(mime: string, kind: string): string {
  if (mime === 'application/pdf') return 'PDF';
  const match = /^(image|audio|video)\/([a-z0-9]+)$/i.exec(mime);
  return match ? `${(match[2] ?? '').toUpperCase()} ${(match[1] ?? '').toLowerCase()}` : attachmentKindLabel(kind);
}

const LIFECYCLE_TITLE: Record<string, string> = {
  opened: 'Consultation opened',
  encounter_appended: 'Encounter added',
  started: 'Recording started',
  paused: 'Recording paused',
  stopped: 'Recording stopped',
  transcript_final: 'Transcript finalized',
  approved: 'Note approved',
  closed: 'Consultation closed',
  reopened: 'Consultation reopened',
  capture_taken_over: 'Recording taken over',
  capture_released: 'Recording released',
};

const PROCESSING_TITLE: Record<ConsultationProcessing, string> = {
  IDLE: 'Processing finished',
  FINALIZING_TRANSCRIPT: 'Finalizing transcript',
  SUMMARIZING: 'Summarizing',
  PROCESSING_ATTACHMENT: 'Processing attachment',
  AWAITING_REVIEW: 'Awaiting review',
  FAILED: 'Processing failed',
};

export function processingLabel(processing: ConsultationProcessing): string {
  return PROCESSING_TITLE[processing] ?? humanizeEventType(processing.toLowerCase());
}

/** A lifecycle row in words: a processing move names what it moved to. */
export function lifecycleTitle(entry: Pick<ActivityLifecycleEntry, 'type' | 'processing'>): string {
  if (entry.type === 'processing_changed' && entry.processing) return processingLabel(entry.processing);
  return LIFECYCLE_TITLE[entry.type] ?? humanizeEventType(entry.type);
}

/** 2400 -> `2.4 s`, 85000 -> `1m 25s`. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return EM_DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const totalSeconds = Math.round(ms / 1000);
  return `${Math.floor(totalSeconds / 60)}m ${String(totalSeconds % 60).padStart(2, '0')}s`;
}

/** 11_100_000 -> `3h 05m`; under an hour `42m`; a day or more `1d 2h`. */
export function formatGap(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m`;
}

const costFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Sub-cent run costs keep four decimals (`$0.0078`); null is unknown, not zero. */
export function formatRunCost(micros: number | null | undefined): string {
  if (micros === null || micros === undefined || Number.isNaN(micros)) return EM_DASH;
  return costFormat.format(micros / 1_000_000);
}

export function formatTokenPair(tokensIn: number, tokensOut: number): string {
  return `${formatNumber(tokensIn)} / ${formatNumber(tokensOut)}`;
}

/** Milliseconds into the recording as `m:ss`. */
export function formatRecordingOffset(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

const clockFormat = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The time of day, `14:05`. */
export function formatClockTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? EM_DASH : clockFormat.format(date);
}

/**
 * Items a person edited. The feed's `edited` flag also fires for machine re-versions (an AI
 * rewrite, a derived full transcript), so an item counts only when its newest version came from a
 * person (`changeSource` `manual`); a collapsed segment run carries only the flag.
 */
export function countHumanEdits(entries: readonly ActivityEntry[]): number {
  return entries.filter((entry) => {
    if (entry.entryType === 'item') return entry.edited && entry.latestVersion.changeSource === 'manual';
    if (entry.entryType === 'segment_run') return entry.edited;
    return false;
  }).length;
}

const CHANGE_SOURCE_LABEL: Record<string, string> = {
  ai: 'AI generated',
  ai_generated: 'AI generated',
  ai_model: 'AI generated',
  manual: 'Edited by clinician',
  user_edit: 'Edited by clinician',
  initial: 'Created',
  transcription: 'Transcribed',
};

/** TASK-1079 (D-4) — a version's change source in words; an absent or `unknown` source is "Not recorded". */
export function changeSourceLabel(source: string | null | undefined): string {
  if (!source || source === 'unknown') return 'Not recorded';
  return CHANGE_SOURCE_LABEL[source] ?? humanizeEventType(source);
}

/**
 * TASK-1079 (OD-6) — who wrote a version: the gateway's resolved `changedByName` when it sends one
 * (lane B; read defensively — an older gateway does not, and `null` means "no name"), else the actor
 * id, else "System". `id` stays for hover / copy.
 */
export function authorLabel(record: { changedBy?: string | null; changedByName?: unknown; changeSource?: unknown }): { name: string; id: string | null } {
  const id = record.changedBy ?? null;
  const display = typeof record.changedByName === 'string' && record.changedByName.trim() !== '' ? record.changedByName : null;
  // An AI-sourced version was written by the model; the clinician is only who it ran for.
  if (typeof record.changeSource === 'string' && CHANGE_SOURCE_LABEL[record.changeSource] === 'AI generated') {
    return { name: display ? `for ${display}` : 'System', id };
  }
  return { name: display ?? id ?? 'System', id };
}

/** TASK-1143 AC-9 — who an event belongs to: a person, the AI that wrote it, or the system. */
export function entryActor(entry: ActivityEntry): string {
  switch (entry.entryType) {
    case 'item':
      if (entry.run) return `AI · ${entry.run.agentSlug || entry.run.model}`;
      return authorLabel(entry.latestVersion).name;
    case 'segment_run':
      return 'Transcription';
    case 'feedback':
      return entry.actor.userId;
    case 'lifecycle':
    case 'attachment_failure':
      return entry.actorName || entry.actor?.userId || 'System';
  }
}

/** TASK-1079 (D-3) — the gateway served this version from the item itself (no recorded history). */
export function isSynthesizedVersion(record: { synthesized?: unknown } | null | undefined): boolean {
  return record?.synthesized === true;
}
