# PRD coverage, modules 7-10: context, notifications, admin, security

Purpose: point-in-time assessment of the ALaaS product requirements against HOPE (`hope-v2@dev-2.3`), kept as research input for the ALaaS refactor.
> Status: historical. Written 2026-10-26; HOPE has changed since (several gaps listed here were ticketed and closed or reshaped). Treat counts, verdicts and `path:line` evidence as of that date and verify against the code before acting.
Last verified: not re-verified since 2026-10-26.
See also: [README](README.md), [ALaaS integration lessons](../lessons/alaas.md).

## Summary
- Evidence detail for [prd-hope-coverage-2026-10-26](prd-hope-coverage-2026-10-26.md) (coverage-m07-10). Read the parent summary first.


Scope: 69 ACs (US-34..US-49). Read-only assessment. Paths relative to `hope-v2/` unless prefixed.
`APP` = `packages/applications/src/services`. `CCC` = `APP/consultation/context/client-clinical-context.ts`.
`NIC` = `APP/consultation/note-composition/note-input-composer.service.ts`. `SCH` = `packages/database/src/prisma/db_main/seed/07g-arcaai-two-schemas.ts`.

## AC table

| Req ID | Story | Verdict | Conf | Evidence / what's missing |
|---|---|---|---|---|
| US-34-AC1 | US-34 | EMR | M | Selection runs client-side; HOPE accepts whatever the client sends in the `previous_case_notes` kind (SCH:297, no `maxItems`). HOPE renders all notes and does not cap them; the composer budgets tokens instead (CCC:264-268). Fix: add `maxItems` to the kind. |
| US-34-AC2 | US-34 | PARTIAL | M | A settings registry exists (`APP/settings-registry/descriptors/*`, tenant→SYSTEM cascade), but there are no `PRECONSULT_MAX_RECORDS` / `SPLIT_RATIO` keys and nothing applies them. |
| US-34-AC3 | US-34 | EMR | M | No 365-day window filter in HOPE. The renderer only sorts by date (CCC:276). The client must filter its Behive fetch. |
| US-34-AC4 | US-34 | EMR | M | No current-department split in HOPE. Each note has a free-text `department` (CCC:83), which is not used for selection. |
| US-34-AC5 | US-34 | EMR | M | HOPE orders newest-first only (CCC:269-283) and has no fill-from-other-departments logic. |
| US-34-AC6 | US-34 | EMR | L | No dedupe of the client list. `clientCaseNoteRenderings` (CCC:338) only stops the same text being restated as a materialized CASE_NOTE item. |
| US-35-AC1 | US-35 | CLIENT | H | Accordion order and expand state are UI. HOPE has no per-department snapshot object. |
| US-35-AC2 | US-35 | CLIENT | M | Ordering comes from EMR encounter dates the client already holds. |
| US-35-AC3 | US-35 | CLIENT | H | Header data (department, count, latest date) comes from the client's EMR fetch. |
| US-35-AC4 | US-35 | PARTIAL | M | No Snapshot endpoint or store. Option 1: call `POST /agents/:slug/invocations` once per department (`useAgentInvocation`, vox-node `hope.agents.invoke`) with a tenant-authored "department snapshot" agent plus `outputSchema`/PromptTemplate as the clinical template. Option 2: `POST consultations/:id/summary/pre-summary/async` with a `caseNoteIds` subset (`APP/consultation/summary/dto/generate-presummary.request.ts:14`), but that keeps one *latest* pre-summary per consultation and also feeds the note, which breaks D-01. Missing: a snapshot agent and per-department persistence or caching (R-04). |
| US-35-AC5 | US-35 | CLIENT | H | Skeleton UI. Progress is available via agent run events `GET /agents/:slug/runs/:runId/events`. |
| US-36-AC1 | US-36 | CLIENT | H | Toggle UI. |
| US-36-AC2 | US-36 | EMR | M | "Today's case notes" comes from Behive. Re-running is the same mechanism as US-35-AC4. The tenant-local day is available through `consultation.appointmentDay.timeZone` (`APP/settings-registry/descriptors/consultation-appointment-day.descriptors.ts`). |
| US-36-AC3 | US-36 | CLIENT | H | Counts come from client-held EMR data. |
| US-36-AC4 | US-36 | CLIENT | M | The client restores its cached full view, or re-invokes. |
| US-37-AC1 | US-37 | PARTIAL | M | The composer snapshot holds preSummary, background (prior visits, client case notes, `same_day_prequel`), results (vitals and labs) and attachment transcripts (NIC:210-230). Kinds: `vitals` SCH:236, `investigations` SCH:263, `previous_case_notes` SCH:297. Missing: (a) no `imaging` kind; imaging must go in `investigations` or as a document attachment (OCR); (b) the same-day prequel carries the earlier visit's **note**, not its transcript, and an ancestor with no note contributes nothing (`APP/consultation/harness/same-day-prequel.ts:20-23`). Workaround: reuse one consultation (same `externalRef`) and record several encounters, so all transcripts are composed. |
| US-37-AC2 | US-37 | COVERED | M | The composer emits labelled blocks (Today block, HISTORY labelled as earlier records, cited `R<n>`/`A<n>` sources): NIC:602, NIC:646-695. |
| US-37-AC3 | US-37 | PARTIAL | M | `formatTestResultsForPrompt` renders `[flag]` and `(ref …)` when the client sends them (CCC:296-320). HOPE does not work out abnormal values from `refRange` itself; it relies on an EMR-supplied flag. |
| US-37-AC4 | US-37 | COVERED | H | `POST consultations/:id/summary/async` passes the whole snapshot to harness note composition (NIC). SDK: `useArcaSummary().generateSummaryAsync`, vox-node `handle.generateSummary`. |
| US-38-AC1 | US-38 | EMR | H | The client fetches vitals from the Behive vitals endpoint and sends the `vitals` kind at `POST /consultations/open` (SCH:236). HOPE validates and stores it as a context item. |
| US-38-AC2 | US-38 | CLIENT | H | Display only. HOPE's prompt renderer already uses units ("BP … mmHg", "HR … bpm", °C/°F detection) (CCC:154, CCC:219-225). |
| US-38-AC3 | US-38 | COVERED | M | Clinic vitals are a cited result routed to the examination heading (NIC:763, NIC:1113). This depends on the tenant template having an Objective/Physical Exam heading. |
| US-39-AC1 | US-39 | CLIENT | H | Bell UI. |
| US-39-AC2 | US-39 | PARTIAL | M | The `Notification` model has `read` and `targetUserId` (`packages/database/src/prisma/db_main/notification.prisma:1-46`). The only routes are `admin/notifications*`, behind `@CanManage('Notification')` and `@ForbidApiKey()` (`apps/api/src/modules/notification/notification.controller.ts:27`). There is no clinician inbox or unread-count route and no push stream. |
| US-39-AC3 | US-39 | CLIENT | H | Pane toggle. |
| US-39-AC4 | US-39 | CLIENT | H | Chime/pulse. |
| US-40-AC1 | US-40 | COVERED | H | `POST consultations/:id/summary/async` returns a job id immediately. `GET consultations/jobs/:jobId[/stream]`; `useConsultationJob`, `useArcaSummary`. |
| US-40-AC2 | US-40 | COVERED | H | The job runs server-side (queue/harness) and is independent of the client connection. It only stops on an explicit `PATCH consultations/jobs/:jobId/cancel`. |
| US-40-AC3 | US-40 | PARTIAL | M | Completion signals exist: the per-job SSE (`consultations/jobs/:jobId/stream`), the per-consultation lifecycle SSE `GET consultations/:id/events` (note ready = `isNoteReady`; `useConsultationEvents`, vox-node `handle.on('status')`, `hope.jobs.subscribe`), and tenant webhooks on `Consultation` resource events (`webhook.prisma`; `packages/domains/src/enums/sysEventType.enum.ts`). Missing: a per-user notification when a note is ready (the only producer is gate-abandon, `APP/consultation/harness/harness-internal.service.ts:3151`), and a Web Push or per-user stream. ALaaS's broker could fan out from webhooks instead. |
| US-40-AC4 | US-40 | CLIENT | H | The event or notification payload carries `consultationId`. Re-opening is UI. |
| US-41-AC1 | US-41 | PARTIAL | M | `admin/notifications` is a paginated list (admin only). There is no user-scoped feed. |
| US-41-AC2 | US-41 | CLIENT | H | Styling. |
| US-41-AC3 | US-41 | PARTIAL | M | The `read` flag exists, but no clinician-facing filter route. |
| US-41-AC4 | US-41 | PARTIAL | M | Mark-read is only `PATCH admin/notifications/:id`, which needs `manage:Notification`, so a clinician cannot use it. Opening the note is CLIENT (`GET consultations/:id`, `…/summary/latest`). |
| US-42-AC1 | US-42 | CLIENT | H | View gating is UI. Role data comes from `POST /users/me/permission-checks` and `GET /users/:id/roles`. |
| US-42-AC2 | US-42 | CLIENT | M | Mounting admin tools is UI. HOPE gates on the authenticated role, never on a URL parameter (R-01). |
| US-42-AC3 | US-42 | CLIENT | H | Demographics layout. |
| US-42-AC4 | US-42 | COVERED | H | Deny-by-default `UnifiedAuthGuard`; admin controllers use `@CanManage` and `@ForbidApiKey`, giving 403. Covered by the `task-776-route-authz-matrix` e2e. |
| US-43-AC1 | US-43 | PARTIAL | M | Audio upload is linked to a consultation, and so to a patient: `POST consultations/:id/attachments` with kind `audio` (`APP/consultation/attachment/attachment-policy.ts:4`); vox-node `handle.sendAttachment`. Anyone with session-write may do it, not only admins. Admin-only needs a CASL role rule or a broker gate. |
| US-43-AC2 | US-43 | COVERED | H | `ALLOWED_AUDIO_MIMES` includes wav, mpeg/mp3, mp4/x-m4a and more (`apps/api/src/modules/streaming/dto/transcription-job.dto.ts:21-34`); 1 GB hard ceiling. |
| US-43-AC3 | US-43 | CLIENT | H | Control locking is UI. |
| US-43-AC4 | US-43 | CLIENT | M | Mutual exclusion is UI. HOPE does not block an audio attachment while RECORDING (no such check found). |
| US-43-AC5 | US-43 | COVERED | M | Batch STT with diarization (`apps/stt/src/stt/transcription/batch_service.py`). The attachment transcript feeds the note as `A<n>` (NIC:228). `useBatchTranscription`, `POST audio/transcription-jobs/batch`. |
| US-44-AC1 | US-44 | COVERED | H | `POST admin/users/:id/impersonate`: a non-SUPER_ADMIN caller gets 403, and nested impersonation and super-admin targets are refused (`apps/api/src/modules/auth/admin-impersonation.controller.ts:134-178`). |
| US-44-AC2 | US-44 | COVERED | M | The impersonated JWT is the target user, so per-user DNA, templates and preferences resolve as that user. Not re-verified for every per-user store. |
| US-44-AC3 | US-44 | COVERED | M | The HOPE admin console has `ImpersonationBanner` (`apps/admin-console/src/app/(console)/layout.tsx:49`) and `api/auth/revoke-impersonation`. If ALaaS itself runs under an impersonated token, it needs its own banner (CLIENT). |
| US-44-AC4 | US-44 | COVERED | H | `apps/api/src/interceptors/impersonation-audit.interceptor.ts` writes an audit event for every impersonated request with the admin id and the target id. `impersonatedBy` is carried into the audit metaData (`APP/sysEvent/sysEvent.service.ts:166`). |
| US-45-AC1 | US-45 | CLIENT | H | Header icon. |
| US-45-AC2 | US-45 | PARTIAL | M | `POST consultations/:id/feedback` stores an encrypted comment and `mediaIds` (`consultation-feedback.prisma`). It is consultation-scoped clinical feedback: no title or severity, and no tenant-level defect ticket. |
| US-45-AC3 | US-45 | PARTIAL | L | Feedback stamps consultationId, actor, credential class, `clientApp`/`clientSurface`. Browser, OS and console errors would be client-collected. |
| US-45-AC4 | US-45 | GAP | M | No support mailer. `SendContactMessage` enqueues `JobQueue.SendEmail` (`APP/sysEvent/sysEvent.service.ts:319-335`), but no SendEmail processor was found. R-03: emailing PHI is an egress concern. |
| US-45-AC5 | US-45 | CLIENT | H | Toast. |
| US-46-AC1 | US-46 | CLIENT | H | Windows service (NSSM) is outside HOPE. |
| US-46-AC2 | US-46 | CLIENT | H | Same. |
| US-46-AC3 | US-46 | CLIENT | H | Same. |
| US-46-AC4 | US-46 | CLIENT | H | Device re-init is the agent's job. HOPE helps the reconnect: STT WS resume with `{type:'resume', sessionId, lastSeq}` and refresh-ticket. |
| US-47-AC1 | US-47 | GAP | H | No age-based audio purge. The only purges are tenant-deletion bucket purge (`APP/tenant-bucket/retention/tenant-storage-purge.service.ts`) and audit, trajectory and DNA retention. MinIO ILM expiry exists only on `hope-models` (hope-v2-deployment `deployment/k8s/out-of-band/minio-bootstrap.yaml:480`). |
| US-47-AC2 | US-47 | PARTIAL | M | Transcripts and notes are `ContextItem` rows, separate from the `AudioRecording` objects (`consultation.prisma:392`), so an object-level purge would keep them. The job itself does not exist. |
| US-47-AC3 | US-47 | GAP | H | No `audio_purged` / `audio_purged_at` field on `AudioRecording` or `Consultation`. |
| US-47-AC4 | US-47 | CLIENT | M | Player UI. `GET consultations/:id/recording` exposes no purged state, so this depends on AC3. |
| US-47-AC5 | US-47 | PARTIAL | M | Audit-log infrastructure (sys-events to AuditLog) exists, but no purge event (it depends on AC1). |
| US-48-AC1 | US-48 | CLIENT | H | ALaaS frontend rule. Note: HOPE's own UI has 9 files using `dangerouslySetInnerHTML`, which does not affect ALaaS. |
| US-48-AC2 | US-48 | CLIENT | H | DOMPurify in ALaaS. HOPE returns notes as text or JSON. |
| US-48-AC3 | US-48 | CLIENT | M | Client validation. On the server, the HOPE global `ValidationPipe` (whitelist, forbidNonWhitelisted) rejects undeclared or ill-typed fields. |
| US-48-AC4 | US-48 | CLIENT | H | The ALaaS host must set CSP and `frame-ancestors` for Behive. HOPE API sets CSP on its own responses (`apps/api/src/main.ts:307`); the admin console uses `frame-ancestors 'self'` (`apps/admin-console/next.config.ts:46`). |
| US-49-AC1 | US-49 | PARTIAL | H | HEALTHCHECK is present in admin-console, guardrail, harness, nlp, stt, text, tts and vllm. It is missing in `apps/api/Dockerfile`, `infrastructure/docker/{python-base,qdrant-init,vllm}`. k8s probes cover api (hope-v2-deployment `base/api.yaml:159-166`). |
| US-49-AC2 | US-49 | PARTIAL | H | `apps/api/Dockerfile` creates user `api` but has no `USER` directive, and there is no `runAsNonRoot` in `base/api.yaml`, so the gateway runs as root. `infrastructure/docker/vllm` sets `USER root`. Python services run as `hope`. |
| US-49-AC3 | US-49 | PARTIAL | M | Lockfiles are frozen (`pnpm-lock.yaml`; `uv sync --frozen`) and images are digest-pinned. Manifests use ranges (api 88 of 97 deps `^`/`~`; root 29 of 33). |
| US-49-AC4 | US-49 | COVERED | H | 17 per-image Trivy jobs fail on fixable CRITICALs (`--exit-code 1`, `allow_failure: false`, `.gitlab/ci/scan.yml:49-56`), plus gitleaks. |

## Verdict counts
COVERED 13 · PARTIAL 17 · GAP 3 · CLIENT 29 · EMR 7 · N/A 0 (total 69)

## Per-story roll-up

| Story | P | Verdict mix | Platform gap (one line) | Residual ALaaS-client work |
|---|---|---|---|---|
| US-34 | P0 | 5 EMR, 1 PARTIAL | No server-side selection (window, dept split, cap, dedupe) and no settings keys | Behive fetch plus the 365d/4+4/dedupe selection; send as `previous_case_notes` |
| US-35 | P0 | 4 CLIENT, 1 PARTIAL | No per-department Snapshot agent or endpoint or cache | Accordion UI; one agent invocation per department |
| US-36 | P0 | 3 CLIENT, 1 EMR | None beyond US-35 | Toggle, today-filter from EMR, re-invoke |
| US-37 | P0 | 2 COVERED, 2 PARTIAL | No imaging kind; same-day prequel is note-not-transcript; no server-side abnormal flagging | Map labs/imaging into `investigations`/attachments; send EMR flags |
| US-38 | P0 | 1 COVERED, 1 EMR, 1 CLIENT | None | Fetch vitals from EMR and send the `vitals` kind at open; display |
| US-39 | P0 | 3 CLIENT, 1 PARTIAL | No clinician inbox or unread-count API | Bell UI |
| US-40 | P0 | 2 COVERED, 1 PARTIAL, 1 CLIENT | No per-user "note ready" notification or push | Subscribe to job/lifecycle SSE or webhooks; click-through |
| US-41 | P0 | 3 PARTIAL, 1 CLIENT | Notification feed, filter and mark-read are admin-only | Feed UI |
| US-42 | P0 | 1 COVERED, 3 CLIENT | None (server 403 exists) | Role-gated views from permission-checks, not a URL parameter |
| US-43 | P0 | 2 COVERED, 1 PARTIAL, 2 CLIENT | Audio upload not restricted to admins | Upload modal, locking, mutual exclusion |
| US-44 | P0 | 4 COVERED | None | Banner if ALaaS runs impersonated |
| US-45 | P1 | 2 PARTIAL, 1 GAP, 2 CLIENT | No defect-report entity; no outbound mailer | Modal, diagnostics capture |
| US-46 | P1 | 4 CLIENT | n/a | Windows service (NSSM) |
| US-47 | P1 | 2 GAP, 2 PARTIAL, 1 CLIENT | No audio retention purge, purged flag or purge audit | Player compliance banner |
| US-48 | P0 | 4 CLIENT | n/a (HOPE API validates and sets CSP on its own responses) | DOMPurify, CSP, frame-ancestors on the ALaaS host |
| US-49 | P0 | 3 PARTIAL, 1 COVERED | api image runs as root with no HEALTHCHECK; manifest ranges | Same hardening for ALaaS's own images |

## Top gaps (ranked by business impact, with the smallest HOPE change)
1. **Clinician notification hub (US-39/40/41).** Smallest fix: a `users/me/notifications` controller (list, unread count, PATCH read; owner-scoped like personal templates) on the existing `Notification` model. Create a "Case Note Ready" notification for `consultation.doctorId` where the note reaches `isNoteReady`, and add a per-user SSE stream (stream-ticket). Web Push is optional later.
2. **Audio retention purge (US-47).** Smallest fix: a tenant-scoped `audio.retentionDays` descriptor (db-config, default off), a cron service modelled on `tenant-storage-purge.service.ts` that deletes `AudioRecording` objects older than N days, `purgedAt` on `AudioRecording` surfaced by `GET consultations/:id/recording`, and an AuditLog event recording files and bytes.
3. **Pre-consult record selection (US-34).** Smallest fix: settings descriptors `consultation.preconsult.{maxRecords,activeDeptSplitRatio,windowDays}` plus a selector applied when materializing `previous_case_notes` at open (window, dept split, dedupe, cap). Otherwise the documented contract leaves selection to the client.
4. **AI Clinical Snapshot (US-35/36).** Smallest fix: seed a `department-snapshot` agent (a task such as `PRE_SUMMARY` with an outputSchema) and document per-department `POST /agents/:slug/invocations`, plus an optional short-TTL cache keyed (tenant, patient, dept, record hash) to address R-04. Keep it off the note path (D-01).
5. **Same-day collation fidelity (US-37 / US-24).** The prequel injects the earlier visit's note only, and nothing if Visit 1 was never generated. Smallest fix: fall back to the ancestor's full transcript when it has no note, or document "same `externalRef` means multiple encounters in one consultation" as the ALaaS pattern.
6. **Gateway container hardening (US-49).** Add `USER api` and a `HEALTHCHECK` to `apps/api/Dockerfile`, and `securityContext.runAsNonRoot` in `base/api.yaml`.
7. **Imaging and abnormal-lab context (US-37).** Add an `imaging` kind to the scribe schema (or widen `investigations` with a `modality`). Optionally derive `[H]/[L]` from numeric `refRange` when no flag is sent.
8. **Defect reporting (US-45).** Recommendation: keep it ALaaS-side or use a ticketing integration. HOPE has no mailer processor, and emailing PHI conflicts with R-03. If HOPE should host it, add a tenant-level `IssueReport` and route it through the `SendEmail` queue with a real processor.
