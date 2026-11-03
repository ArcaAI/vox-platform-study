/**
 * TASK-1143 — the tenant live monitor: `GET admin/consultations/live` (the active list) and
 * `GET admin/consultations/live/events` (one SSE frame per change). Super admin and tenant admin of
 * the working tenant only; one working tenant at a time.
 *
 * Joining without a gap: read the list, then open the stream with `?since=<list.seq>`. The list
 * reads `seq` before its rows, so a change is either in the rows or replayed by the stream; a replayed
 * frame may therefore repeat what a row already shows, and applying it again is harmless.
 *
 * Frames carry state and ids only, never a name or clinical text.
 */
import type { ConsultationTranscriptSegment } from './consultation-admin-read.js';
import type { ConsultationClosedReason, ConsultationProcessing, ConsultationStatus, LifecycleEventType } from './consultation-lifecycle.js';

/** The statuses the live monitor lists: every consultation that has not been approved or closed. */
export const CONSULTATION_LIVE_STATUSES = ['OPEN', 'RECORDING', 'PAUSED', 'STOPPED'] as const satisfies readonly ConsultationStatus[];
export type ConsultationLiveStatus = (typeof CONSULTATION_LIVE_STATUSES)[number];

/** The stream-ticket namespace: `POST auth/stream-ticket { scope: 'consultation_live:<working tenant id>' }`. */
export const CONSULTATION_LIVE_TICKET_NAMESPACE = 'consultation_live';

/** 403: the caller is not a super admin or a tenant admin of the working tenant. */
export const CONSULTATION_LIVE_FORBIDDEN_CODE = 'CONSULTATION_LIVE_FORBIDDEN';
/** 400: a super admin has no working tenant selected. The monitor never spans tenants. */
export const CONSULTATION_LIVE_TENANT_REQUIRED_CODE = 'CONSULTATION_LIVE_TENANT_REQUIRED';

/**
 * One change on the tenant stream. `seq` is the TENANT stream's own number, increasing by exactly 1
 * per frame; it is unrelated to the per-consultation `seq` of `GET consultations/:id/events`.
 *
 * `type: 'activity'` means finalized transcript segments were just stored for the consultation, at
 * most once per consultation per few seconds: set the row's `lastSegmentAt` to `at` and take nothing
 * else from it, because its state fields were read before the segments were stored and may be older
 * than the lifecycle frame next to it. It is not a change of state and does not belong in a change feed.
 */
export interface ConsultationLiveFrame {
  type: LifecycleEventType | 'activity';
  consultationId: string;
  status: ConsultationStatus;
  processing: ConsultationProcessing;
  processingReason: string | null;
  closedReason: ConsultationClosedReason | null;
  encounterSeq: number;
  version: number;
  at: string;
  seq: number;
}

/**
 * The stream cannot cover what `since` asked for: the buffer no longer reaches back that far, or the
 * tenant's sequence restarted. Re-read the list. `seq` is the head the stream continues from; no
 * replayed frame follows.
 */
export interface ConsultationLiveResyncFrame {
  type: 'resync';
  seq: number;
  at: string;
}

/**
 * The status of the consultation's governing workflow run changed. A failed run leaves `processing`
 * alone while the session goes on, so this is the only way the monitor hears of it. State only.
 */
export interface ConsultationLiveGoverningRunFrame {
  type: 'governing_run';
  consultationId: string;
  governingRunStatus: string | null;
  at: string;
  seq: number;
}

/**
 * Sent while the tenant stream is quiet, with its head `seq`. Above the client's: frames were missed,
 * re-read the list. Below it: the tenant's sequence restarted, re-read the list and follow the new one.
 */
export interface ConsultationLiveHeartbeatFrame {
  type: 'heartbeat';
  seq: number;
  at: string;
}

export type ConsultationLiveStreamFrame = ConsultationLiveFrame | ConsultationLiveGoverningRunFrame | ConsultationLiveResyncFrame | ConsultationLiveHeartbeatFrame;

/** One active session as the monitor lists it. */
export interface ConsultationLiveSession {
  id: string;
  /** The external patient identifier: the platform stores no patient name on a consultation. */
  patientId: string;
  doctorId: string;
  doctor: { id: string; username: string; firstName?: string; lastName?: string } | null;
  departmentId: string | null;
  department: { id: string; code?: string; name?: string } | null;
  status: ConsultationLiveStatus;
  processing: ConsultationProcessing;
  processingReason: string | null;
  encounterCount: number;
  currentEncounterSeq: number;
  version: number;
  /** When the session entered `status` (ISO-8601). */
  stateSince: string;
  /** When the newest finalized transcript segment was stored (ISO-8601); null before the first one. */
  lastSegmentAt: string | null;
  /** The status of the consultation's governing workflow run; null when no workflow governs it. */
  governingRunStatus: string | null;
}

/**
 * `GET admin/consultations/live`, newest activity first and not paginated: the view groups and sorts
 * the whole set. It stops at a server cap; `total` then exceeds `sessions.length` and `truncated` is true.
 *
 * A RECORDING session is silent when `now - (lastSegmentAt ?? stateSince) > silentAfterMs`.
 */
export interface ConsultationLiveList {
  sessions: ConsultationLiveSession[];
  total: number;
  truncated: boolean;
  /** The stream's head when this list was read: pass it as `?since=`. 0 when nothing was published yet. */
  seq: number;
  /** The working tenant's silence threshold (setting `consultation.live.silentAfterSeconds`), in ms. */
  silentAfterMs: number;
}

/**
 * `GET admin/consultations/:id/transcript/live`: the finalized segments of one session, as they are
 * stored. Super admin and tenant admin of the working tenant only; no machine credential. One audit
 * row per stream opened, with no content.
 *
 * Open it with `?afterSeq=<idx>`, the `idx` of the last segment you hold (absent = from the start):
 * everything stored after that is replayed, in `idx` order, then the stream follows with no gap and
 * no duplicate. `idx` can skip a number, so never read a skip as a loss.
 *
 * A browser opens it with a single-use ticket, `POST auth/stream-ticket { scope:
 * 'consultation_live_transcript:<id>' }`. A ticket opens one stream, so a reconnect mints a new one,
 * passes the last `idx` as `afterSeq`, and is a new audit row.
 */
export const CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE = 'consultation_live_transcript';

/** One finalized segment, in the shape `GET admin/consultations/:id/transcript` serves. Never a partial. */
export interface ConsultationLiveTranscriptSegmentFrame extends ConsultationTranscriptSegment {
  type: 'segment';
}

/**
 * Why the stream ended:
 * - `stopped`: recording stopped and its final transcript landed. `start` may record again; that is a new stream.
 * - `terminal`: approved or closed, or the consultation is gone.
 * - `not_recording`: still OPEN, so capture never started. Open a new stream once it records.
 */
export type ConsultationLiveTranscriptCloseReason = 'stopped' | 'terminal' | 'not_recording';

/**
 * The last frame of a stream that ended normally. Close the `EventSource` on it: it would otherwise
 * reconnect by itself. `lastSeq` is the last `idx` the stream covered; read anything later from
 * `GET admin/consultations/:id/transcript`. `status` is null when the consultation is gone.
 */
export interface ConsultationLiveTranscriptClosedFrame {
  type: 'closed';
  reason: ConsultationLiveTranscriptCloseReason;
  status: ConsultationStatus | null;
  lastSeq: number;
  at: string;
}

/** Keep-alive, every 15 seconds. Carries nothing to apply. */
export interface ConsultationLiveTranscriptHeartbeatFrame {
  type: 'heartbeat';
  ts: string;
}

/** The stream could not be set up and ends after this frame. Reconnect with the last `idx`. */
export interface ConsultationLiveTranscriptErrorFrame {
  type: 'error';
  consultationId: string;
  message: string;
}

export type ConsultationLiveTranscriptFrame =
  | ConsultationLiveTranscriptSegmentFrame
  | ConsultationLiveTranscriptClosedFrame
  | ConsultationLiveTranscriptHeartbeatFrame
  | ConsultationLiveTranscriptErrorFrame;
