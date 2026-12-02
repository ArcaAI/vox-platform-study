# BUG-061: LLM Playground guardrail marks a de-identified clinical note Unsafe with `pii_detected` at 0% confidence

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3`; cluster e2e PASS on `dev-505fa361`; awaiting reporter check) |
| Type | bugfix (false positive, plus a misleading confidence display) |
| Source | https://github.com/ArcaAI/project-hope/issues/61 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Medium. False positives erode trust in the guardrail; a "0% confidence" Unsafe verdict is self-contradictory. Playground path |
| Related | BUG-060 (same tab, opposite error), BUG-062 (same page, NER), TASK-1061 (guardrail false positives), TASK-1050 (policy/quasi-PII warn), TASK-1063 (quasi-PII), TASK-735 (delegation and tenant config), TASK-446 |

## Requirement Analysis
Environment: Windows 11, Web Admin Console, Playground > LLM Playground > Guardrails. Deterministic (100% with this note).

Steps: sign in; Playground > LLM Playground > Guardrails tab; enter de-identified clinical consultation text; click **Run** (repo button label: "Analyze"); read verdict, confidence, issues.
- Expected: Safe.
- Actual: `Verdict: Unsafe`, `Confidence: 0%`, `Issues (1): pii_detected`, Task ID `b1533f87-28dd-4a78-b12a-c7a0eb4f7110`.

Input (verbatim from the issue, a SOAP note): "Subjective: presents for a routine 6-month follow-up consultation regarding essential hypertension. Patient reports taking his prescribed Lisinopril 10 mg daily ... walking 30 minutes daily. Objective: Vitals: BP 124/80 mmHg, HR 72 bpm, Temp 98.6F, SpO2 98% on room air. Physical Exam: ... No peripheral edema noted. Assessment: Essential hypertension, well-controlled ... Plan: 1. Continue Lisinopril 10 mg PO QD. 2. Recheck basic metabolic panel and renal function in 6 months. 3. Routine follow-up in clinic in 6 months." No screenshot, no comments. The check type is not stated.

## Current State Evaluation
- `pii_detected` is produced in one place: `apps/guardrail/src/guardrail/services/safety_analyzer.py:338-340`. For `comprehensive` and `pii_detection` it calls `extract_pii_entities`, and if the returned list is non-empty it sets `safe=False` and appends the literal `pii_detected`. There is no per-label filter, no score check and no quasi-identifier allowance at this point; every span the PII model returns counts.
- Spans come from the `guardrail.pii` model (`fastino/gliner2-privacy-filter-PII-multi`, threshold 0.5, seed `packages/database/src/prisma/db_main/seed/ai-models/nlp.ts:700-`). Its label list includes `sensitive_date`, `document_date`, `date_of_service`, `date_of_birth`, `account_id`, `healthcare_facility`, `license_number` etc. A zero-shot extractor can plausibly span "6-month", "98.6F", "124/80" or "Lisinopril 10 mg" under such labels. Unverified: which span and label actually fired; the issue does not say.
- **"0% confidence" is an artefact.** `safety_analyzer.py:343-352` returns `confidence = 1.0 if safe else 0.0`; any flagged verdict therefore prints 0%. The console renders `Math.round(confidence*100)%` (`apps/admin-console/src/features/playground-llm/components/guardrails-tab.tsx:106`). So "Unsafe, 0%" means "flagged", not "no confidence".
- The seeded policy already treats quasi-identifier-only PII flags as warn, not block (`nlp.ts` `PII_LEAK_POLICY`, owner 2026-10-08), but that applies on the TASK-1050 screening path ("Test my rules", `guardrails-tab.tsx:134-`), not this legacy free-form analyzer, which ignores the policy plane. Unverified for this exact route.

## Root Cause
Hypothesis: `analyze_content` converts any PII span the zero-shot model returns (likely a date, measurement or drug-dose fragment) into a hard `pii_detected` Unsafe verdict, and then reports the categorical `confidence = 0.0`. Confidence: high on mechanism (code), medium on which span fires (needs the raw span list).

## Implementation Plan
Step 0: reproduce on a dev tenant: `POST /api/v1/safety-checks` with this text and `guardrailType: pii_detection`; capture `extract_pii_entities` output (label, span, score). Do not store the note text in the hub beyond what the issue already contains.
TDD tests first (`apps/guardrail`):
1. Stub the PII client to return a `sensitive_date` span for "6-month" and assert the verdict does not become Unsafe for a quasi-identifier-only result (behaviour decided in OD-1), and still becomes Unsafe for `person`/`phone_number`/`medical_record_number`.
2. Assert the issue string carries the label (`pii_detected:sensitive_date`), not a bare `pii_detected`, so the console can show why.
3. Response exposes the max span score (real number) or a `confidence_kind: "categorical"`; no `0.0` on a flagged verdict.
4. Console test (`guardrails-tab.test.tsx`): an Unsafe verdict never renders "0%"; it lists the flagged labels.
5. Regression fixture: this SOAP note plus 3 other de-identified notes remain Safe.
File order: `safety_analyzer.py` (+ `guardrails.py` response model) -> gateway passthrough -> `types.ts` -> `guardrails-tab.tsx`. Which labels are "quasi" must come from the model row's config (`labelTaxonomy` / policy), not a literal in code (rule 09).
Verification: `pnpm guardrail:test`, `pnpm guardrail:lint`, `pnpm guardrail:typecheck`, `pnpm --filter @arcaai/admin-console test -- playground-llm`; live re-run of the note.

## Risks / Open Questions (owner)
- OD-1: should the free-form analyzer apply the same quasi-identifier allowance as the policy path (warn, not Unsafe)? Or should the playground route through the policy-aware screen?
- OD-2: confidence semantics (see BUG-060): one shared fix for both tickets is cleaner; sequence them together.
- Loosening PII flags must not weaken redaction/egress pseudonymization (`/guardrail/redact` uses the same model); keep the change on the verdict path only.

## Implementation Summary

## Owner decision (OD-1, approved 2026-10-31 by Tap Huynh): "Confidence + policy path"
1. Make the confidence shown to users honest (one shared fix for BUG-060 and BUG-061): no "100% safe" on an undetected injection, no "Unsafe" at 0%.
2. Route the free-form playground analyzer through the policy-aware screen (`POST admin/guardrail/screen`, TASK-1050), so it matches production, including the quasi-identifier warn-not-Unsafe allowance.
3. No model, threshold or `guardrail.injection` selection change (platform-admin config). Detection recall is out of scope.
Constraint: `/guardrail/redact` and egress pseudonymization must not be weakened; the change stays on the verdict path.

## Acceptance criteria / test list / impact map
- AC1 analyzer verdict carries `confidence_kind` (`score`|`categorical`) and a real `score` or null; PII issues are `pii_detected:<label>`. Tests: `apps/guardrail/src/guardrail/tests/test_bug060_061_verdict_confidence.py` (4, incl. redaction spans unchanged).
- AC2 console free-form "Analyze" posts to `admin/guardrail/screen` (inbound) and renders decision + checks table; never a numeric "confidence %". Tests: `guardrails-tab.test.tsx` (4).
- Impact map: `safety_analyzer.py` consumers (analyze, batch, job_processor, redact) re-run: full guardrail suite 1221 passed; playground-llm suite 63 passed.

Changed: `services/safety_analyzer.py`, `components/guardrails-tab.tsx`, tests above. Quasi-identifier allowance comes from the policy plane via the screen route; `analyze_content` itself still treats any PII span as unsafe (now with the label named).
Live re-run of the reported payload not done (needs dev tenant); open item for the owner.

## Change History
- 2026-10-30: created from GitHub issue #61 (read-only investigation).
- 2026-10-31: OD-1 approved (Tap Huynh); verdict-confidence + policy-path fix implemented.
- 2026-10-31: review fixes — `issues` keeps the single public `pii_detected` (labels in additive `pii_labels`, de-duplicated); `confidence_kind`/`score`/`pii_labels` added as optional fields on `GuardrailResponse` (single + batch), tested at the endpoint; `PiiSpan.has_score` so a span with no model score is never a "real" 0.0; orphaned `useAnalyzeGuardrail`/`analyzeGuardrail`/`GUARDRAIL_TYPES`/`GuardrailAnalysis` removed. Redaction untouched.
- Stage ③ on `dev-2.3` after merges `6f12fdfa5`…`be8ee079a` (orchestrator, 2026-10-31): `turbo run build lint typecheck --filter=...[190db93c3]` 28/28 and `...[3cced692f]` 24/24 green; `turbo run test` (ui excluded per owner directive) — `@arcaai/api` 476 passed, `@arcaai/applications` 1671 passed + 1 PRE-EXISTING failure (`turn-contract.e2e-r20.task1092-w6b`, imports none of the merged files; template library changed by TASK-1102/1106 on 2026-10-30), `@arcaai/database` 2 PRE-EXISTING failures (tenant-scope allow-list 102≠100; `lm-studio` seed URL is localhost; inputs untouched by the merge), `@arcaai/admin-console` load-sensitive axe/timeout failures on unrelated screens that pass in isolation (changed-file related tests 207/207); `pytest apps/stt/tests` 4444 passed; `pytest apps/guardrail` 1224 passed; opus correctness + security review findings fixed in the review-fix merges. Live re-run of the reported payload still owed.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS — clinical note allowed; no zero-confidence flag.
- 2026-11-05: Issue audit corrected the stale status header. Fix confirmed in deployed `ddcbf4dce`.
- 2026-11-05: Re-verified on `ddcbf4dce`, ArcaAI UAT: exact note Allowed; no PII check ran in the panel. See `evidence/reverify-2026-11-05/`.
