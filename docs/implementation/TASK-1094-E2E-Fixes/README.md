# TASK-1094 — Fix TASK-1093 e2e blockers and majors (HOPE + ALaaSv3.0)

**Status:** In Progress · **Type:** bugfix · **Branch:** dev-2.2 (hope-v2), ALaaSv3.0 current branch · **Source:** `docs/implementation/TASK-1093-E2E-UX-Verification/README.md`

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

## Implementation Summary
_(pending)_

## Change History
- 2026-10-22 — ticket created from TASK-1093 findings; plan + ODs drafted.
