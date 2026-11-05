/** One suspect span of a segment: code-point offsets into its text, and why. Stored with no span text. */
export interface StoredCriticalTermFlag {
  kind: string;
  reason: string;
  start: number;
  end: number;
}

/** One final utterance as posted by STT to `internal/stt/segments` (session-relative ms). */
export interface IngestSegment {
  utteranceIndex: number;
  text: string;
  speaker?: string;
  startMs: number;
  endMs: number;
  capturedAt: string;
  language?: string;
  /** TASK-1100 — raw utterance level (dBFS, ≤ 0) from `apps/stt`; decides which cross-mic copy is kept. */
  levelDbfs?: number;
  /** TASK-1124 — spans that look wrong. They describe `text` and never change it. */
  criticalTermFlags?: StoredCriticalTermFlag[];
}

export interface IngestSegmentsInput {
  tenantId: string;
  consultationId: string;
  sttSessionId: string;
  audioOffsetMs: number;
  segments: IngestSegment[];
}

export interface IngestSegmentsResult {
  accepted: number;
  duplicates: number;
  lastSegmentSeq: number;
}

/**
 * Owns the consultation record built from speech: TRANSCRIPT_SEGMENT items, the derived
 * FULL_TRANSCRIPT item, the single AUDIO_RECORDING item, and storage of the per-encounter
 * FACT_LEDGER / ENCOUNTER_RECAP items (their producers live elsewhere).
 */
/** TASK-1100 follow-up — how a stop's wait for the final transcript may end early. */
export interface AwaitFinalOptions {
  /**
   * True when the session will never produce a final (it finalized having streamed no audio). Asked
   * only about a session whose final has not landed; a rejection counts as false.
   */
  settledWithoutFinal?: (sttSessionId: string) => Promise<boolean>;
}

export abstract class ITranscriptRecordService {
  /** Idempotent on `${sttSessionId}:${utteranceIndex}`; an empty batch only touches activity. */
  abstract ingestSegments(input: IngestSegmentsInput): Promise<IngestSegmentsResult>;
  /** Rebuild FULL_TRANSCRIPT from the latest segment versions (ignores items with `metaData.origin`). */
  abstract onSessionFinal(input: {
    tenantId: string;
    consultationId: string;
    sttSessionId: string;
    sessionDurationMs?: number;
  }): Promise<{ contextItemId: string; versionNumber: number; segmentCount: number }>;
  /**
   * `complete` once every session's final landed (or `options.settledWithoutFinal` reports it will
   * never send one), `pending` at the timeout.
   */
  abstract awaitFinal(
    consultationId: string,
    sttSessionIds: string[],
    timeoutMs: number,
    options?: AwaitFinalOptions,
  ): Promise<'complete' | 'pending'>;
  /** Appends the derived FULL_TRANSCRIPT version (changeSource `segment_edit`). */
  abstract onSegmentEdited(segmentItemId: string, versionNumber: number, changedBy: string): Promise<void>;
  abstract appendRecordingPart(input: {
    consultationId: string;
    audioRecordingId: string;
    mediaId: string;
    durationMs: number;
    encounterSeq: number;
    sttSessionId: string;
  }): Promise<{ contextItemId: string; versionNumber: number; totalMs: number }>;
  /** TASK-1152 — lays the given parts end to end in one manifest version; writes nothing when unchanged. */
  abstract rebuildRecordingManifest(input: {
    consultationId: string;
    codec: string | null;
    parts: readonly {
      audioRecordingId: string;
      mediaId: string;
      encounterSeq: number;
      sttSessionId: string | null;
      durationMs: number;
    }[];
  }): Promise<{ contextItemId: string; versionNumber: number; totalMs: number; changed: boolean }>;
  /** TASK-1153 — marks these sessions' parts expired in one manifest version; writes nothing when no part changes. */
  abstract expireRecordingParts(input: { consultationId: string; sttSessionIds: readonly string[] }): Promise<{ expired: number; changed: boolean }>;
  /** Create the item on first write, append a version after (one item per type and encounter). */
  abstract upsertEncounterArtifact(input: {
    consultationId: string;
    encounterSeq: number;
    type: 'FACT_LEDGER' | 'ENCOUNTER_RECAP';
    content: string;
    source: 'AI' | 'SYSTEM';
    changedBy: string;
    metaData: Record<string, unknown>;
  }): Promise<{ contextItemId: string; versionNumber: number }>;
}

export const ITranscriptRecordServiceToken = Symbol('ITranscriptRecordService');

/**
 * Lets the attachments feature claim a batch transcription it started. `true` means handled:
 * the STT batch path then writes no segments and emits no `TranscriptionCreated`.
 */
export abstract class IAttachmentTranscriptSink {
  abstract onBatchTranscript(input: { jobId: string; text: string }): Promise<boolean>;
  /** A batch job ended terminally without a transcript; `true` when an attachment owned it. */
  abstract onBatchFailure(input: { jobId: string; errorCode?: string }): Promise<boolean>;
}

export const IAttachmentTranscriptSinkToken = Symbol('IAttachmentTranscriptSink');
