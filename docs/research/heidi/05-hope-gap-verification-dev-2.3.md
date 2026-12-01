# HOPE gap verification against dev-2.3

> Status: research (2026-12-01), checked against `hope-v2@fe72ea8f0` on `dev-2.3`. A read-only audit of the 12 ideas in [00-benchmark-report.md](./00-benchmark-report.md); the code moves, so re-check a row before ticketing it. Index: [README.md](./README.md).

## Summary

- **Real gaps:** prompt-injection hardening (2), retention and at-rest protection of clinical data (8), per-consultation consent with withdraw-and-delete (3), a blocking eval gate with omission/hallucination metrics (1), regulatory-class / region gating (6), and a trust pack (12).
- **Already strong:** single-owner capture sessions with takeover and resume (4) exist in the STT gateway. Heidi's most common user complaint (lost notes, "transcription already in progress") is a place HOPE is ahead.
- **Partial foundations** exist for context (5), tasks/approvals (7), templates (9), ASR evaluation (10) and grounded retrieval (11).
- **Tickets:** nothing in `docs/implementation/` or `docs/backlog/` plans ideas 1–3 or 5–12. TASK-1160 measured injection models only; TASK-1184 covers the realtime session work behind idea 4.

## Method

1. Three read-only scouts (one per four ideas) searched schema, services, controllers, Python services, admin console and docs, and reported `exists / partial / missing` with `path:line`.
2. Their reports leaned on file-name matches in places, so the orchestrator re-checked the deciding rows by reading the code: the eval promotion gate (1), the TEXT output gate (2), consent enforcement and revocation (3), session ownership and resume (4), prompt-template promotion and the template selector (9), STT metrics and the security policy file (10, 12).
3. Rows still resting on names or on a design doc are marked *unverified*.

Verdict scale: **exists** (the capability is there), **partial** (a real foundation exists and a named piece is missing), **missing** (nothing usable found).

## Verdict table

| # | Idea | Verdict | Biggest missing piece |
|---|---|---|---|
| 1 | Eval release gates | partial | Gate warns by default; no omission/hallucination metric; no guard-model quick test |
| 2 | Injection hardening | partial — most urgent | Injection classifier fails its bar; judge lanes off; no red-team suite |
| 3 | Consent record | partial | Per patient not per consultation; revoke does not stop or delete |
| 4 | Single-owner session | largely exists | SDK cross-device resume UX not checked |
| 5 | Context before capture | partial | No participants / prior sessions; no proposed profile update |
| 6 | Region / regulatory-class gating | missing | No regulatory class; no tenant data residency |
| 7 | Tasks + supervised agents | partial | No Task entity; no approval on outbound actions; no per-action meter |
| 8 | Retention | missing for clinical data | Raw audio kept, no TTL, no tenant retention setting |
| 9 | Governed templates | partial | No standalone prompt-template promotion, manager role, auto-selection, usage counts |
| 10 | ASR evaluation | partial | No medical-term F1, clinical fine-tune or cost per minute |
| 11 | Grounded evidence Q&A | partial (*unverified*) | Verbatim citations and licensed sources per tenant/region not found |
| 12 | Trust pack | missing | No subprocessors, DPIA, hazard log, `SECURITY.md` |

## Detail per idea

### 1. Evaluation release gates — partial

What exists:
- An offline clinical-note evaluation harness: PDSQI-9 LLM-as-judge, RAGAS-style faithfulness, DeepEval wrappers, a golden-set runner, a judge-calibration gate (ICC ≥ 0.8, AC2) and retrieval evaluation — `apps/harness/eval/README.md`, `apps/harness/eval/run-gate.sh`, `apps/harness/eval/promptfoo/promptfooconfig.yaml`, code in `apps/harness/src/harness/eval/`. By owner decision (2026-08-17) it runs locally or on a schedule, not on every merge request.
- An eval gate on workflow promotion into SYSTEM. It runs against the Global source and "defaults to `warn` on this path (owner #7) — set `agentic.eval.promotionGate` to `block` for a blocking gate" — `apps/api/src/modules/workflow-definition/workflow-definition.controller.ts:186-196`.

What is missing:
- The gate does not block by default.
- Cross-tenant agent promotion strips `evalGate`, because a golden set is a corpus of encrypted PHI — `apps/api/src/modules/agent-promotion/agent-promotion.controller.ts:59`, `agent-promote-to-system.controller.ts:51`. Prompts reach SYSTEM through that path without a gate.
- No omission or hallucination rate (Heidi's layer 4–5 judges, Tortus CREOLA rates) and no entity carry-through check (medications, allergies, diagnoses from transcript to note) were found in the eval README. The code under `apps/harness/src/harness/eval/` was not read line by line.
- `docs/architecture/guardrail-model-policy.md:50` requires a quick test before a guard model is applied. The only admin-console candidates found are model-residency load dialogs (`apps/admin-console/src/features/model-residency/components/load-preview-dialog.tsx`), which load models rather than score them. *Unverified* that no quality test exists elsewhere.

### 2. Prompt-injection hardening — partial, most urgent

What exists:
- `guardrail.injection` as an NLP classifier (`gliner2-guardrails-pii-multi` on dev), plus LLM-judge lanes `guardrail.judge.injection` and `guardrail.judge.unsafe_content` — `docs/architecture/guardrail-model-policy.md:26,29`; `apps/guardrail/src/guardrail/core/policy.py`.
- An output gate in the TEXT service applied to generation, translation and streaming — `apps/text/src/text/services/output_gate.py`, used by `apps/text/src/text/api/endpoints/generate.py:131`, `translate.py:25`, `apps/text/src/text/routing/streaming.py:67`.

What is missing:
- The injection bar is "Recall at least 95%, false flags under 1%" (`guardrail-model-policy.md:50`) and is **not met**: injection caught 26/190 (13.7%), 0/118 false flags (`:76`); injection protection on dev is rated "Weak" (`:78`).
- All four judge lanes are off on the five dev tenants, and `dataRegionAction=ignore` means a flag on transcript text changes no decision (scout reading of the policy doc).
- No red-team, persona-drift or harmful-output regression suite was found. Heidi's March 2026 "Nexus" jailbreak is the failure this suite would catch.

### 3. Consent as a record — partial

What exists:
- `ConsentGrant` keyed on (tenantId, externalPatientId, purpose) with `grantedAt`, `grantMethod`, `evidenceRef`, `expiresAt`, `revokedAt/By`, `revocationReason`; widening scope is a new row so it is auditable — `packages/database/src/prisma/db_main/consent.prisma:20-46`.
- Server-side enforcement: `@RequiresConsent(ConsentPurpose.AI_DOCUMENTATION)` on recording start and related routes — `apps/api/src/modules/consultation/consultation.controller.ts:1238-1241,1449,1729`. The SDK's `prime()` is the client side of that checkpoint — `packages/agentic-sdk-v2/src/types/consultation.ts:385-390`.
- `revoke()` on the grant service — `packages/applications/src/services/consent/IConsentGrantService.ts:12`.

What is missing:
- Consent is per patient and purpose, not per consultation.
- Revocation updates the grant only; nothing stops an active capture or deletes audio, transcript and outputs (the ACSQHC withdraw-and-delete rule).
- No tenant-authored consent wording, no "dictation only" fallback when a patient declines.
- CONSENT_GIVEN / CONSENT_WITHDRAWN sys-events are marked a follow-up — `consent-grant.service.module.ts:13`.
- The SDK `requireConsent` in `packages/agentic-sdk-v2/src/types/config.ts:89` is cookie consent, not patient consent.

Stale doc found: row 1 of `docs/architecture/consultation-session-workflow/assessment/03-compliance-posture.md` says the mic → STT WebSocket path has "no consent" check. The consent decorator on recording start contradicts it; the WebSocket itself does not re-check consent.

### 4. Single-owner session, handoff, autosave — largely exists

What exists:
- Session ownership with takeover: close code 4409 when "the session's OWNER resumed it on another socket", resume grace and maximum replay age settings, a counter for unwritten resumed sequences — `apps/api/src/modules/streaming/stt-ws.gateway.ts:21-22,63,74,126-131`.
- A live-documentation lock with an atomic release script and snapshot persistence — `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts:921,935,1007`.
- Realtime scale-out, acks, close codes and audio durability are in TASK-1184 (`docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/README.md`).

Not checked: the SDK user flow for resuming on another device, and whether transcript chunks are persisted incrementally end to end.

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

### 8. Retention — missing for clinical data

What exists: retention for audit logs (`audit-retention.service.ts` hard-deletes `AuditLog`, driven by `audit-retention.*` GlobalSettings) and for composed prompts (`composedPrompts.retentionDays` with a daily purge, `composed-prompt.prisma:13`).

What is missing, per `03-compliance-posture.md`: no TTL or expiry column on `Consultation`, `ContextItem`, `AudioRecording`, `SummaryMeta`, `TranscriptSegment`; raw audio lands in the MinIO `recordings` bucket and stays; MinIO SSE is commented out in the shipped compose. No tenant or user retention setting for audio, transcripts or notes. *Unverified* against the `hope-v2-deployment` repo, which may configure encryption or lifecycle in the cluster.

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
- WER/CER correctness bench — `apps/vllm/scripts/bench_correctness.py:17`; a quality scorecard with `medical_wer` 0.0328 — `apps/stt/stt-quality-scorecard.json:7`.
- Latency histograms `stt_transcription_latency_seconds` and `stt_streaming_inference_latency_seconds` — `apps/stt/src/stt/core/metrics.py:36,123`.

What is missing: a clinical fine-tune, medical-term F1 / entity recall, and a cost-per-audio-minute metric.

### 11. Grounded evidence Q&A — partial, unverified

What exists: Qdrant-backed retrieval guides in the harness (`apps/harness/src/harness/guides/retrieval/`) and a corpus-ingestion runbook (`docs/operations/retrieval-corpus-ingestion/README.md`).

Not found: answers quoting verbatim source excerpts, and licensed sources selected per tenant or region. Nothing in `apps/nlp` or `apps/text`. Research background: `../clinical-harness/02-medical-knowledge-grounding.md`.

### 12. Trust pack — missing

No subprocessor list, per-region residency statement, DPIA template, DCB0129/0160 hazard log and safety case, SOC 2 / ISO 27001 / ISO 42001 readiness plan, or `SECURITY.md` vulnerability-disclosure policy (none at the repo root or in `docs/`). Regulatory background exists only as research: `../clinical-harness/03-medical-ai-evaluation-guardrails-governance.md`, `../clinical-harness/05-india-health-ai-regulation.md`.

## Revised priority

1. **Injection hardening (2)** — a measured, documented gap with a public precedent at a competitor.
2. **Clinical-data retention and at-rest encryption (8)** — raw PHI audio kept indefinitely.
3. **Per-consultation consent with withdraw-and-delete (3)** — builds on `ConsentGrant` and `@RequiresConsent`.
4. **Blocking eval gate plus omission/hallucination metrics (1)** — builds on the existing harness eval.
5. **Regulatory-class and region gating (6)** — needed before agentic or decision-support features ship in the UK/EU.
6. **Trust pack (12)** — documentation and operations work, needed for NHS and enterprise procurement.

Idea 4 is dropped from the list: HOPE already has it.
