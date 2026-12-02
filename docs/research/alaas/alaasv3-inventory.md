# ALaaS v3 codebase inventory (2026-10-26)

Purpose: point-in-time assessment of the ALaaS product requirements against HOPE (`hope-v2@dev-2.3`), kept as research input for the ALaaS refactor.
> Status: historical. Written 2026-10-26; HOPE has changed since (several gaps listed here were ticketed and closed or reshaped). Treat counts, verdicts and `path:line` evidence as of that date and verify against the code before acting.
Last verified: not re-verified since 2026-10-26.
See also: [README](README.md), [ALaaS integration lessons](../lessons/alaas.md).

## Summary
- Evidence detail for [prd-hope-coverage-2026-10-26](prd-hope-coverage-2026-10-26.md) (alaasv3-inventory). Read the parent summary first.

Repo: the ALaaSv3.0 repository, branch `design/web-ui-shadcn-redesign`, 1129 tracked files, 1397 commits. Sibling `ALaaSv3.0-e2e-1066b`, `-e2e-r17` exist (apps/ + a data-masking guide); ignored. Existing deep docs: `docs/01..13*.md` (3.3k lines, incl. 72-item caveat register `docs/12-caveats-and-open-questions.md`) — reuse instead of re-deriving. No libs code (`libs/common/src/migrations` only).
NOTE: root layout differs from brief: no apps `libs` code; the "Windows audio agent" IS here (`apps/mmr_agent`).

## 1. Layout (LOC = non-spec/test source, excl node_modules/dist/build)
| Package | Stack | Purpose | LOC | Tests |
|---|---|---|---|---|
| apps/audio-stream-svc | NestJS 10, TypeORM 0.3.20, Bull/Redis, ws | "Broker": `/ws/consultation` (protocol v4), 92 REST routes, HOPE ports, identity map, Azure/OpenAI batch, Web Push, templates, DNA | 53,977 | 128 spec files, ~1,405 it() (37,242 LOC) |
| apps/web_ui | React 18 + Vite 6, JS/JSX (+ TS shadcn/Tailwind4 redesign layer), served by `vite preview` | EMR-embedded SPA | ~55,262 (components 25.5k, src 11.9k, hooks 7.8k, services 2.8k, utils 2.2k, pages 1.3k) | 114 test files (node --test + Playwright `tests/browser`) |
| apps/mmr_agent | Python FastAPI + sounddevice + Pedalboard, PyInstaller+NSSM+Inno | Windows clinic-PC mic capture + DSP, 1 s WAV chunks over WS :5001 | 1,622 (audio_agent.py 1,076) | none |
| apps/openai-service | NestJS | side svc, only if USE_MICROSERVICES=true (commented out in compose) | 1,310 | 0 |
| apps/azure-transcription-service | NestJS | side svc, same | 1,175 | 0 |
| apps/translation-service | NestJS | side svc, no caller | 1,033 | 0 |
Total ≈ 115k LOC source (+37k broker specs). Biggest files: consultation-broker.service.ts 7,210; useClinicalLogic.js 3,635; protocol.ts 2,914; medical-summaries.service.ts 1,902; department-pre-summary-job.service.ts 1,758; hope-consultation.vox-node.adapter.ts 1,621; hope-realtime.vox-node.adapter.ts 1,085. Broker dirs: consultation 24.7k, medical_summary 5.9k, patient-data 4.8k, hope 3.4k, emr-providers 2.6k, audio 2.2k, queue 2.2k, templates 1.2k, openai 1.2k, web-push 1.1k.

## 2. Data model (Postgres 15, TypeORM, 14 tables; `docs/08-data-model.md`)
Entities (apps/audio-stream-svc/src): patients, encounters, departments, consultants (EMR snapshot); department_pre_summaries + _jobs; generated_summary (note + `transcription` + `translation` + hope_* cols), updated_summary (clinician edits, pending_sync, hope_base_version, sync_conflict), audio_file; consultation_link (session_id,event_id -> HOPE consultation_id); app_notifications; web_push_subscriptions; consultation_reopen_links; medical_summary_templates; doctor_content_dna. Redis: Bull `medical-summary` queue + optional session store.
DUPLICATES HOPE: generated_summary/updated_summary (consultation notes + versions, HOPE is SoR, `medical_summary/entities/generated_summary.entity.ts:14`, `updated_summary.entity.ts:5`) incl. transcript text; medical_summary_templates (HOPE prompt/templates; `medical-summary-template.entity.ts:3`, seeded on boot); doctor_content_dna (HOPE DNA writing style, `doctor-content-dna.entity.ts:3`, hardcoded seeds `doctor-content-dna.seeds.ts:8-16` for 7 consultant ids); app_notifications + web_push_subscriptions + reopen_links (HOPE has no equivalent clinician push — ALaaS-only); department_pre_summaries (HOPE pre-summary agent output); consultation_link is the legit bridge; audio_file (recordings, local disk `recordings_web/`) — HOPE owns recording. Users: no users table; identity via JSON map `ALAAS_HOPE_MAPPING` (`consultation/identity-mapping.service.ts:6`) consultant id->HOPE username, dept id->HOPE dept UUID. No migration runner (9 hand-run SQL, `synchronize` in dev only).

## 3. HOPE integration
- Deps: broker only — `@arcaai/vox-node` 5.0.1 (`audio-stream-svc/package.json:30`), `@arcaai/vox-codegen` 5.0.1 (`:84`, script `hope:codegen[:check]`). web_ui has ZERO @arcaai deps (talks only to broker WS/REST) — plan goal already met.
- Ports: `HopeRealtimePort` (`consultation/hope-realtime.port.ts`, impl `hope-realtime.vox-node.adapter.ts`, 1,085 loc) and `HopeConsultationPort` (`hope-consultation.port.ts`, impl `.vox-node.adapter.ts`, 1,621) + `hope-consultation.vox-node4.shim.ts`; `HopeService` (`hope/hope.service.ts:36`) one shared HopeClient; single service-account credential (`hope/service-account-token.ts:22`).
- SDK calls found: hope.stt.{createStreamSession,socket,refreshTicket,closeStreamSession}; hope.consultations.{open,get,close,updateLanguage,waitForFinalNote,summaries.{latest,update,approve},streams.harnessProgress,workflows}; hope.agents.{list,invokeAndStream}; hope.workflows.{schema,reviews.decide}; hope.tenants.contextSchema; hope.admin.user.fetchAll, admin.workflowDefinition.fetchAll, admin.dnaWritingStyle.{generateForDoctor,getJobStatus}. Raw fetch to `/api/v1/${path}` in both adapters (`hope-realtime.vox-node.adapter.ts:1030`, `hope-consultation.vox-node.adapter.ts:1056`) — SDK gaps/bypass.
- Still done itself: (a) batch path — Azure Speech STT in-process (`openai/azure-speech.service.ts`) + Azure Blob; (b) `CASE_NOTE_PROVIDER=openai` direct OpenAI/Azure OpenAI note + pre-summary (`common/case-note-provider.ts:13`, `openai/openai.service.ts`); (c) side microservices via USE_MICROSERVICES; (d) own Bull queue `queue/medical-summary.processor.ts`, `queue/consultation-workflow-run.ts`; (e) in-process pre-summary job loop (`patient-data/department-pre-summary-job.service.ts:516`); (f) own recording spool (`consultation/recording-spool.ts`), session store (+ Redis variant), stt-lane, signed-earlier-notes; (g) own notifier/Web Push; (h) auto-approves HOPE review gates (`consultation-broker.service.ts:270,324,5335`); (i) own clinician auth = shared `authkey` guard (`auth/guards/app-auth.guard.ts:26-37`).

## 4. EMR integration
- Launch (query string): `?openTab=recording|consultation&sessionId&eventId&patientId` | `reopen` | `view` | `summary(sessionId,eventId)` — `web_ui/src/routeModel.js:6-31`. Role/debug via `role=admin` / `?debug=1` (`web_ui/src/supportTools.js:4-8`).
- Browser calls EMR directly: `POST ${EXTERNAL_API_URL}/api/Encounter/GetCurrentEncounter` (`web_ui/services/fetchPatientData.js:131`); `POST .../api/casenote/post` in THREE copies (`hooks/useConsultationWorkspace.js:676`, `components/RichTextEditor.jsx:693`, `components/SummaryVersions.jsx:143`). Bearer = `VITE_EMR_BEARER_TOKEN` compiled into bundle (`src/constants.js:25`). Broker has `emr-providers` (FHIR + CUSTOM, `emr.controller.ts`, 2.6k loc; `POST emr/case-note` unused by UI).
- postMessage to parent with target `"*"`: `services/audioService.js:41,111,240,428,605`; `hooks/useClinicalLogic.js:227,497`; `hooks/useAudioUpload.js:90,244` (upload start/end for EMR). Iframe or window.open embed. Hardcoded dept id->name map `src/constants.js:27+` and name->HOPE code (`GEN` fallback) `hooks/consultationStartContext.js:30-45`.

## 5. Audio agent
Yes, in-repo: `apps/mmr_agent/src/audio_agent.py` (sounddevice, multi-mic) + `dsp_processor.py` (Pedalboard: HPF/LPF/NoiseGate/Compressor/Limiter), self-issued JWT (`auth.py`, in-memory `admin` user w/ default password `auth.py:40-46,55`), HTTP/WS :5001 no TLS, `/static` mount unauthenticated (`audio_agent.py:160-162`), Windows EXE+NSSM+Inno installers committed (`mmr_agent/src/dist/*.exe`). Browser does NOT capture mic; web_ui relays agent WAV frames (`components/MultiMicAudioPlayer.jsx:525`, JWT in WS query) to broker. Limiter name shadowed bug (C-60 in docs/12). No tests.

## 6. Quality signals
- Tests: broker 128 spec / ~1,405 cases; web_ui 114 files; mmr_agent 0; side services 0; no web_ui lint (per history).
- TODO/FIXME/HACK: 1 total (web_ui/components) — notes live as long comments/task ids instead.
- God files: `consultation-broker.service.ts` 7,210 loc; `useClinicalLogic.js` 3,635 loc (74 useState per docs/04).
- Dead/dup: `web_ui` root `App.js`/`App.jsx`, `index.js/jsx` twins, `refactor.js`, `extract_logic.js`, `find_lines.js`, `apply_hooks_refactor.js`; 4 CSVs of recording summaries with patient ids tracked (`web_ui/recording_summaries*.csv`); `web_ui/dist/` and `mmr_agent` exes tracked; `localhost.key/.crt` tracked (`audio-stream-svc/`); `.env.example` with credential-looking Azure keys; two note paths (HOPE vs legacy/openai); three EMR POST copies.
- Security: a review of ALaaSv3 found several authentication, secret-handling and PHI-logging weaknesses; the detailed list is kept outside this repository.
- Hardcoding: EMR/CORS hostnames (`web_ui/src/emrBaseUrl.js:11`, `audio-stream-svc/src/main.ts:34-55`, `config/cors.ts:2-11`), report_issue recipients (`audio/services/email.service.ts:58`).

## 7. Feature -> PRD module map
| PRD module | Status | Where / note |
|---|---|---|
| 1 EMR launch | implemented-own (insecure) | query-string launch, no signed token; direct EMR calls from browser |
| 2 Audio/DSP | implemented-own | mmr_agent Windows + Pedalboard; no browser capture; not in HOPE |
| 3 Recording lifecycle | via-HOPE (+own wrapper) | start/pause/stop via HopeConsultationPort/vox-node; own session store, spool, reopen links, 7k-line broker |
| 4 STT | via-HOPE (realtime) + implemented-own (batch Azure) | hope.stt.socket; Azure Speech batch fallback |
| 5 Note gen | via-HOPE default; own OpenAI path optional | workflows/agents + summaries.*; local templates still seeded; auto-approve gates |
| 6 Style DNA | partial: via-HOPE (`dna-writing-style.service.ts:95`) + own `doctor_content_dna` table & seeds | duplicate |
| 7 Pre-consult context | via-HOPE (agent `case-notes-pre-summary`) + own jobs table/loop + EMR snapshot tables | duplicate |
| 8 Notifications | implemented-own | app_notifications, Web Push/VAPID, reopen links |
| 9 Admin/upload/impersonation | partial: upload implemented-own (audio upload, Azure batch); admin = `role=admin` URL flag; impersonation missing | |
| 10 Defects/security | missing/open: 4 Critical + 10 High in docs/12 | |
