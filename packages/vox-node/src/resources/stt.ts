/**
 * `hope.stt.*` — the STT streaming-session lifecycle (TASK-933).
 *
 * Three ordinary HTTP routes on
 * `apps/api/src/modules/streaming/transcription-job.controller.ts`, plus one
 * factory that wires {@link RealtimeSttSocket} to this client.
 *
 * ## What "select an ASR" means here
 *
 * It means naming an AGENT, or naming nothing. `agentSlug` is a lineage key for
 * a published `SPEECH_TO_TEXT` agent. Omit it and the gateway resolves one in
 * order: a `consultationId` here whose governing workflow names a
 * speech-to-text agent wins (or, TASK-1042, a `workflowSlug` whose published
 * graph has one speech-to-text node); otherwise the tenant admin's assignment
 * (department first, then tenant default) decides.
 * {@link StreamSessionResponse.agentSource} reports which rule won. There is
 * no engine, no model id and no pipeline to choose — the deprecated
 * `pipelineId` request alias was removed in R4 (TASK-1006). Response fields
 * that echo which ASR pipeline actually served a session
 * ({@link StreamSessionResponse.pipelineId} and the transcript's own) are
 * unaffected — those report server state, not a client selector.
 *
 * ## Session ownership
 *
 * A streaming session belongs to ONE principal, and every gate downstream
 * (ticket mint, refresh, WS handshake, close) compares against it. For a
 * service-account client that principal is the service account itself
 * (TASK-933 lane H1) — so a second client, even one on the same tenant, gets a
 * 404 on this session, not a 403. That is the ordinary 404-over-403 posture,
 * not a bug in your session id.
 */

import { NotFoundError } from '../core/errors';
import { RealtimeSttSocket } from '../core/realtime-stt-socket';
import type { RealtimeSttSocketOptions } from '../core/realtime-stt-socket';
import type { Transport } from '../core/transport';
import { encodePathSegment } from '../core/url';
import { generateUuidV7 } from '../core/idempotency';
import { CAPTURE_GROUP_MAX_MICROPHONES_CEILING, MIC_ID_MAX_LENGTH, MIC_ID_PATTERN, SPEAKER_ROLES, isSpeakerRole } from '../types/stt';
import type { CreateStreamSessionRequest, SpeakerRole, StreamSessionResponse, StreamTicketRefreshResponse } from '../types/stt';

/** Per-call options for the session routes. */
export interface SttRequestOptions {
  signal?: AbortSignal;
}

/** What {@link SttResource.socket} lets you override; the rest it wires itself. */
export type SttSocketOptions = Omit<RealtimeSttSocketOptions, 'baseUrl' | 'session' | 'refreshTicket'> & {
  /** Override the wired refresher. Rarely useful — the default already calls {@link SttResource.refreshTicket}. */
  refreshTicket?: RealtimeSttSocketOptions['refreshTicket'];
};

/** TASK-1100 — one microphone of a capture group, as {@link SttResource.createCaptureGroup} takes it. */
export interface CaptureGroupMemberInput {
  /** 1-64 of `[A-Za-z0-9._-]`, distinct within the group. */
  micId: string;
  /** Who speaks into it. A nurse is `ATTENDANT`. */
  speakerRole?: SpeakerRole;
}

/** TASK-1100 — a capture group opened by {@link SttResource.createCaptureGroup}. */
export interface CaptureGroup {
  captureGroupId: string;
  /** One entry per requested member, in request order. */
  members: Array<{ micId: string; speakerRole?: SpeakerRole; session: StreamSessionResponse }>;
  /** The member session ids, in request order — what `ConsultationHandle#startGroup` takes. */
  sessionIds: string[];
}

const SESSION_BASE = 'audio/transcription-jobs/stream/session';

export class SttResource {
  constructor(private readonly transport: Transport) {}

  /**
   * `POST /api/v1/audio/transcription-jobs/stream/session` — open a session and
   * receive its WS coordinates plus the FIRST single-use ticket.
   *
   * Send `{}` (the default) to let the gateway pick the ASR agent: the
   * `consultationId`'s governing workflow first, then the tenant admin's
   * assignment (department, then tenant default) — see
   * {@link CreateStreamSessionRequest}. That is what an integration should
   * normally do. A governing workflow that names an unusable speech-to-text
   * agent, or more than one, refuses the session with 409
   * `WORKFLOW_ASR_AGENT_UNAVAILABLE` rather than silently falling through to
   * the assignment cascade.
   *
   * **Never retried.** The route accepts no idempotency key, so a retried POST
   * would leak a second live session against the tenant's concurrency ceiling —
   * `core/retry.ts#shouldRetry` leaves non-idempotent POSTs alone.
   *
   * **One session per microphone (TASK-951).** A single session carries no
   * multiplexing of its own — to attribute captions to distinct mic sources,
   * open one UNMIXED session per microphone, each with its own
   * `request.context` naming which one it is (e.g.
   * `{ stream: { mic_ids: ['left'] } }`). HOPE echoes that object verbatim on
   * the response's `context` and on every transcript segment of that
   * session, so a caller re-associates a transcript with its source without
   * keeping an out-of-band map; `sessionEpochMs` on both is the wall-clock
   * anchor for aligning segments across sessions opened moments apart.
   */
  async createStreamSession(request: CreateStreamSessionRequest = {}, options: SttRequestOptions = {}): Promise<StreamSessionResponse> {
    return this.transport.request<StreamSessionResponse>({
      method: 'POST',
      path: SESSION_BASE,
      body: request,
      signal: options.signal,
    });
  }

  /**
   * TASK-1100 — open one UNMIXED session per microphone of a capture group, for one consultation.
   *
   * Every member session carries the same `captureGroupId` (minted here unless you pass one in
   * `base`), its own `micId` and the `speakerRole` of whoever speaks into it. Stream each member's
   * mic into its own {@link socket}, send them all the same capture clock, then bind the whole group
   * with `ConsultationHandle#startGroup(group.sessionIds)`.
   *
   * Sessions are created in parallel. If any create fails, the ones already opened are closed
   * (best effort) and the first error is rethrown — a half-open group would hold concurrency slots
   * (one per member) with nothing able to start it.
   *
   * @param base extra {@link CreateStreamSessionRequest} fields for every member (`language`,
   * `agentSlug`, …) or a caller-owned `captureGroupId`. Its `consultationId`/`micId`/`speakerRole`
   * are ignored in favour of the arguments.
   * @throws TypeError — locally, before any request, for 0 or more than 4 members, a duplicate or
   * malformed `micId`, or a `speakerRole` that is not a `SpeakerRole`.
   */
  async createCaptureGroup(
    consultationId: string,
    members: readonly CaptureGroupMemberInput[],
    base: Omit<CreateStreamSessionRequest, 'consultationId' | 'micId' | 'speakerRole'> = {},
    options: SttRequestOptions = {},
  ): Promise<CaptureGroup> {
    if (members.length < 1 || members.length > CAPTURE_GROUP_MAX_MICROPHONES_CEILING) {
      throw new TypeError(`createCaptureGroup: a group has 1 to ${CAPTURE_GROUP_MAX_MICROPHONES_CEILING} microphones, got ${members.length}.`);
    }
    const seen = new Set<string>();
    for (const member of members) {
      if (!MIC_ID_PATTERN.test(member.micId)) {
        throw new TypeError(`createCaptureGroup: micId ${JSON.stringify(member.micId)} must be 1-${MIC_ID_MAX_LENGTH} of [A-Za-z0-9._-].`);
      }
      if (seen.has(member.micId)) throw new TypeError(`createCaptureGroup: micId ${JSON.stringify(member.micId)} is repeated.`);
      seen.add(member.micId);
      if (member.speakerRole !== undefined && !isSpeakerRole(member.speakerRole)) {
        throw new TypeError(`createCaptureGroup: speakerRole for ${member.micId} must be one of ${SPEAKER_ROLES.join(', ')}.`);
      }
    }
    const captureGroupId = base.captureGroupId ?? generateUuidV7();
    const settled = await Promise.allSettled(
      members.map((member) => {
        const request: CreateStreamSessionRequest = { ...base, consultationId, captureGroupId, micId: member.micId };
        if (member.speakerRole !== undefined) request.speakerRole = member.speakerRole;
        return this.createStreamSession(request, options);
      }),
    );
    const failure = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failure) {
      await Promise.all(
        settled.map((r) => (r.status === 'fulfilled' ? this.closeStreamSession(r.value.sessionId).catch(() => undefined) : undefined)),
      );
      throw failure.reason;
    }
    const sessions = settled.map((r) => (r as PromiseFulfilledResult<StreamSessionResponse>).value);
    return {
      captureGroupId,
      members: members.map((member, i) => ({ micId: member.micId, speakerRole: member.speakerRole, session: sessions[i]! })),
      sessionIds: sessions.map((session) => session.sessionId),
    };
  }

  /**
   * `POST …/stream/session/:sessionId/refresh-ticket` — mint a fresh single-use
   * ticket for a live session.
   *
   * Needed on EVERY reconnect: the previous ticket was consumed by the previous
   * handshake. {@link RealtimeSttSocket} calls this for you when constructed
   * through {@link socket}.
   */
  async refreshTicket(sessionId: string, options: SttRequestOptions = {}): Promise<StreamTicketRefreshResponse> {
    return this.transport.request<StreamTicketRefreshResponse>({
      method: 'POST',
      path: `${SESSION_BASE}/${encodePathSegment(sessionId)}/refresh-ticket`,
      signal: options.signal,
    });
  }

  /**
   * `DELETE …/stream/session/:sessionId` — close the session server-side (204).
   *
   * Distinct from {@link RealtimeSttSocket.close}, which ends the SOCKET by
   * sending `{type:'close'}`. Call this when you never opened a socket, or to
   * be certain the session is torn down after an abnormal exit; the binding's
   * TTL (24h) is the only other thing that would.
   */
  async closeStreamSession(sessionId: string, options: SttRequestOptions = {}): Promise<void> {
    try {
      await this.transport.request<void>({
        method: 'DELETE',
        path: `${SESSION_BASE}/${encodePathSegment(sessionId)}`,
        signal: options.signal,
      });
    } catch (error) {
      // A stop or a closed socket finalizes the session server-side; an older gateway then answers
      // this close with 404. Closing is best-effort, and "already gone" is the outcome asked for.
      if (error instanceof NotFoundError) return;
      throw error;
    }
  }

  /**
   * Build a {@link RealtimeSttSocket} for a session this client opened.
   *
   * This is the wiring method: it supplies the gateway origin (from the same
   * `baseUrl` the client was constructed with) and a ticket refresher bound to
   * {@link refreshTicket}. Constructing the socket directly is supported, but
   * then the refresher is yours to supply — and without one the socket can be
   * opened exactly once, because its ticket is consumed at that handshake.
   *
   * Opens nothing: call `connect()` when you are ready to stream.
   *
   * TASK-951 — two ways to label what you are streaming, and they answer different questions.
   * `createStreamSession({ context })` says what the SESSION is: fixed, echoed on every
   * transcript as `context`. {@link RealtimeSttSocket.setMetadata} says what is happening NOW:
   * it can change mid-recording, and comes back time-synced as each transcript's `metadata`
   * spans, clipped to that segment. A client streaming a mixed feed from a set of microphones
   * that opens and closes wants the second; one session per fixed microphone wants the first.
   * Using both is fine — they are independent.
   */
  socket(session: StreamSessionResponse, options: SttSocketOptions = {}): RealtimeSttSocket {
    // Destructured rather than spread LAST: an `options` object carrying an
    // explicit `refreshTicket: undefined` would otherwise erase the wired one
    // and leave a socket that cannot reconnect.
    const { refreshTicket, ...rest } = options;
    return new RealtimeSttSocket({
      ...rest,
      baseUrl: this.transport.baseUrl,
      session: {
        sessionId: session.sessionId,
        ticket: session.ticket,
        ticketExpiresAt: session.ticketExpiresAt,
        wsUrl: session.wsUrl,
        // TASK-1184 W8 E1 — the served, tenant-governed ack-stall timeout reaches the socket.
        ...(session.reconnectPolicy ? { reconnectPolicy: session.reconnectPolicy } : {}),
      },
      refreshTicket: refreshTicket ?? ((sessionId) => this.refreshTicket(sessionId)),
    });
  }
}
