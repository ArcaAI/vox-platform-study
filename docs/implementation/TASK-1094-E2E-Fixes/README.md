# TASK-1094 — Fix TASK-1093 e2e blockers and majors (HOPE + ALaaSv3.0)

**Status:** Review · **Type:** bugfix · **Branch:** dev-2.2 (hope-v2), ALaaSv3.0 current branch · **Source:** `docs/implementation/TASK-1093-E2E-UX-Verification/README.md`

## Requirement Analysis
Fix the 2 blockers (B1, B2) and 13 majors (M1–M13) found by the TASK-1093 local e2e. TASK-1090 stays untouched. Owner rules in force: never push; no model load/change; Document templates frozen (fixes go in directives/post-pass/guards); English notes; no Co-Authored-By; sub-agents run only their own new/failing test files — the orchestrator gates after the full merge; e2e re-run once at the end (local stack, ArcaAI, ALaaS → local HOPE).

## Current State Evaluation
Root causes confirmed in source (TASK-1093 verify pass): B1, B2, M7, slug pattern. Plausible but not traced: M2, M8, M12, M13 — each lane starts with a short root-cause step and records it here before coding.

## Implementation Plan — parallel lanes (one worktree each, disjoint files)

| Lane | Repo · area (owned files) | Fixes | Agent · tier |
|---|---|---|---|
| **A** Sign-off | ALaaS `audio-stream-svc/src/consultation/hope-consultation-finish.service.ts`, `src/medical_summary/summary-text.ts`, `web_ui/utils/emrSignOff.js`, `web_ui/components/RichTextEditor.jsx`, `web_ui/src/regenerateModel.js`, sign confirm dialog | **B1** compare after stripping code-compiled sections; always send the displayed HOPE version as `baseHopeVersion`; success toast only after HOPE accepts; EMR post only after HOPE accepts (OD-2). **M1** clear edited state + refresh to the saved version after Save draft, keep citations. **M4** sign confirm lists open safety checks / coverage gaps (OD-3) | hope-lane-deep · opus/medium |
| **B** Note pipeline | hope `packages/applications/src/services/consultation/fact-ledger/**`, `apps/harness/src/harness/services/note_plan/{regen_guard,postpass}.py` (+ tests) | **B2** structured JSON output from the agent's `outputSchema` + one bounded repair retry; fail fast to an explicit degraded state instead of a 4-min wait; post-pass drops names/signatories not in transcript or encounter metadata. **M2** restored lines anchored to their source section heading. **M3** medication-start and pertinent-negative coverage guard (directives/post-pass only — templates frozen) | hope-lane-deep · opus/medium |
| **C** ALaaS UI | ALaaS `web_ui/App.jsx`, `components/Panels/DepartmentPreSummariesPanel.jsx`, AI-Data view, summary page, `components/session/{EncounterRecapPanel,ReturnVisitPanel}.jsx`, touch-target styles | **M6** unknown `openTab` → real error page; dept cards rebuilt on shadcn; 404 shown as "not found" not connection; AI-Data a11y (label, aria-controls, contrast, landmarks/h1); ≥44px targets at touch widths; `aria-readonly` / `role=status` misuse | hope-lane · sonnet/medium |
| **D** Encounter on open | ALaaS broker launch path + hope consultation open/encounter service | **M5** opening the screen does not create an encounter until recording starts (OD-4); stale OPEN consultation no longer absorbs a new eventId | hope-lane-deep · opus/low |
| **E** Workflow Studio + runs | hope `apps/admin-console/src/features/workflow-studio/**`, `features/workflow-runs/**`, run-status computation (applications workflow-definition / harness run completion — root-cause first) | **M7** Validate sends the working graph (or saves first). **M8** required-node INTERNAL_ERROR → run FAILED with the real cause; trace shows step input/output/error. Minors: slug rule inline, duration formatting, stale recent runs, tenant-admin cross-tenant link | hope-lane · sonnet/high |
| **F** Agent Studio | hope `apps/admin-console/src/features/agents/**`, `src/shared/agent-wizard/**`, agent archive route (applications agent service + api controller + manifest/openapi/vox-node regen) | **M9** test tab supplies `trigger.context.*` (sample consultation or per-variable fields). **M11** archive agent lineage (OD-1). Minors: slug pattern escape (`agent-wizard.tsx:629`), temperature min/max inline, toast timing / button shifts | hope-lane-deep · opus/low |
| **G** Prompts + residency | hope `features/prompt-templates/**`, prompt-management service (server parse on create/approve), `features/model-residency/**`, `features/ai-models/**` grid label, residency status mapping (applications) | **M12** block create/approve on syntax error (client + server 400). **M13** `unknown` residency when the host agent is unreachable; reserve row height (no layout shift); registry shows "Loaded (LM Studio)" for resident models | hope-lane · sonnet/high |
| **H** Guardrail triage | read-only first: guardrail inbound jailbreak path for draft vs live agent runs | **M10** explain why the draft run flagged benign clinical text MALICIOUS and the live run passed; propose fix (OD-5) — code only after the owner picks | hope-scout → opus/low report |

Merge order (orchestrator, primary checkout, after all lanes): B → D → A → C (ALaaS) and B → E → F → G (hope). One shared surface: lane F's route change regenerates the five API artifacts; no other lane touches `apps/api`.

### TDD test list (per lane, own files only)
A: unedited copy with compiled facts block = same; missing base version filled from displayed version; toast/EMR post only after accept; save-draft refresh. B: non-JSON → repair → structured; invented-name strip; restore anchored to section; aspirin start kept. C: unknown openTab route; component a11y tests. D: open without record creates no encounter. E: validate payload includes graph; failed required node → FAILED. F: archive route + 404-over-403 + authz matrix; test tab trigger vars. G: syntax error 400 on create/approve; unknown residency render.

### Verification
Orchestrator after full merge: affected package builds/tests/lint, `pnpm api:route-manifest && api:openapi && api:portal && vox-node gen:admin` (lane F), harness + applications suites, ALaaS svc/web_ui tests. Then one realistic local e2e (TASK-1093 recipe: ALaaS → local HOPE, ArcaAI, new visit + revisit, sign succeeds, DNA ingest observed) + browser re-check of each fixed screen.

## Owner decisions (2026-10-22, final)
| OD | Decision |
|---|---|
| OD-1 | Agent removal = archive (hidden, reversible); refused while the agent is assigned or used by a published workflow |
| OD-2 | HOPE unavailable at sign-off → block the EMR copy, offer Retry; an unsigned note never reaches the EMR |
| OD-3 | Sign confirm lists every open item; an unacknowledged safety check blocks signing; coverage gaps only warn |
| OD-4 | Opening the screen does NOT create an encounter. Pre-summary ingest of previous case notes and their display must still work before recording starts; the encounter is created on first Start recording |
| OD-5 | Guardrail fix decided after lane H reports |
| OD-6 | gemma-4-e2b stays the baseline (bigger model later); fix with structured output + guards, no model change |

## Implementation Summary (round 1, 2026-10-22)
Lanes A–H merged locally (not pushed). hope dev-2.2 `f85df08d2` + `5c1a2a00a`; ALaaS `design/web-ui-shadcn-redesign` `1aaecde`.
Extra owner decisions taken mid-round: OD-5 = option 2 (draft system prompt `system_trust: authored` skips only jailbreak; gateway strips the field from public bodies); M8 run-failure semantic kept (seeded live ASR now `onError: degrade`; existing tenants need reference-set re-sync); consent per encounter; encounter 1 of a new consultation still created at open; archive blocks on PUBLISHED workflow refs only.

**Gates:** hope `scripts/gate.sh` green except 2 pre-existing failures that also fail on base af566b3cc (guardrail `test_task987_observability` order flake; `async-contract` protocol-v2.md bytes). ALaaS svc build + 1689 jest, web_ui 1200 tests + vite build green; svc lint back to baseline for changed files.

**Local e2e re-run (ALaaS → local HOPE, ArcaAI, patient 790094):**
| Fix | Result |
|---|---|
| B1 sign-off | PASS — HOPE approves first, one EMR post after accept, edited sign also PASS |
| OD-3/M4 sign confirm | PASS on Sign to EMR; **skipped on "Save, sign & copy" (D3)** |
| B2 stall | PASS — ledger built, stop→note 67 s (was 4m44s); "Prepared by Sophia Lee" = HOPE doctor of record for staffId 1004, ALaaS shows Dr. Aneesh Sugunan (D4) |
| M1 save draft | FAIL — citations + heading styling lost, version labels disagree (D2) |
| M2 regenerate | edit no longer misplaced, but **silently lost** (D1) |
| M3 aspirin / negatives | FAIL — aspirin only in education without dose; denials missing |
| M5 / OD-4 | FAIL in realistic flow — new consultation (and post-sign revisit = new chained consultation) still creates encounter at open; no consent for revisit consultation |
| Admin console | Workflow validate/slug/sandbox/link PASS; failed test run still generic INTERNAL_ERROR and list stays RUNNING; Agent archive/Test tab/jailbreak/temperature PASS (archived list page bug fixed 5c1a2a00a); prompt syntax block PASS; ai-models + residency Unknown PASS; residency host-memory rows still shift Load buttons ~134 px |


## Implementation Summary (round 2, 2026-10-23)
Owner decisions: encounter created only at first Start in every case (incl. new consultations and post-sign chained revisits); per-encounter consent at Start (patient-level grants still written at open — removing them would need a consent-guard change); "Prepared by" = consultant name sent by ALaaS (`context.encounter.consultant_name`, optional field on the encounter schema seed 07g).
Lanes R2-A (ALaaS editor/save/sign), R2-B (note guards, composer), R2-C (deferred encounter + consent + consultant name, both repos), R2-D (workflow run status/cause, residency stability) merged. hope dev-2.2 `58b24ac75`; ALaaS `2a07a56`.
**Gates:** hope gate green except the 2 pre-existing base failures; ALaaS svc 1700 jest + web_ui 1217 tests + both builds green.
**Admin re-check:** 9/9 PASS (failed test run shows real cause, list shows FAILED; archived agents list + Restore; single host-memory row, no button movement over 60 s).
**Final local e2e (patient 790095):**
| Item | Result |
|---|---|
| M5/OD-4 no encounter at open (new visit + post-sign revisit), consent at Start | PASS |
| B1 unedited sign, one EMR post after HOPE accept | PASS |
| Save draft → HOPE version, citations, one version label | PASS |
| D6 caret + citations in edit mode | PASS |
| D4 Prepared by = Dr. Aneesh Sugunan, never HOPE user | PASS |
| Same-day interval line; no fact-ledger stall | PASS |
| Regenerate warns before replacing a saved edit | PASS — but the edit is still not kept (composer `preserve` is null for clinician sections) **FAIL** |
| D3 confirm on Save, sign & copy | PASS (shown) — regenerate-loss wording ("no longer states") filed under "may be missing"; list not refreshed after save **minor** |
| M3 aspirin start / denials / no raw dialogue | **FAIL** on gemma-4-e2b: ASR "as in 75mg" → regenerated note "Starting Metformin as in 75mg" (wrong drug bound to dose, signed to EMR); denials absent; raw dialogue in Plan / Investigations Compared |

**Open (round 3 candidates):** drug–dose source check in post-pass (safety); preserve clinician-edited sections on regenerate; stronger dialogue/misfiling guard + "Today's Recorded Facts" raw speech; D3 removed-vs-missing on "no longer states"; pre-summary ignores same-day signed visit; visit-1 stop→note 150 s.

## Implementation Summary (round 3, 2026-10-23)
Lanes: R3-A note guards (new `drug_dose_binding.py`: a dose is kept only when a source line binds that drug to that dose; unsupported → removed + safety gap; dialogue/courtesy/turn-fragment guard, "Please X" → "Advised to X", near-verbatim threshold 75%, revisit investigations misfiling; denial restore recognises un-punctuated questions; `recorded-facts.ts` allergy filing + no raw allergy quotes), R3-B (full regenerate preserves clinician-edited sections verbatim via `preserve`, `final` plan may write-or-preserve every heading; regenerate-loss gaps start "Removed from …"), R3-C ALaaS (removed vs may-be-missing incl. "no longer states", safety items first/"check before signing", coverage re-read and re-emitted after HOPE confirms a saved version, same-day signed note in the revisit pre-summary, process-TZ "same day").
Merged: hope dev-2.2 `06e856371`; ALaaS `6b9eddc`. Gates: hope green except the 2 base failures; ALaaS svc 1715 jest (logger spec flakes only under load, passes alone) + web_ui 1227 + builds green.

**Round-3 local e2e (patient 790096):**
| Item | Result |
|---|---|
| Drug–dose safety (no unsupported drug–dose binding; removal shown as safety item; not in EMR) | PASS |
| Clinician-edited section survives Regenerate word for word, no gap | PASS (warning dialog wording still says the note "can reword them") |
| Same-day signed note in revisit pre-summary / interval | PASS (but "Last visit today" only after Start) |
| No encounter at open; one EMR post after HOPE accept; Prepared by Dr. Aneesh Sugunan; safety check blocks | PASS |
| Recorded facts: allergies only real allergies | PASS; doctor first-person medication lines still raw (minor) |
| No raw dialogue / misfiling on revisit | FAIL — Plan fragments, Investigations Compared copies visit-1 complaints |
| Denials | FAIL — "Palpitations were noted [S5]" cites the patient's denial; prior-EMR complaint shown as current |
| "Atorvastatin … started" for an existing medication | FAIL |

**Assessment:** the deterministic safety rails now hold (drug–dose binding, clinician-edit preservation, sign-off ordering, encounter lifecycle). The remaining defects are generation quality of gemma-4-e2b on clinical reasoning (negation polarity, existing vs new medication, section placement); three rounds of post-pass guards each fixed the observed shapes and the model produced new ones. Further post-pass guards have diminishing returns — next step is an owner decision (larger model evaluation per OD-6 "bigger model in future", or ledger-first composition where medications/denials come from the fact ledger, not free text).

## Change History
- 2026-10-22 — ticket created from TASK-1093 findings; plan + ODs drafted.
- 2026-10-22 — round 1 merged, gated, e2e verified.
- 2026-10-23 — round 2 merged, gated, admin re-check + final local e2e; status Review.
- 2026-10-23 — round 3 merged, gated, local e2e; safety rails PASS, generation-quality defects remain; status Review.
