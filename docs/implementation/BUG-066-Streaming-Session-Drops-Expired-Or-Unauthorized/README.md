# BUG-066: Streaming session abruptly ends with "Live session expired or unauthorized" after about a minute

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/66 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | High. A live session dies mid-consultation and the clinician must start a new one; audio captured after the drop is lost |
| Related | BUG-036 (close stream session 404), BUG-042 (stale STREAMING jobs; a dropped session can strand its job row), TASK-985 (realtime review, reconnect/resume), TASK-754 (WS session ownership), TASK-450 (stream ticket tenant binding), TASK-456 (finalize reaper), TASK-467 (WS control-frame classification) |

## Requirement Analysis
Reported steps: Admin Console, Playground > Live Transcription > **Streaming session**; Transcription agent = **Tenant default**; Language = **English**; start the session and stream live microphone audio for about one minute. Environment: Windows 11, web client. Reproducibility: "intermittent to frequent" (not deterministic).

Expected: an uninterrupted WebSocket for the whole consultation, with the session token refreshed automatically without dropping the stream. Actual: error card "Session error: Live session expired or unauthorized — reconnect mints a fresh ticket; if it keeps failing, start a new session."; header shows `Live transcript · WS ?sessionId&ticket [Closed]`, footer "Session closed".

Screenshot: https://github.com/user-attachments/assets/75afc1df-aa2e-4f08-994b-9d9bdeaf8d3c

Comments on the issue: none at the time of reading. No session id, timestamp or tenant is given, so server logs cannot yet be correlated.

## Current State Evaluation
- The error string is a constant, not a diagnosis. `GENERIC_AUTH_COPY` (`apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts:60`) is set in two places: when the initial `client.connect` rejects (`:456-466`, handshake failure) AND when reconnection is exhausted (`client.onReconnectFailed`, `:420-434`). The reconnect client is configured with `maxAttempts: 5`, base delay 1 s, max 15 s (`:373-378`). So ANY cause of a drop that the client cannot recover from within ~5 attempts (network blip, laptop sleep, gateway restart, session reaped, ticket refresh failing) ends as this same "expired or unauthorized" card. The wording is therefore misleading for non-auth causes. The gateway's handshake failures are also deliberately one code, 4401, with no cause (`apps/api/src/modules/streaming/stt-ws.gateway.ts:55-74`).
- Reconnect mints a fresh ticket through `refreshTicket` -> `refreshStreamTicket(sessionId)` (`use-live-stt-session.ts:379-383`; `api/client.ts:30-32`, `POST .../stream/session/:id/refresh-ticket`). Tickets are single-use with a 30 s TTL (`apps/api/src/modules/auth/stream-ticket.service.ts:11`, `:25`, `:87`). The refresh route is tenant-owned and returns 404 on a closed session (`apps/api/src/common/tenant-owned-resource.decorator.ts:61`), so a refresh after the session was reaped fails and the client cannot reconnect.
- The gateway keeps a transient-drop session for a resume grace window and then finalizes it (`stt-ws.gateway.ts:197-208`, `WS_RESUME_GRACE_MS`, governed by `sttStreaming.resumeGraceMs`). It also pings live sockets and terminates ones that miss pongs (TASK-985 M-47, `stt-ws.gateway.ts:654-705`); a socket terminated this way goes into the grace window and "can reconnect onto the same session". STT has its own idle reaper (300 s per the comment at `:661`).
- Supersede path: a resume by the session's owner on another socket closes the old one with 4409 (`stt-ws.gateway.ts:75`, `:94`). If the client reconnect logic or two browser tabs fight over one session, the loser sees a closed socket. Unverified for this report.
- Not yet known: the actual first close code and reason on the reporter's socket. The client collapses them (`onDisconnect` only sets status `reconnecting`, `use-live-stt-session.ts:396-400`; the close code is not surfaced).
- A one-minute interval is suggestive but not proven: it is longer than the 30 s ticket TTL (so a reconnect always needs a refreshed ticket), and shorter than the 300 s STT idle reaper.

## Root Cause
Unproven. The reported failure is the terminal state after reconnect attempts are exhausted; the originating disconnect is unknown. Ranked hypotheses:
1. A socket drop (network, proxy idle timeout, or gateway keepalive termination) followed by a failed reconnect because the ticket refresh or handshake is refused (session already finalized or reaped, ownership/tenant claim mismatch, or the 30 s ticket expiring before the reconnect connects). Confidence: medium that it is in this family.
2. The browser or an intermediary (the Cloudflare tunnel in front of the gateway, see rule 09) closing an idle or long-lived WebSocket at about a minute. Confidence: low; unverified, needs the close code and Loki lines for the gateway.
3. Genuine auth expiry of the user JWT (about a minute is too short for the normal token TTL, so unlikely). Confidence: low.

## Implementation Plan
Step 0 (diagnosis, before code): ask the reporter for the time of failure and tenant, then read the gateway logs for that window (`stt-ws.gateway.ts` close reasons, resume grace expiry, supersede) via Loki, and check the STT session state. Do not mutate the cluster.

TDD tests first (apps/admin-console, vitest; `use-live-stt-session.test.tsx` already covers handshake and reconnect-exhausted cases at `:308`, `:431`, `:484`):
1. Reconnect exhausted after a non-auth close (simulate close code 1006): the error copy is the NETWORK copy ("Connection lost"), not "expired or unauthorized". Fails today.
2. Reconnect where `refreshTicket` resolves and the new socket opens within the grace window: status returns to `streaming`, finals continue, no error card (regression guard for the happy path).
3. Close code 4401 on reconnect keeps the auth copy.
4. Surface the last close code in the error state (for support).

Backend tests (apps/api) only if step 0 shows a gateway defect, for example: a socket terminated by keepalive resumes onto the same session inside the grace window with a refreshed ticket.

File order:
1. `apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts` (distinguish causes; expose last close code).
2. Gateway or ticket changes only if step 0 requires them (`apps/api/src/modules/streaming/stt-ws.gateway.ts`).

Verification: `pnpm --filter @arcaai/admin-console test`, lint, then a live 5 minute English session with the tenant default agent, plus a deliberate network drop of 10 s to exercise resume.

## Risks / Open Questions (owner)
- Is this the same family as BUG-036 / BUG-042 (sessions removed by STT or the gateway while the client still thinks they are live)? A dropped session also leaves a STREAMING `TranscriptionJob` row until a sweeper exists (BUG-042).
- OD-1: should the client auto-start a replacement session after exhausted reconnects (data continuity) or keep the explicit "start a new session" step?
- Tickets are 30 s single-use; if the refresh round trip plus connect exceeds that on a slow link, reconnect fails. Is 30 s enough for Windows laptops on poor networks?
- Reproducibility is intermittent; need the reporter's network and browser, and whether other testers hit it.

## Implementation Summary
Not started.

## Change History

- 2026-10-30: created from GitHub issue #66 (read-only investigation).
