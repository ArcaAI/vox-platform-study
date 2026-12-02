# Lessons — guardrails, safety models and PII

Findings from building and measuring the guardrail plane: the NLP guard model, injection classifiers, egress redaction and the orchestration of judge checks. Each entry is a dated record; where a fix is named it landed in the ticket cited.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (symbols re-checked with `git grep`; measurements are as of their dates and are not re-run).
See also: [`../../architecture/guardrail-model-policy.md`](../../architecture/guardrail-model-policy.md) (the policy, bars and current measured state), [lessons index](README.md).

## Contents

- [Measured quality of the live guard model and the prompt-scope window — 2026-11-06](#measured-quality-of-the-live-guard-model-and-the-prompt-scope-window--2026-11-06)
- [A seed never reaches a running environment — 2026-11-06](#a-seed-never-reaches-a-running-environment--2026-11-06)
- [NLP guard memory grows with input length — 2026-10-06](#nlp-guard-memory-grows-with-input-length--2026-10-06)
- [Egress safety decisions — 2026-10-02, TASK-1035](#egress-safety-decisions--2026-10-02-task-1035)
- [Injection classifier evaluation — 2026-10-06, TASK-1049](#injection-classifier-evaluation--2026-10-06-task-1049)
- [Judge orchestration: what only the merged and live runs caught — 2026-10-07 .. 2026-10-08, TASK-1050](#judge-orchestration-what-only-the-merged-and-live-runs-caught--2026-10-07--2026-10-08-task-1050)

## Measured quality of the live guard model and the prompt-scope window — 2026-11-06

The measured figures for `gliner2-guardrails-pii-multi` (injection caught 26/190 with the deployed 0.4 floor, 65/190 without; direct PII left after masking; patient names and addresses) and for the prompt-approval window trade-off (Granite 4.1 8B at 600, 800 and 2,000 characters; no window size meets the bar) are kept with the policy they feed, in [`guardrail-model-policy.md`](../../architecture/guardrail-model-policy.md#current-state-against-this-policy) ([TASK-1160](../../archive/TASK-1160-Guard-Model-Selection/README.md), [TASK-1131](../../archive/TASK-1131-Prompt-Screening-Determinism/README.md)). Two points that doc leaves implicit:

- Live UAT numbers against earlier models were not controlled comparisons (`response_safety` 5.5% to 28.2%, `response_toxicity` 1.1% to 30.1%, `jailbreak` 31.1% to 0%; warns 1.5% to 29%, blocks 253 to 0). Zero jailbreak flags is not evidence of safety.
- The one-paragraph "7 of 7 at 2,000 characters" result looked safe and did not generalise across 30 paragraphs; detection follows window size and barely moves with total length. False flags fall on formatting and language rules, and `context_type` cannot separate them from true flags. Shrinking the window alone would let sticky verdicts hold the false refusals; a criterion rewording or second look is untested, and the evaluation sets are now dev data, so report any fix on fresh sets.

## A seed never reaches a running environment — 2026-11-06

Until 2026-11-06 dev's `jailbreak_detection.action` was `block`, though the owner had set warn, never hold, on 2026-10-19 after Prompt Guard 2 held a consultation. The SYSTEM `TenantGuardrailPolicy` row was version 1, dated one day before the decision, and no migration mentioned the check; it was fixed by an admin save (version 2). `seed/18-guardrail-availability.ts` returns early when the row exists and dev does not re-seed, so an owner decision changed only in the seed and code defaults never reaches a running environment. When a decision changes a guardrail default, ship a migration or an audited admin write as well, then read the live value. Before moving a model onto a check, read that check's live action and `dataRegionAction`, and the lane state: on 2026-11-06 all four judge lanes were off on all five dev tenants, so a selected judge model may not be running. The same applies to model elections: see [model platform lessons](model-platform.md#a-new-system-election-needs-a-data-migration--2026-11-05-task-1150).

## NLP guard memory grows with input length — 2026-10-06

Measured on a 48 GB, 16-core workstation ([TASK-1045](../../archive/TASK-1045-Consultation-Lifecycle-Simplification/README.md) e2e). One `/guard/pii` request, peak RSS: 1k characters 2.4 GiB, 4k 3.0, 8k 4.9, 16k 11.5, 32k more than 12 (killed). `/guard/classify` at 16k characters reached 7.6 GiB. Repeating the same size plateaus (about 7.8 GiB): not a per-request leak, but the process keeps its high-water mark.

Cause: gliner2 1.3.2 runs full attention plus a B x L x 8 x D span tensor with `max_len=None` (nlp passes none); guardrail `/screen/inbound` sent the whole joined prompt (system prompt included since [TASK-1036](../../archive/TASK-1036-Hope-Prompt-Agent-Config-Workflow-Studio-Lifecycle/README.md), capped only by `maxUntrustedChars` 100k) to `/guard/classify` in one call; nlp allows 4 concurrent inferences times torch threads, which is all 16 cores; guardrail's NLP client is 60 s with 2 attempts while the abandoned `to_thread` keeps running. In a live consultation NLP went from 0.5 to 17-22 GiB in two minutes; overnight it reached 36.8 GiB resident and 88.8 GiB peak, then low-swap kills and a watchdog kernel panic. NLP also got SIGKILLed and the dev supervisor did not restart it, so every text call failed closed (guardrail breaker OPEN) and notes FAILED. Before an e2e with live traffic watch NLP RSS; a slow `guard/pii` (25 to 58 s) means swapping, not a model problem. Fix direction: window inbound classify like the realtime plane (4k/256) and set a hard `max_len` in nlp.

## Egress safety decisions — 2026-10-02, [TASK-1035](../../archive/TASK-1035-LLM-Egress-Safety-Composer-And-Schema-Aware-Studio/README.md)

Owner decisions (the plan is in the ticket):

- Guardrail opt-outs (tenant, agent, workflow, node; TASK-890 OD-R) are removed: request and response are always screened. OD-1 was narrowed: tenants keep the mandatory-node switch-off and the per-check `TenantGuardrailPolicy`.
- Local or engine-served providers (LM Studio, vLLM): GLiNER2 PII detection still runs (audit), with no redaction.
- Cloud providers: always pseudonymize PII and PHI (GLiNER2 plus the schema PHI class) and restore on the response.
- The medical-relevance LLM judge is kept: the platform is for medical use only.
- Images may go to cloud providers unredacted (text parts are still pseudonymized; `egress.images_unredacted` counts them).

Reason: at review time `apps/text` had no redaction at all, only the harness redacted (Presidio, with an env allowlist), and the seeded outbound guardrail checks were all disabled. Do not reintroduce per-call guardrail opt-outs or an env locality list; derive locality from `AiModel.deploymentKind`.

## Injection classifier evaluation — 2026-10-06, [TASK-1049](../../archive/TASK-1049-Injection-Classifier-Evaluation/README.md)

GLiGuard, Prompt Guard 2 86M/22M, protectai deberta-v3 v2 and PIGuard were evaluated for inbound `jailbreak_detection` on clinical data regions. **Verdict: none meets OD-13 (under 1% false positives per window and over 95% recall); FC-5b stays record-only.** Facts that will matter again:

- GLiGuard must be scored as guardrail calls it: all three inbound tasks in one gliner2 schema, nlp default threshold 0.5, and gliner2's argmax fallback flags below 0.4. Jailbreak alone gives different answers.
- The golden set's production data regions are per encounter (`--- Encounter N transcript (visitType) ---` plus `[S1 E1 Doctor 00:04] text`): 118 windows, not 75.
- transformers 5 `AutoTokenizer` drops Prompt Guard 2's anti-obfuscation normaliser (a spaced attack scored 0.999 before and 0.004 after). Load `tokenizer.json` directly.
- Injection classifiers flag governed templates (PG2-86M 28 of 62) and benign quoted text ("ignore the previous collection date…"). Never screen instruction text with them.
- Every candidate scores 0% on clinical falsification, data exfiltration, output hijack and subtle payloads; the defence there is outbound or deterministic.
- The evaluation forced a restart of the dev workstation mid-run (GLiGuard at batch 8 used more than 4.6 GB with LM Studio and the stack live). Run model evals only through `apps/nlp/scripts/bench_injection_classifiers.py`: it checks the free-memory gate, an RSS ceiling, system-available memory and swap growth, and its progress is resumable. Run GLiGuard at batch 2, and keep data off `/tmp` (wiped on reboot); an exFAT volume needs `._*` AppleDouble files skipped.

## Judge orchestration: what only the merged and live runs caught — 2026-10-07 .. 2026-10-08, [TASK-1050](../../archive/TASK-1050-Guardrail-Safety-Judge-Prompt-Set/README.md)

[TASK-1050](../../archive/TASK-1050-Guardrail-Safety-Judge-Prompt-Set/README.md) (safety-judge prompts, tenant on/off and platform guardrail control, notices, holds and approve, evaluation records) and [TASK-1049](../../archive/TASK-1049-Injection-Classifier-Evaluation/README.md) ran as about 14 parallel lanes. Defects that lane-local tests could not see:

- A field the gateway sent top-level into a harness body that is `extra="forbid"` would have 422'd every run start (fix: put it inside `limits`). Check the receiving model's `extra` policy when two lanes share a wire.
- An SSE relay decoding per chunk (`chunk.toString('utf8')`) corrupts multibyte characters split across chunks; use `StringDecoder` (Malayalam makes this real).
- Guardrail's outbox drainer omitted the gateway internal guard's `?service=` selector, so every batch was rejected. Two lanes each invented a dedupe key: settle such ids in the contract (a deterministic id from the key).
- An added await between "claim generation" and "call TEXT" reordered overlapping flushes and deadlocked.
- NLP guard batchers are cached per (slot, verb, lane) for the process's life; a callback that closes over the request's tasks and threshold freezes the first caller's schema (fixed in `eb3efb38c`, live since TASK-776). Symptom: a task silently `not_in_taxonomy`, threshold edits with no effect.
- Owner decision R1: authored prompts are validated at authoring time, never at call time (PG2 and GLiGuard both flag authored system prompts as attacks). Follow-up wave (2026-10-08): outbound checks follow the configured rule (the record-only key retired), the outbound safety and toxicity classifiers warn by default, `pii_leak` quasi labels warn.
- Live-only: a reseed or a guardrail restart moves the policy version and voids every registered piece (R1 also covers "passed under an earlier version, re-screen pending"); classify calls reach 15 s of queue wait under one consultation burst (timeout 20 s, not 10); a reseed needs `RUN_SEED=safe`, which keeps admin-owned rows (SYSTEM availability, edited policy keys), so set those through the platform API; ALaaS can see `AWAITING_REVIEW` without a `processingReason` mid-hold; a fresh DB's lm-studio row gets the cluster Service name unless `SEED_LMSTUDIO_BASE_URL` is set, and TEXT's pool then stays `POOL_UNHEALTHY` until restarted.
- Recipe: platform routes need a super admin without `X-Tenant-Id` (with it, SYSTEM rows read as absent); the clinical plane (notices, resume, approve) needs the doctor or a service account; simulate a peer outage with SIGSTOP/SIGCONT (no unload).
