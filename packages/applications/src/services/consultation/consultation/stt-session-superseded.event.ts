/**
 * A consultation's recording was re-bound to a DIFFERENT STT streaming session while the previous
 * one was still bound. Exactly one live STT session belongs to a consultation (last writer wins),
 * so the previous one is superseded: the listener finalizes it through the normal teardown path
 * (flush, then upload), so its audio and transcript are stored like any other session's. It is
 * never cancelled or discarded.
 *
 * Emitted once per actual supersede, never for a re-sent session id.
 */
export const STT_SESSION_SUPERSEDED_EVENT = 'stt.session.superseded' as const;

/**
 * TASK-1105 — WHY a session was superseded, when it is not a plain re-bind. `takeover`: a
 * `start { takeover: true }` claimed the exclusive capture lease from this session's holder; the
 * listener finalizes it exactly as for any supersede (never cancels) and closes its socket 4409
 * with the reason `CAPTURE_TAKEN_OVER` (`CAPTURE_TAKEN_OVER_CLOSE_REASON`, `@arcaai/types`).
 */
export const STT_SESSION_TAKEOVER_REASON = 'takeover' as const;
export type SttSessionSupersedeReason = typeof STT_SESSION_TAKEOVER_REASON;

export interface SttSessionSupersededEvent {
  tenantId: string;
  consultationId: string;
  /** The session that is no longer the consultation's recording. */
  supersededSessionId: string;
  /** The session the recording is now bound to. */
  supersedingSessionId: string;
  /** TASK-1105 — absent for a plain re-bind (last writer wins, mic hot-swap); `takeover` for a capture takeover. */
  reason?: SttSessionSupersedeReason;
}
