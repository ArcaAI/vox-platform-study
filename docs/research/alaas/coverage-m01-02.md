# PRD coverage, modules 1-2: EMR launch, audio hardware and DSP

Purpose: point-in-time assessment of the ALaaS product requirements against HOPE (`hope-v2@dev-2.3`), kept as research input for the ALaaS refactor.
> Status: historical. Written 2026-10-26; HOPE has changed since (several gaps listed here were ticketed and closed or reshaped). Treat counts, verdicts and `path:line` evidence as of that date and verify against the code before acting.
Last verified: not re-verified since 2026-10-26.
See also: [README](README.md), [ALaaS integration lessons](../lessons/alaas.md).

## Summary
- Evidence detail for [prd-hope-coverage-2026-10-26](prd-hope-coverage-2026-10-26.md) (coverage-m01-02). Read the parent summary first.


HOPE = `hope-v2` @ `dev-2.3`, read 2026-10-26. 43 ACs (M1 = 26, M2 = 17).
Cross-cutting finding used below (**X-1**): `GET consultations` (list), `GET consultations/patient/:patientId/history`,
`GET consultations/:id/summary/:contextItemId/versions`, `…/context/:contextId/versions`, `…/summary/:id/tags` and
`…/diff` declare **no `svcScopes`** in `apps/api/route-manifest.json`. Machine callers are deny-by-default
(`05-nestjs-api.md` §API Test Standard), so the ALaaS broker's HOPE **service account** (the TASK-933 integration
path) cannot reach them. `list` also scopes to `this.getDoctorId()` = the JWT user (`apps/api/src/modules/consultation/consultation.controller.ts:396,860-867`),
and a service account is never on CLS `user`. vox-node exposes no list, history-by-patient or versions method
(`packages/vox-node/src/resources/consultations.ts`, `consultation-summaries.ts`).

## AC table

| Req ID | Story | Verdict | Conf | Evidence / what's missing |
|---|---|---|---|---|
| US-01-AC1 | US-01 | EMR | H | The mic icon goes in the Behive case-note header. Behive does this. HOPE has no part in it. |
| US-01-AC2 | US-01 | CLIENT | H | The modal opens over the chart (iframe/modal). This is client and EMR work. HOPE supplies `hope.consultations.open()` (`packages/vox-node/src/resources/consultations.ts`) and `useConsultation` (`packages/agentic-sdk-v2/src/hooks/useConsultation.ts`). |
| US-01-AC3 | US-01 | CLIENT | M | The banner reads the launch query params. HOPE stores `patientId` as an opaque string only: there is no Patient model and no demographics columns. A tenant can declare a `patient` STRUCTURED kind in `ConsultationContextSchema` and send it as `context` at open. It is then persisted as a PRE context item (`packages/applications/src/services/consultation/consultation/dto/open-consultation.request.ts:190-259`). `Encounter ID` maps to the `externalRef` marker, which is the open key. |
| US-01-AC4 | US-01 | CLIENT | H | Logo and branding. |
| US-01-AC5 | US-01 | CLIENT | H | Theming. |
| US-01-AC6 | US-01 | CLIENT | H | Layout. |
| US-01-AC7 | US-01 | PARTIAL | M | HOPE has tenant RBAC (CASL; roles SUPER_ADMIN / TENANT_ADMIN / clinician) and enforces it server-side. ALaaS gates on a `role=admin` URL param (R-01), which is not a control. Through the service-account broker, HOPE does not tell ALaaS whether the named clinician is an admin. ALaaS would have to query `hope.admin.*` users/roles. No business-plane "my roles" check exists for a machine caller acting for a clinician. |
| US-02-AC1 | US-02 | EMR | H | Behive places the button. |
| US-02-AC2 | US-02 | PARTIAL | M | The data exists: `GET consultations?patientId=` (`consultation.controller.ts:853-867`) and `GET consultations/patient/:patientId/history` (consent-gated, `:870-883`). Browser SDK: `useArca().listConsultations` (`hooks/useArca.ts:521`). Missing: X-1 (no svc scope, no vox-node method, and list is pinned to the JWT user, not to a named `clinicianUserId`). |
| US-02-AC3 | US-02 | PARTIAL | M | `ConsultationResponse` carries `appointmentDate`, `department`, `visitType`, `status`/`processing` and `encounters` (duration derivable) (`packages/applications/src/services/consultation/consultation/dto/consultation.response.ts:129-293`). There is no server-side `sort` param, so sorting is client-side over a page. There is no "Saved to EMR / Isolated" note status. |
| US-02-AC4 | US-02 | PARTIAL | M | The only filter is `patientId` (plus `page`/`limit`). Date range, department and status filters are missing, as are matching query params on the list. |
| US-02-AC5 | US-02 | GAP | M | There is no search across a patient's notes, chief complaints or diagnoses. It is feasible client-side only after fetching every summary. Not found: a consultation full-text or keyword search route. |
| US-02-AC6 | US-02 | CLIENT | H | An empty page (`items: []`) drives the empty-state message. |
| US-03-AC1 | US-03 | CLIENT | H | The drawer UI. Data: `GET consultations/:id/summary/:contextItemId/versions`; browser `useArcaSummary` (`hooks/useArcaSummary.ts:284-344`, endpoint `core/constants.ts:252`). This route is subject to X-1. |
| US-03-AC2 | US-03 | PARTIAL | M | Ordering is already newest first: `ContextItemVersionRepository.getVersionHistory` sorts `versionNumber desc` (`packages/domains/src/repositories/generated/core/ContextItemVersionRepository.ts`). The service-account path is blocked by X-1. |
| US-03-AC3 | US-03 | COVERED | M | Each `PATCH consultations/:id/summary/:summaryId` (svc `svc:consultation:report:write`; vox-node `summaries.update`, `consultation-summaries.ts:125`) writes a new `ContextItemVersion` row. Version rows are append-only, and the approve snapshot locks content (`consultation-approval.service.ts`). |
| US-03-AC4 | US-03 | PARTIAL | M | `ContextItemVersionResponse` has `createdAt`, `changedBy`, `changeSource` and `changeReason` (`packages/applications/src/services/consultation/context/dto/context-item.response.ts`). Missing: an EMR synchronization status per revision. The nearest hook is the summary `tags` route (also X-1) or `metadata`. |
| US-03-AC5 | US-03 | PARTIAL | M | Each version carries the full `content`, and `…/versions/:n` is available. Blocked for the service account by X-1. |
| US-04-AC1 | US-04 | CLIENT | H | Framing headers belong to the host that serves the ALaaS page, not to HOPE. HOPE's gateway sends `X-Frame-Options: DENY` on its own API (`apps/api/src/main.ts:301`). HOPE has a per-tenant origin allow-list (`TenantAllowedOrigin`, `admin/allowed-origins`, `apps/api/src/modules/tenant-allowed-origin/tenant-allowed-origin.controller.ts:68`; `OriginRegistryService`) that ALaaS could use as its `frame-ancestors` source. Note: frame-ancestors makes the browser refuse the frame. It does not return "HTTP 403". |
| US-04-AC2 | US-04 | CLIENT | H | `postMessage` origin validation runs in the browser. |
| US-04-AC3 | US-04 | COVERED | H | REST is deny-by-default (`UnifiedAuthGuard`: JWT / API key / service account). The STT WebSocket requires a single-use stream ticket plus an origin-registry check before the handshake (`apps/api/src/modules/streaming/stt-ws.gateway.ts:861-948`). The SDKs mint tickets (`SttWebSocketClient`, vox-node `RealtimeSttSocket`). Note: the WS uses a ticket, not a bearer in the URL. |
| US-04-AC4 | US-04 | CLIENT | H | postMessage warnings are client-side. The HOPE-side analogue already exists: refused CORS origins are logged at `warn` with dedup (`apps/api/src/cors.config.ts:247-338`), and so are WS origin rejections. |
| US-05-AC1 | US-05 | CLIENT | H | Standalone tab parity is a client concern. The SDK is not tied to a modal. |
| US-05-AC2 | US-05 | CLIENT | M | In the browser path, capture runs in an AudioWorklet (`packages/stt/src/worklets/stt-capture.worklet.ts:53`), which is not timer-throttled in background tabs. In the D-10 agent path it is the Windows service. No `visibilitychange` handling was found in the SDK. |
| US-05-AC3 | US-05 | PARTIAL | M | Reconnect plus a `{type:'resume', sessionId, lastSeq}` handshake exists (`packages/agentic-sdk-v2/src/core/SttWebSocketClient.ts:268-304`; server resume in `stt-ws.gateway.ts`). Not proven: zero packet loss under background throttling. No background or visibility test was found. |
| US-05-AC4 | US-05 | CLIENT | H | Tab title. The state comes from `useConsultation` / lifecycle SSE `GET consultations/:id/events`. |
| US-06-AC1 | US-06 | CLIENT | H | The admin-only pane. Same R-01 caveat: HOPE RBAC is the real control, but device mappings are local. |
| US-06-AC2 | US-06 | CLIENT | H | Windows Core Audio enumeration in the agent. Browser path: `useArcaDevices` (labels after permission, `devicechange`, durable `(label, groupId)` re-resolution) at `packages/agentic-sdk-v2/src/hooks/useArcaDevices.ts:1-137`. |
| US-06-AC3 | US-06 | GAP | H | HOPE has no per-input speaker-role concept. Multiple devices (`deviceId` + `secondaryDeviceId` + `additionalDeviceIds`, `hooks/useArcaAudio.ts:121-129`) are summed by `AudioMixer` into one stream (`packages/room/src/core/AudioMixer.ts`). Diarization labels speakers by embedding against ENROLLED voice profiles (`apps/stt/src/stt/diarization/preseed.py`), not by channel. |
| US-06-AC4 | US-06 | GAP | H | The STT uplink is always ONE mono PCM16 stream. `channel_count` is "a metadata signal, not a PCM channel count" (`apps/stt/src/stt/streaming/api/schemas.py:109-117`). There is no multi-channel ingest and no channel-to-speaker routing, so channel-separated diarization is impossible today. |
| US-06-AC5 | US-06 | CLIENT | H | Mappings live on the local agent. If they moved server-side, HOPE RBAC would cover them. |
| US-07-AC1 | US-07 | CLIENT | H | Admin DSP panel. |
| US-07-AC2 | US-07 | CLIENT | H | Classic DSP (gate, gain, compressor, limiter, EQ) runs in the Windows agent. HOPE does the server-side equivalents per ASR agent: `audioFrontEnd.{vad, denoise(off/low/medium/high), normalize, resample}` (`apps/stt/src/stt/pipeline/spec.py:345-377`). It has no gate, compressor, limiter or EQ, and none is configurable per workstation. |
| US-07-AC3 | US-07 | CLIENT | H | Live coefficient update in the local DSP. |
| US-07-AC4 | US-07 | CLIENT | H | Bypass audition in the local DSP. |
| US-08-AC1 | US-08 | CLIENT | H | Button UI. |
| US-08-AC2 | US-08 | CLIENT | H | `dspsettings.json` on the local machine through the `/update_dsp` localhost agent API. |
| US-08-AC3 | US-08 | CLIENT | H | Local persistence. The HOPE alternative is per-user `PATCH users/me/settings/:ns/:key` (`useUserSettings`) or tenant `tenant-frontend-config`, but HOPE has no workstation identity. |
| US-08-AC4 | US-08 | CLIENT | H | Machine-wide default. Same note as AC3. |
| US-09-AC1 | US-09 | CLIENT | H | 250 ms halt in the agent. Browser path: `useArcaAudio` listens for track `ended` and raises `audioError` (`hooks/useArcaAudio.ts:250-278`). It does not stop or pause. |
| US-09-AC2 | US-09 | PARTIAL | H | `POST consultations/:id/pause` exists with the `PAUSED` state plus a lifecycle SSE frame (`consultation-lifecycle.service.ts`; `useConsultation().pause`, `hooks/useConsultation.ts:115`). Device loss does NOT auto-pause: the client or agent must call pause. There is also a 5 s silent-uplink watchdog (`useArcaAudio.ts:84-88`). |
| US-09-AC3 | US-09 | CLIENT | H | Toast. Trigger: `audioError` or an agent event. |
| US-09-AC4 | US-09 | CLIENT | H | Device re-acquire comes from `useArcaDevices` (`devicechange`, `resolveDeviceId`). Resume is `start` on PAUSED (`consultation-lifecycle.service.ts:119-168`). |

## Per-story roll-up

| Story | P | Verdict mix | Platform gap (one line) | Residual ALaaS-client work |
|---|---|---|---|---|
| US-01 | P0 | 1 EMR, 5 CLIENT, 1 PARTIAL | No demographics model (use context schema). No admin-role answer for the svc-account path. | Modal, banner, logo, themes, role gate |
| US-02 | P0 | 1 EMR, 1 CLIENT, 3 PARTIAL, 1 GAP | List/history not reachable by service account. No date/department/status filters, no sort, no search, no EMR-status field. | Table, sorting, filters, empty state |
| US-03 | P0 | 1 CLIENT, 1 COVERED, 3 PARTIAL | Versions route not reachable by svc account. No EMR-sync status per revision. | Drawer, cards, SOAP rendering |
| US-04 | P1 | 1 COVERED, 3 CLIENT | None blocking. The origin registry could feed frame-ancestors. | CSP/XFO on the ALaaS host, postMessage origin checks, warn logs |
| US-05 | P1 | 3 CLIENT, 1 PARTIAL | Background-tab zero-loss not proven (resume exists). | Standalone route, `[REC]` title |
| US-06 | P0 | 3 CLIENT, 2 GAP | Mono-only uplink. No channel-to-speaker-role diarization. | Agent enumeration, admin pane |
| US-07 | P0 | 4 CLIENT | None (local DSP). Server denoise/VAD exists per ASR agent. | Whole DSP engine and UI |
| US-08 | P0 | 4 CLIENT | None (local file). Optional: workstation-scoped config store. | `/update_dsp`, `dspsettings.json` |
| US-09 | P1 | 3 CLIENT, 1 PARTIAL | No auto-pause on device loss (client must call `pause`). | Detection ≤ 250 ms, toast, resume UI |

Totals: COVERED 2 · PARTIAL 9 · GAP 3 · CLIENT 27 · EMR 2 · N/A 0 (= 43).

## Top gaps (ranked by business impact)

1. **Dual-channel, role-labelled diarization (US-06-AC3/AC4, P0).** HOPE ingests one mono stream, and diarization is by enrolled voice embedding. Smallest change: accept a 2-channel PCM uplink (or two bound STT sub-sessions per consultation) carrying a `channelRoles: {0:'DOCTOR', 1:'PATIENT'}` field on the stream-session body, and stamp `speaker` from the channel instead of from embeddings. This touches `apps/stt` streaming plus the `ResolvedAsrSpec`/session DTO.
2. **View AI Data / version history not reachable by the service-account broker (X-1; US-02, US-03, P0).** Smallest change: add `@RequiredSvcScopes('svc:consultation:session:read')` to `list`, `patient/:patientId/history`, `summary/:id/versions[/:n]`, `context/:id/versions`, and `summary/:id/tags`. Let `list` accept `clinicianUserId` for machine callers, as `open` does. Add `hope.consultations.list()` and `summaries.versions()` to vox-node.
3. **No list filtering, sorting or search (US-02-AC3/4/5).** Smallest change: add optional `from`, `to`, `departmentId`, `status`, `visitType`, `sort`, `q` query params to `GET consultations` (`q` = ILIKE over the latest summary text). Alternatively, ALaaS sorts and filters client-side over a fully paged result.
4. **No EMR sync status (US-02-AC3 note status, US-03-AC4).** Smallest change: a convention-level summary tag (`emr:committed` with timestamp), or an `externalSync {target, at, ref}` field on `ContextItemVersion.metadata`, written by ALaaS after "Save to EMR".
5. **Device loss does not drive the lifecycle (US-09-AC2).** Smallest change: an opt-in `autoPauseOnSourceLoss` in `useArcaAudio` that calls `pause` on track `ended`. For the agent path, ALaaS calls `pause` itself, which already works.
6. **Admin-role check for the svc-account path (US-01-AC7, US-06-AC5).** Smallest change: return the named clinician's tenant roles on the open/attach response, or add a business-plane `GET users/:id/roles` with a svc scope.
7. **Background-tab streaming integrity unproven (US-05-AC3).** Smallest change: add a Playwright test with a hidden tab and a `visibilitychange`-aware keepalive in `SttWebSocketClient`. Low priority if D-10 resolves to the Windows agent.
8. **Demographics are not first-class (US-01-AC3).** Smallest change: none needed. Declare a `patient` kind in the tenant's context schema and send it at open.

## PRD claims that conflict with HOPE
- US-04-AC1: "blocked with HTTP 403" — `frame-ancestors`/XFO make the browser refuse the frame. No 403 is returned, and HOPE's API is not the framed page.
- US-04-AC3: "Bearer token on every WebSocket request" — HOPE WS auth is a single-use ticket plus an origin check. No bearer travels on the socket.
- US-06-AC4 / doc 03 "dual-channel PCM to STT diarization": HOPE STT is a mono uplink with embedding diarization, and `channel_count` is metadata only.
- US-09-AC2 "state machine transitions to PAUSED": HOPE's PAUSED is a server lifecycle state entered only by an explicit `POST …/pause` (or a guardrail hold or stale-recording sweep), never by device loss.
- Doc 09 endpoints `GET /api/v1/sessions/patient/:patientId/doctor/:consultantId` and `GET /api/v1/summaries/session/:sessionId/versions`. The HOPE equivalents are `GET consultations?patientId=` (doctor = caller) and `GET consultations/:id/summary/:contextItemId/versions`. Versions are per summary item, not per session.
- Doc 04 recording lock (US-14, outside this group but in its focus area): HOPE has no per-encounter single-writer lock. `start` on RECORDING is idempotent, and a newer STT binding supersedes older ones (`consultation-lifecycle.service.ts:162-163, 749+`). That is last-writer-wins, not "secondary tab disabled".
- The 20 Hz dBFS meter (US-11, related): the SDK meter is 0–100 RMS×250 at 10 Hz (`useArcaAudio.ts:82`, `AudioMixer.ts` `rmsToLevel`), not dBFS.
