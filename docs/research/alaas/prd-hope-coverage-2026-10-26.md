# ALaaS PRD v3.1.0 coverage on HOPE (2026-10-26)

Purpose: point-in-time assessment of the ALaaS product requirements against HOPE (`hope-v2@dev-2.3`), kept as research input for the ALaaS refactor.
> Status: historical. Written 2026-10-26; HOPE has changed since (several gaps listed here were ticketed and closed or reshaped). Treat counts, verdicts and `path:line` evidence as of that date and verify against the code before acting.
Last verified: not re-verified since 2026-10-26.
See also: [README](README.md), [ALaaS integration lessons](../lessons/alaas.md).

## Summary
- ALaaS PRD v3.1.0 has 49 stories and 228 acceptance criteria (ACs). 103 of them (45%) are platform work; HOPE (dev-2.3) + `@arcaai/vox` / `@arcaai/vox-node` cover 125 outright or partly. The other 103 are ALaaS-client (92) or Behive-EMR (11) concerns.
- Of the 125 platform-relevant ACs: 48 COVERED (38%), 64 PARTIAL (51%), 13 GAP (10%). The core loop (launch → record → ml-en STT → async English note → same-day → DNA → approve) runs on HOPE today.
- The P0 blockers for a thin ALaaS are 6 platform changes: doctor/patient speaker roles (dual mic), a manual summary-trigger mode, 4-tier visit-typed templates, service-account access to list/history/versions, a clinician notification inbox, and an exclusive capture lock.
- ALaaSv3 (~115k LOC) duplicates HOPE in 10 of 14 tables, keeps its own Azure/OpenAI paths, and has 4 Critical / 10 High security findings. The refactor target is web_ui + a thin vox-node BFF (EMR adapter, launch auth, notification fan-out).
- Next step: product owner rules on the 9 PRD-vs-HOPE conflicts (§5), then ticket the §4 platform gaps in HOPE.

## Details

Full document set: the ALaaSDocs repository (`hope-coverage-assessment/`) (README, 01–09, coverage.csv).
Per-AC evidence (file:line per row) also lives in this folder:
`coverage-m01-02.md`, `coverage-m03-04.md`, `coverage-m05-06.md`, `coverage-m07-10.md`, `alaasv3-inventory.md`.
PRD source: the ALaaSDocs repository (`docs/technical/`) (rtm.csv = the 228 ACs).

### 1. Verdict counts per module
| Module | ACs | COVERED | PARTIAL | GAP | CLIENT | EMR |
|---|---|---|---|---|---|---|
| 1 EMR launch / 2 Audio & DSP | 43 | 2 | 9 | 3 | 27 | 2 |
| 3 Recording lifecycle / 4 STT | 57 | 14 | 15 | 3 | 25 | 0 |
| 5 Note generation / 6 Style DNA | 59 | 19 | 23 | 4 | 11 | 2 |
| 7 Context / 8 Notifications / 9 Admin / 10 Security | 69 | 13 | 17 | 3 | 29 | 7 |
| **Total** | **228** | **48** | **64** | **13** | **92** | **11** |

### 2. Story readiness (all 49)
| Bucket | Stories |
|---|---|
| Pure ALaaS client (9) | US-07, 08 DSP · 11 dB pill · 13 leave warning · 15 accordion · 26 editor · 28 copy · 46 Windows service · 48 XSS/CSP |
| HOPE-ready, no platform change (7) | US-04 origin · 16 language (Tamil/Hindi aside) · 18 transcript edit · 36 today toggle · 38 vitals · 42 role gating · 44 impersonation |
| HOPE building block, needs config/extension (23) | US-01, 03, 05, 09, 10, 14, 17, 20, 21, 22, 23, 24, 29, 30, 32, 34, 35, 37, 39, 40, 41, 43, 49 |
| Platform gap (9) | US-02 list/history · 06 mic roles · 12 purge state · 19 dictionary (P2) · 25 end-of-day · 31 templates · 33 abbreviations · 45 defect report · 47 audio purge |
| EMR-owned by design (1) | US-27 Save to EMR (no EMR connector in HOPE) |

### 3. Minimum core business — what HOPE already carries
| Capability | HOPE surface |
|---|---|
| Consultation lifecycle (7 statuses + processing) | `POST consultations/:id/{start,pause,stop,approve,close,reopen}`, `GET …/events` SSE; vox-node `ConsultationHandle` |
| Realtime ml / en / ml-en STT with resume | `hope.stt.*`, `RealtimeSttSocket`, `/ws/stt/stream`; tenant hotwords |
| English note from mixed speech, async | `summary/async` + `consultations/jobs/:id[/stream]` on Temporal harness |
| Same-day revisit | encounters on one consultation or `parentConsultationId` chain |
| Patient context at open | `ConsultationContextSchema` kinds (`vitals`, `investigations`, `previous_case_notes`) |
| Cloud/local LLM failover | `AgentModelFallback` + `AiProviderConnection` (VoX-side, matches US-29) |
| Writing Style DNA | `dna-writing-styles/ingest`, DNA reports, weekly refresh |
| Transcript/summary versions, approve with If-Match | context/summary version routes, OCC |
| Audio upload, impersonation, RBAC, audit | attachments + batch transcription, impersonation + audit interceptor, CASL 403 |

### 4. Platform gaps to ticket in HOPE (ranked)
| # | Gap | Stories | Smallest change |
|---|---|---|---|
| 1 | Doctor/Patient roles: STT uplink is mono-only (`apps/stt/src/stt/streaming/api/schemas.py:109-117`); diarizer emits anonymous `Speaker N` (`speaker-label.ts:12-20`) | US-06, 17, 22 (P0) | per-mic `speaker_label` metadata → role labels; or 2-channel ingest + `channelRoles` |
| 2 | Manual trigger: HOPE auto-generates on stop | US-23 (P0) | department setting `summaryTrigger = manual \| auto_on_stop`, honoured at finalize |
| 3 | 4-tier visit-typed templates; Document template not scoped (BUG-032 pending) | US-31, 32 (P0) | `DocumentTemplateAssignment` + per-note override on `summary/async` |
| 4 | Service accounts denied on `GET consultations`, `…/patient/:id/history`, summary/context versions (`svcScopes: []`); list = JWT user only; no vox-node list/versions | US-02, 03 (P0) | add svc scopes + `clinicianUserId` filter + filters/sort; vox-node methods |
| 5 | No clinician notification inbox: `Notification` routes are `admin/notifications` only; nothing writes "note ready" | US-25, 39-41 (P0) | `user/me/notifications` + unread count + producer on job completion (SSE/push) |
| 6 | No exclusive capture lock: a second `start` supersedes | US-14 (P0) | opt-in lock / 409 on concurrent capture |
| 7 | Pre-consult selection + department Snapshot are not server-side | US-34, 35 (P0) | can stay in the ALaaS BFF; optional Snapshot agent per department |
| 8 | Audio retention purge (no job, no purged flag, no audit event) | US-12, 47 (P1) | retention cron + `purgedAt` + 410 on `GET recording` |
| 9 | End-of-day fallback generation | US-25 (P1) | cron over STOPPED-without-note, trigger value `END_OF_DAY` |
| 10 | Abbreviation / ISMP do-not-use post-pass; no imaging kind; no defect-report entity or mailer | US-33, 37, 45 (P1) | post-processing node; context kind; feedback reuse |
| 11 | api image runs as root, no HEALTHCHECK (`apps/api/Dockerfile`) | US-49 | `USER` + `HEALTHCHECK` + `runAsNonRoot` |

### 5. PRD vs HOPE conflicts — owner decisions needed
1. **Endpoints.** The PRD endpoints (`/vox/summarize`, `/summaries/generate-consolidated`, `/style-dna/reindex`, `/emr/preconsult-context`) do not exist. The refactor should target HOPE routes and drop D-05/D-06.
2. **Stop is final (PRD) vs restartable (HOPE).** `STOPPED → RECORDING` is legal and `reopen` exists.
3. **"Pre-summary" means two things.** In HOPE it is an LLM summary that feeds the note. In the PRD it is ≤ 8 raw case notes, and the Snapshot must not feed the note (D-01).
4. **Zero Malayalam in the note (PRD) vs TASK-1092 "do not filter".**
5. **Visit type.** The PRD uses department-wide EMR history; HOPE uses a prior HOPE consultation per doctor. ALaaS can pass `visitType` at open.
6. **Style DNA.** The PRD wants few-shot exemplars, 15–20 notes and a 180-day cycle. HOPE forbids exemplars, needs 3 samples and runs weekly.
7. **Default trigger.** The PRD default is decoupled; HOPE's default is auto on stop.
8. **Languages and level meter.** The PRD lists Tamil/Hindi; HOPE has en/ml/ml-en/vi. The PRD wants dBFS at 20 Hz; the SDK meter is 0–100 at 10 Hz (fine if the agent computes it, D-10).
9. **Admin and defects.** The PRD gates admin with `role=admin` in the URL (R-01), allows upload for admins only, and emails PHI in defect reports (R-03). HOPE uses CASL, allows upload for session writers, and its PHI posture forbids emailing PHI.

### 6. Current ALaaSv3 (refactor input) — see `alaasv3-inventory.md`
- About 115k LOC of source:
  - broker `audio-stream-svc`: 54k, plus 37k of specs
  - `web_ui`: 55k JS (the god hook `useClinicalLogic.js` alone is 3,635 lines)
  - `mmr_agent`: 1.6k Python, no tests
  - 3 side services
- Only the broker uses HOPE (vox-node 5.0.1). `consultation-broker.service.ts` is 7,210 lines, and both adapters raw-fetch `/api/v1/*` instead of going through the SDK.
- 10 of its 14 tables duplicate HOPE: summaries and versions, templates, `doctor_content_dna` (seeded for 7 consultants), pre-summaries, audio. It also keeps its own Azure STT and OpenAI note paths, its own Bull queue, and an in-process pre-summary loop.
- Security (verified):
  - The EMR bearer is a `VITE_` var compiled into the bundle.
  - `localhost.key` and 7 `.exe` installers are committed.
  - The launch query string is unsigned, and admin is gated by `role=admin` / `?debug=1`.
  - `/ws/consultation` has no auth, and `/api/v1/generation` is `@Public`.
  - The agent JWT is kept in localStorage.
  - `save_wav` has a path-traversal flaw.
  - postMessage targets `"*"`.
  - HOPE review gates are auto-approved by default.
- Refactor shape:
  - **Keep:** web_ui, rebuilt from the god hook into feature modules.
  - **Keep:** the Windows agent, if D-10 stays with the agent (fix its default password and static mount).
  - **Replace:** the broker, with a thin BFF on vox-node. It owns only the signed launch, the EMR adapter (fetch, selection, Save to EMR), the consultation↔encounter link, and notification fan-out until gap 5 lands.
  - **Delete:** the duplicate tables and side services.

### 7. HOPE tickets drafted from this assessment (2026-10-26)
TASK-1100 (G-01 speaker roles, L) · TASK-1101 (G-02 summary trigger, M) · TASK-1102 (G-03 templates, implements BUG-032, L) · TASK-1103 (G-04 machine history access + same-tenant version read-across fix, M) · TASK-1104 (G-05 notification inbox + factory drops message/data, M) · TASK-1105 (G-06 capture lock + stop-is-final, M). Order: 1100 before 1105; 1101 and 1102 merge in sequence. Unowned defect: vox-node `generateSummary({outputLanguage})` → 400 (`GenerateSummaryRequest` lacks the field).
