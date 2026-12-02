# HOPE gap verification against dev-2.3

> Status: research (2026-12-01), checked against `hope-v2@fe72ea8f0` on `dev-2.3`. A read-only audit of the 12 ideas in [00-benchmark-report.md](./00-benchmark-report.md); the code moves, so re-check a row before ticketing it. Index: [README.md](./README.md).
> Corrected 2026-12-02 after the review of the GitHub pull request: rows 1, 2, 3, 4, 8 and 10 listed things HOPE already has, or claimed more than was checked. The corrected rows were read in code at `4f5af24ae`.

## Summary

- **Real gaps:** prompt-injection hardening (2), retention limits by default and stored-audio encryption (8), consent withdrawal that stops capture and deletes data (3), a blocking eval gate on prompt and agent promotion (1), regulatory-class / region gating (6), and a trust pack (12).
- **Strong foundation, not yet proven:** single-owner capture sessions with takeover and resume (4) exist in the STT gateway. The full user flow was not checked, and TASK-1192 plans a fix for a suspected case where a recording loses its start after a takeover.
- **Partial foundations** exist for context (5), tasks/approvals (7), templates (9), ASR evaluation (10) and grounded retrieval (11).
- **Tickets:** no open ticket plans ideas 1–3 or 5–12 as a whole. Parts are built under tickets now in `docs/archive/`: TASK-1122 (note-safety gate, 1), TASK-1160 and TASK-1161 (guard-model measurement and dry run, 1 and 2), TASK-1094 (encounter consent, 3), TASK-1153 (recording retention, 8). TASK-1184 and TASK-1192 cover the session and recording work behind idea 4.

## Method

1. Three read-only scouts (one per four ideas) searched schema, services, controllers, Python services, admin console and docs, and reported `exists / partial / missing` with `path:line`.
2. Their reports leaned on file-name matches in places, so the orchestrator re-checked the deciding rows by reading the code: the eval promotion gate (1), the TEXT output gate (2), consent enforcement and revocation (3), session ownership and resume (4), prompt-template promotion and the template selector (9), STT metrics and the security policy file (10, 12).
3. Rows still resting on names or on a design doc are marked *unverified*.

Verdict scale: **exists** (the capability is there), **partial** (a real foundation exists and a named piece is missing), **missing** (nothing usable found).

## Verdict table

| # | Idea | Verdict | Biggest missing piece |
|---|---|---|---|
| 1 | Eval release gates | partial | Promotion gate warns by default; note-safety gate needs reviewer labels and no clinician has checked them |
| 2 | Injection hardening | partial — most urgent | Injection classifier fails its bar; judge lanes off; no standing red-team suite in CI |
| 3 | Consent record | partial | Withdrawal does not stop capture or delete data; no tenant wording |
| 4 | Single-owner session | partial, strong foundation | Cross-device resume and end-to-end transcript saving not checked; suspected takeover recording bug (TASK-1192) |
| 5 | Context before capture | partial | No participants / prior sessions; no proposed profile update |
| 6 | Region / regulatory-class gating | missing | No regulatory class; no tenant data residency |
| 7 | Tasks + supervised agents | partial | No Task entity; no approval on outbound actions; no per-action meter |
| 8 | Retention | partial | Audio retention setting exists but keeps everything by default; none for transcripts or notes; stored audio not encrypted in the local compose |
| 9 | Governed templates | partial | No standalone prompt-template promotion, manager role, auto-selection, usage counts |
| 10 | ASR evaluation | partial | Has medical WER and key-term recall; no F1, clinical fine-tune or cost per minute |
| 11 | Grounded evidence Q&A | partial (*unverified*) | Verbatim citations and licensed sources per tenant/region not found |
| 12 | Trust pack | missing | No subprocessors, DPIA, hazard log, `SECURITY.md` |

## Detail per idea

### 1. Evaluation release gates — partial

What exists:
- An offline clinical-note evaluation harness: PDSQI-9 LLM-as-judge, RAGAS-style faithfulness, DeepEval wrappers, a golden-set runner, a judge-calibration gate (ICC ≥ 0.8, AC2) and retrieval evaluation — `apps/harness/eval/README.md`, `apps/harness/eval/run-gate.sh`, `apps/harness/eval/promptfoo/promptfooconfig.yaml`, code in `apps/harness/src/harness/eval/`. By owner decision (2026-08-17) it runs locally or on a schedule, not on every merge request.
- A note-safety gate (TASK-1122, in Review). `recall_of` scores missed facts and `critical_count` counts critical errors, both from reviewer labels; `hard_counts` makes exact checks against seeded traps — `apps/harness/src/harness/eval/metrics/note_safety.py:168,268,275`, `note_safety_gate.py`. The labels were made by AI reviewers and no clinician has checked them.
- An entity-grounding corpus that checks both directions: note entities against the transcript, and transcript entities against the note — `apps/harness/src/harness/eval/entity_grounding_corpus.py:15-20`.
- A guard-model dry run with built-in test sets before a model is applied (TASK-1161) — `docs/architecture/guardrail-model-policy.md:75`, `apps/guardrail/src/guardrail/services/model_dry_run.py`, `builtin_sets.py`. Coverage of every NLP task was not re-verified.
- An eval gate on workflow promotion into SYSTEM. It runs against the Global source and "defaults to `warn` on this path (owner #7) — set `agentic.eval.promotionGate` to `block` for a blocking gate" — `apps/api/src/modules/workflow-definition/workflow-definition.controller.ts:186-196`.

What is missing:
- The gate does not block by default.
- Cross-tenant agent promotion strips `evalGate`, because a golden set is a corpus of encrypted PHI — `apps/api/src/modules/agent-promotion/agent-promotion.controller.ts:59`, `agent-promote-to-system.controller.ts:51`. Prompts reach SYSTEM through that path without a gate.
- No rate that compares directly with CREOLA (share of sentences hallucinated or omitted) was found. The note-safety numbers need reviewer labels, so they are not computed on every note. The code under `apps/harness/src/harness/eval/` was not read line by line.

### 2. Prompt-injection hardening — partial, most urgent

What exists:
- `guardrail.injection` as an NLP classifier (`gliner2-guardrails-pii-multi` on dev), plus LLM-judge lanes `guardrail.judge.injection` and `guardrail.judge.unsafe_content` — `docs/architecture/guardrail-model-policy.md:26,29`; `apps/guardrail/src/guardrail/core/policy.py`.
- An output gate in the TEXT service applied to generation, translation and streaming — `apps/text/src/text/services/output_gate.py`, used by `apps/text/src/text/api/endpoints/generate.py:131`, `translate.py:25`, `apps/text/src/text/routing/streaming.py:67`.
- Versioned test sets for injection and unsafe content, 36 cases each, used for quick comparison and not for selection — `apps/guardrail/src/guardrail/builtin_sets/`. A separate offline evaluation kit builds larger sets — `apps/nlp/scripts/injection_eval/`.

What is missing:
- The injection bar is "Recall at least 95%, false flags under 1%" (`guardrail-model-policy.md:50`) and is **not met**: injection caught 26/190 (13.7%), 0/118 false flags (`:76`); injection protection on dev is rated "Weak" (`:78`).
- All four judge lanes are off on the five dev tenants, and `dataRegionAction=ignore` means a flag on transcript text changes no decision (scout reading of the policy doc).
- No standing red-team or persona-drift suite that runs in CI against the whole summarisation path was found. Heidi's March 2026 "Nexus" jailbreak is the failure this suite would catch.

### 3. Consent as a record — partial

What exists:
- `ConsentGrant` keyed on (tenantId, externalPatientId, purpose) with `grantedAt`, `grantMethod`, `evidenceRef`, `expiresAt`, `revokedAt/By`, `revocationReason`; widening scope is a new row so it is auditable — `packages/database/src/prisma/db_main/consent.prisma:20-46`.
- Server-side enforcement: `@RequiresConsent(ConsentPurpose.AI_DOCUMENTATION)` on recording start and related routes — `apps/api/src/modules/consultation/consultation.controller.ts:1238-1241,1449,1729`. The SDK's `prime()` is the client side of that checkpoint — `packages/agentic-sdk-v2/src/types/consultation.ts:385-390`.
- `revoke()` on the grant service — `packages/applications/src/services/consent/IConsentGrantService.ts:12`.
- A consent record for each encounter, bound to the consultation, written at the Start that begins a staged encounter (TASK-1094) — `consent-grant.service.ts:251-283`, called from `consultation-lifecycle.service.ts:582`. It records the clinician's action; it is not a separate patient confirmation.
- CONSENT_GIVEN and CONSENT_WITHDRAWN audit rows — `consent-grant.service.ts:125,165`. The comment in `consent-grant.service.module.ts:13` that calls them a follow-up is stale.

What is missing:
- The grant itself (what is checked and withdrawn) is per patient and purpose. The encounter record above is an audit row, not a grant.
- Revocation updates the grant, writes the audit row and clears the consent cache; nothing found stops an active capture or deletes audio, transcript and outputs (the ACSQHC withdraw-and-delete rule).
- No tenant-authored consent wording, no "dictation only" fallback when a patient declines.
- The SDK `requireConsent` in `packages/agentic-sdk-v2/src/types/config.ts:89` is cookie consent, not patient consent.

Stale doc found: row 1 of `docs/architecture/consultation-session-workflow/assessment/03-compliance-posture.md` says the mic → STT WebSocket path has "no consent" check. The consent decorator on recording start contradicts it; the WebSocket itself does not re-check consent.

### 4. Single-owner session, handoff, autosave — partial, strong foundation

What exists:
- Session ownership with takeover: close code 4409 when "the session's OWNER resumed it on another socket", resume grace and maximum replay age settings, a counter for unwritten resumed sequences — `apps/api/src/modules/streaming/stt-ws.gateway.ts:21-22,63,74,126-131`.
- A live-documentation lock with an atomic release script and snapshot persistence — `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts:921,935,1007`.
- Realtime scale-out, acks, close codes and audio durability are in TASK-1184 (`docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/README.md`).

Suspected problem, read from code and not reproduced: after a takeover by another STT pod, the final recording can miss the audio from before the takeover (`docs/implementation/TASK-1192-Opus-Only-Recording-Storage/README.md`).

Not checked: the SDK user flow for resuming on another device, and whether transcript chunks are persisted incrementally end to end. Until both are, HOPE should not claim to be ahead of Heidi here.

### 5. Context before capture — partial

What exists:
- `ConsultationAttachment` linked to context items — `packages/database/src/prisma/db_main/consultation-attachment.prisma:11`.
- `ConsultationContextSchema` with immutable pinned versions — `consultation-context-schema.prisma:19,89`.
- Harness workflow input carries `context_item_id` — `apps/harness/src/harness/temporal/models.py:85`.
- NER output stores extracted MEDICATION / CONDITION entities on the consultation — `consultation.prisma:624,638`.

What is missing:
- No first-class participants ("who is in the room"); only tenant-defined schema fields could carry it.
- No link to prior sessions as context.
- No proposed profile update: detected medications or allergies are stored, never proposed for clinician acceptance.
- *Unverified* that text summarisation reads attachment contents.

### 6. Regulatory-class and region gating — missing

What exists:
- Commercial-plan gating: `PlanEntitlement` and `TenantEntitlement` with `feature*` booleans, e.g. `featureAgenticLoop` and `featurePlatformDefaultCredential` — `packages/database/src/prisma/db_main/entitlement.prisma:82,193,207,263`.
- `TenantStorageConfig.region` is an S3 endpoint setting — `tenant-bucket.prisma:140`. `model-residency-policy.prisma` is about loading ML models, not data residency.

What is missing: a regulatory class on capabilities (documentation / decision support / agentic), and a tenant data-residency concept that routing and storage obey. Related posture doc: `docs/architecture/consultation-session-workflow/assessment/03-compliance-posture.md`.

### 7. Tasks and supervised agents — partial

What exists:
- Clinician approval in Temporal: `ApprovalSignal` (with `attestation_hash`, `clinician_id`), an `approval` workflow signal and a wait on it — `apps/harness/src/harness/temporal/models.py:137`, `workflows.py:406-407,1746-1748`.
- Text anchoring with `TextPositionSelector` start/end offsets — `consultation.prisma:797`.
- Metering: `AiPriceBook` keyed by capability/provider/model/unit (`usage-ledger.prisma:211`) and `UsageMeterMetric.WORKFLOW_INVOCATIONS` (`entitlement.prisma:19`).

What is missing: a Task / action-item entity with transcript-span provenance; approval of outbound agent actions (today's approval signs off summaries and context items); a per-agent-action meter.

### 8. Retention — partial

What exists: retention for audit logs (`audit-retention.service.ts` hard-deletes `AuditLog`, driven by `audit-retention.*` GlobalSettings) and for composed prompts (`composedPrompts.retentionDays` with a daily purge, `composed-prompt.prisma:13`).

- Session audio (TASK-1153): `recordings.retentionDays`, tenant value first and platform default second, with a daily sweep that deletes expired audio — `packages/applications/src/services/settings-registry/descriptors/recordings.descriptors.ts:17-41`, `packages/applications/src/services/consultation/recording-retention/recording-retention.service.ts:100`. The archived ticket still reads In Progress and lists the deploy and live steps as open.
- Database text: note and transcript content (`ContextItem`) and recognised entities are stored as Vault-encrypted text — `packages/database/src/prisma/db_main/consultation.prisma:242-247,672-682`.

What is missing:
- The audio default is 0, which keeps recordings forever (`recordings.descriptors.ts:33`).
- No retention setting for transcripts or notes was found; the sweep keeps those rows on purpose.
- Stored audio: MinIO server-side encryption is commented out in the local compose (`infrastructure/docker/docker-compose.yml:107-112`). *Unverified* for the cluster (`hope-v2-deployment`).

Source warning: `03-compliance-posture.md` dates from August 2026, before TASK-1153, so its rows on consent and retention are out of date.

### 9. Templates as governed content — partial

What exists:
- `PromptTemplate` and `PromptVersion` — `packages/database/src/prisma/db_main/prompt-template.prisma:34,122`.
- A doctor-facing template selector returning tenant defaults, department defaults and the caller's own personal overlays, without the admin plane — `packages/applications/src/services/prompt-management/prompt-management.service.ts:1105-1115`.
- Preview on document templates — `apps/api/src/modules/document-template/document-template.controller.ts:173` (TASK-1082).
- Promotion into SYSTEM for agents and workflows, which deep-copy their prompt templates — `apps/api/src/modules/agent-promotion/`, `workflow-definition.controller.ts:184`.

What is missing: standalone prompt-template promotion, a delegated Template Manager role, automatic template selection per session, usage counts, and section-level editing of a generated note.

### 10. ASR evaluation — partial

What exists:
- Streaming STT on faster-whisper (CTranslate2) — `apps/stt/src/stt/streaming/faster_whisper_asr.py:5`; an ASR-only vLLM pool serving `/v1/audio/transcriptions` — `apps/vllm/README.md:3`.
- Key-term recall on curated clinical terms — `apps/stt/tests/integration/streaming_quality.py:375`, scored in `apps/stt/stt-quality-scorecard.json:8`.
- WER/CER correctness bench — `apps/vllm/scripts/bench_correctness.py:17`; a quality scorecard with `medical_wer` 0.0328 — `apps/stt/stt-quality-scorecard.json:7`.
- Latency histograms `stt_transcription_latency_seconds` and `stt_streaming_inference_latency_seconds` — `apps/stt/src/stt/core/metrics.py:36,123`.

What is missing: a clinical fine-tune, medical-term F1 (only recall is measured), and a cost-per-audio-minute metric.

### 11. Grounded evidence Q&A — partial, unverified

What exists: Qdrant-backed retrieval guides in the harness (`apps/harness/src/harness/guides/retrieval/`) and a corpus-ingestion runbook (`docs/operations/retrieval-corpus-ingestion/README.md`).

Not found: answers quoting verbatim source excerpts, and licensed sources selected per tenant or region. Nothing in `apps/nlp` or `apps/text`. Research background: `../clinical-harness/02-medical-knowledge-grounding.md`.

### 12. Trust pack — missing

No subprocessor list, per-region residency statement, DPIA template, DCB0129/0160 hazard log and safety case, SOC 2 / ISO 27001 / ISO 42001 readiness plan, or `SECURITY.md` vulnerability-disclosure policy (none at the repo root or in `docs/`). Regulatory background exists only as research: `../clinical-harness/03-medical-ai-evaluation-guardrails-governance.md`, `../clinical-harness/05-india-health-ai-regulation.md`.

## Revised priority

1. **Injection hardening (2)** — a measured, documented gap with a public precedent at a competitor.
2. **Retention defaults and stored-audio encryption (8)** — audio is kept forever unless an admin sets a limit.
3. **Consent withdrawal that stops capture and deletes data (3)** — builds on `ConsentGrant` and `@RequiresConsent`.
4. **Blocking eval gate with clinician-checked labels (1)** — builds on the harness eval and the note-safety gate.
5. **Regulatory-class and region gating (6)** — needed before agentic or decision-support features ship in the UK/EU.
6. **Trust pack (12)** — documentation and operations work, needed for NHS and enterprise procurement.

Idea 4 is not ranked: most of it exists. It stays open until TASK-1192 and the two unchecked items in row 4 are settled.
