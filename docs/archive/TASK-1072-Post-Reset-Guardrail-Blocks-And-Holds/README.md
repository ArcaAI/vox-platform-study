# TASK-1072 — Post-reset guardrail blocks, run-scoped holds, ALaaS hold/notification fixes

**Status:** In Progress (merged; gate + deploy + re-verification pending)
**Type:** bugfix (hope-v2 `dev-2.2` + ALaaS `design/web-ui-shadcn-redesign`)
**Opened:** 2026-10-18 · **Origin:** TASK-1068 re-verification e2e (2026-10-17), evidence `.e2e-tools/uxui1014/verify/{L1,L2,L3}/`

## Requirement Analysis

The re-verification after the TASK-1068/1069 reset produced no notes in any lane: every live summary, pre-summary and final note was blocked by the guardrail (`jailbreak_detection`), and a blocked final note left the consultation stuck in SUMMARIZING with no clinician action. Fix the root cause so a DB reset can never cause it again, make every blocked run step resolvable, and fix the ALaaS hold/notification defects found.

## Current State Evaluation (root cause)

- The governed-prompt registry (`core."GovernedPromptPiece"`) was emptied by `hope-reset-20261017a` (16:05Z). hope-api had booted at 16:02Z and its once-per-boot backfill had run against the OLD database; nothing re-ran (backfill only at boot or on a SYSTEM policy-version change — the reseed kept version `c4e25cc7…`). Only 12 platform/contract pieces were left; no template bodies or fragments.
- So `areGoverned` / harness `_registry_governance` returned false → hope-text sent system prompts as `trust=instruction` → Prompt Guard 2 scored authored prompts 0.99+ MALICIOUS → `block` (platform default for instruction regions). 149 calls blocked after the reset vs ~4,500 governed before. No setting or TASK-1068/1069/1070 code involved.
- Resolution on the cluster: the `d00a463d` deploy restarted hope-api at 17:08Z; by 17:09Z the registry held 41 TEMPLATE_BODY + 28 FRAGMENT PASS pieces.
- **V-3 (stuck final note):** guardrail notice dedupe key `consultationId:direction:type:target:policyVersion` ignored the run, so the final-note block hashed to the already-acknowledged live-summary notice → gateway `created=false` → no hold entered, run parked until the 24 h hold timeout, Retry a no-op.

### Defects from the re-verification (V-n)

| Id | Defect | Lane |
|---|---|---|
| V-1 | Acknowledge a recording-time hold → HOPE stays PAUSED while UI shows Recording; live summary never streams | V3 (HOPE resumes capture on release) + BRK (broker resumes idempotently) |
| V-2 | Broker starts a final-note wait while still recording → false "could not be generated" | BRK |
| V-3 | Final-note hold invisible / unreleasable | V3 + BRK (reads `waitingOn`, surfaces hold) |
| V-4 | Failure rows labelled "Note ready to review" (`failure` vs `FAILED`) | UI |
| V-5 | Duplicate "safety check paused" rows 15 ms apart | V3 (one lifecycle frame per hold) + BRK (serialised per encounter) |
| V-6 | Bell Open / reload after Stop lands on Start screen | UI |
| V-7 | Audio Player overlaps Key Findings; Key Findings covers Retry | UI |
| V-8 | Pre-consult summary failed | same root cause (registry) |
| V-9 | ~15k console messages / 40 min | UI (debug logs opt-in) |
| V-10 | Reload loses most of the transcript (first history page only) | BRK (follow pages) + UI (ordering) |
| V-11 | Workspace shows wrong "Note language" after reload | UI |
| V-12 | Acknowledge hit 412 | V3 (frame carries post-pause version) + BRK (retry ×2) |

## Implementation Summary

| Lane | Branch / merge | Change |
|---|---|---|
| REG (opus/medium) | hope-v2 `e2b20d06f` | Registry self-heals: periodic staleness probe (`governedPrompt.reconcileIntervalMs`, default 5 min) + debounced on-miss reconcile (`governedPrompt.reconcileOnMissDebounceMs`, 60 s); Redis lock; `governed-prompt.backfill.triggered` log; runbook `docs/operations/day-one-deployment.md` §3.3 |
| V3 (opus/high) | hope-v2 `664e0a072` | Guardrail dedupe key includes `runId:nodeId`; override matching across run scopes; gateway `storeGuardrailNotice` derives a run-scoped notice when a run's block lands on an unusable one; resume signals the parked id; one lifecycle frame per hold; HOPE resumes the capture it paused on release |
| UI (sonnet/medium) | ALaaS `41952f1` | V-4, V-6, V-7, held progress state, V-9, V-10 ordering, V-11, tab title, toast placement |
| BRK (opus/medium) | ALaaS `88f091e` + `a54ab6c` | V-1, V-2, V-5, V-12 retry, V-3 surfacing (`waitingOn` probe every 15 s), V-10 paging |

ALaaS gate (post-merge): web_ui 984 pass, typecheck + build clean; audio-stream-svc 1,491 pass, only the 3 base-failing logger tests; tsc clean after `a54ab6c`. Pushed `a54ab6c`.

## Open items

- Watcher gap: if a run stream never carries a notice, the watcher only warns (no fresh hold / supersede).
- Harness should send the resolved notice id as the override header (cleaner than the parked-id acceptance).
- Settings descriptors for `governedPrompt.reconcileIntervalMs` / `reconcileOnMissDebounceMs` (code defaults only).
- HOPE does not echo the encounter's spoken language on `consultation.state` (UI memory is per tab).
- ~13 orphan MinIO bucket pairs from pre-reset tenants.

## Change History

- 2026-10-18 — ticket opened; RCA; lanes REG, V3, UI, BRK merged.
