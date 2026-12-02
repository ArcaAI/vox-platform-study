# TASK-1093 — Manual E2E + UX verification (ALaaS ↔ HOPE, admin-console studios)

**Status:** Review · **Type:** verification (no code changes) · **Branch:** dev-2.2

## Requirement Analysis
Manual, browser-agent-driven e2e after TASK-1081…1092 (TASK-1090 on hold, excluded):
- ALaaSv3.0 web_ui UX (Nielsen 10, Laws of UX, WCAG 2.2 AA) + audio-stream-svc integration.
- ALaaS ↔ HOPE complete Clinical Scribe flow.
- admin-console: Agent Studio, Workflow Studio, model management + residency, prompt + document templates (test, debug, insights, release).

## Decisions (owner, 2026-10-22)
D1 local stack only (no cluster), tenant **ArcaAI** · D2 Phase-1 lanes in parallel · D3 residency read-only, no model load/unload · D4 test runs use already-loaded models only · D5 TTS not run · D6 ALaaS primary checkout `ALaaSv3.0`.
Tiers: lanes Sonnet; scribe e2e + review Opus at low/medium effort.

## Current State Evaluation
Local stack, all services healthy (TTS off by design). audio-stream-svc was moved from the stale `ALaaSv3.0-e2e-r17` copy to the primary checkout (HEAD 99f6f50) with `HOPE_API_URL=http://localhost:8868`; the primary `.env` still points at the cluster on port 4000, so restart with the r17 env. ALaaS gets audio from the fake mic agent :5001 (`.e2e-tools/t1079/r14`, say-generated WAVs). LM Studio: gemma-4-e2b-it-qat + granite-guardian loaded; nothing was loaded or unloaded.

## Implementation Plan (test plan)
| Lane | Surface | Tier |
|---|---|---|
| L1 | ALaaS web_ui UX + audio-stream status | sonnet |
| L2 | Agent Studio | sonnet |
| L3 | Workflow Studio | sonnet |
| L4 | Models + residency (read-only) | sonnet |
| L5 | Prompts + document templates | sonnet |
| E2E | Full scribe consultation ALaaS→HOPE, logs + DB | opus/medium |
| R | Finding verification | opus/low |

Per screen checklist: heuristics H1–H10, WCAG (axe 0 violations, keyboard, focus visible, contrast both themes, 200% zoom), responsive 375/768/1440.

## Implementation Summary (findings)
Verdicts: **C** = confirmed in source, **P** = plausible (not traced in source), **O** = observed only.

### Blockers
| # | Surface | Finding | Root cause / evidence |
|---|---|---|---|
| B1 | ALaaS↔HOPE sign-off (C) | Copy to EMR posts to EMR then HOPE refuses "edited from a version HOPE moved past" even unedited; UI shows "Signed" toast + "Not signed"; consultation never APPROVED; duplicate EMR posts | `audio-stream-svc/src/consultation/hope-consultation-finish.service.ts:230,276` (differs + no baseHopeVersion), `summary-text.ts:22-38` doesn't strip compiled facts block, `web_ui/utils/emrSignOff.js:165`, `RichTextEditor.jsx:1135` base only captured in edit mode |
| B2 | HOPE note safety (C) | Revisit note invented signatory "Prepared by: Sophia Lee", wrong metformin direction, raw transcript in Investigations | fact-ledger `fact-ledger.service.ts:187` no JSON mode on gemma-2B → `:576` parse fails ×3 → note waits 4m44s, composes from verbatim uncovered transcript; no harness guard for invented names |

### Major
| # | Surface | Finding |
|---|---|---|
| M1 | ALaaS (O) | After Save draft the note view is stale (shows v1); then Regenerate falsely says edits weren't saved; saved edit drops all citations |
| M2 | Harness regen (P) | Regenerate moves a clinician edit into Patient Demographics; nonsensical coverage-gap text (`regen_guard.py restore_lost_statements`, a8b43c40e) |
| M3 | Note quality (O) | New-visit note omitted the new aspirin prescription + denials; template section rules broken (prior history in History of Illness) |
| M4 | ALaaS sign (O) | Sign confirm doesn't block/mention unacknowledged safety check or 2 open coverage gaps |
| M5 | ALaaS (O) | Opening the screen creates a HOPE encounter; reloads/other eventIds fold into an old OPEN consultation; recap 404s |
| M6 | ALaaS web_ui (O) | Unknown `openTab` → stuck "Redirecting…" (`App.jsx` else-branch); pre-summary dept cards render broken (`DepartmentPreSummariesPanel.jsx:131-185`); summary 404 shown as connection fault; `?openTab=view` axe criticals (select-name, aria-controls) + contrast 3.76:1; touch targets <44px at 375 |
| M7 | Workflow Studio (C) | Validate checks saved graph, not canvas (`workflow-studio-editor.tsx:888`) |
| M8 | Workflow Studio (P) | Failed agent step (INTERNAL_ERROR, opaque) → run "Completed (degraded)"; trace shows no step I/O |
| M9 | Agent Studio (O) | Test tab can't run `case-notes-pre-summary`: 9 `trigger.context.*` vars unsuppliable |
| M10 | Agent Studio / guardrail (O) | Benign clinical dialogue flagged MALICIOUS jailbreak on draft run, passed on live run |
| M11 | Agent Studio (O) | No delete/archive/unpublish for an agent (product decision) |
| M12 | Prompts (P) | Template with live syntax error saves and can be approved |
| M13 | Model residency (P) | LM Studio models shown "pinned but not loaded" when agent unreachable (needs `unknown` state); late rows shift Load/Unload ~70px under cursor; registry says "Not downloaded" for resident models |

### Minor (selection)
Agent wizard slug `pattern` invalid under `v` flag (C, `agent-wizard.tsx:629`); temperature range not client-validated; delayed save/publish feedback and button shifts (Agent + Workflow Studio); workflow slug rule shown only after submit, raw float durations on /workflow-runs, stale "Recent test runs", cross-tenant link 404 for tenant admin; document-template shape errors not inline; ~44 per-template usage requests on /prompt-templates; developer-facing route text on /ai-providers + /ai-models; residency 768px sidebar overlap, contradictory memory figures; ALaaS audio player plays only Doctor Mic; speaker stored as mic name; broker logs PHI at INFO; key findings ignore negation; safety banner gives no location; `aria-readonly` on `<ul>` (`EncounterRecapPanel.jsx:52,93`).

### Worked well
axe 0 violations on every admin-console screen tested (agents, workflows, runs, prompts, document templates, providers, models, residency) incl. 375px; keyboard alternative to drag on the workflow canvas; publish/deprecate/unload dialogs with diffs, consumers and typed confirms; agent test tab with streaming, tokens, latency, cost; ALaaS live transcript 3–7 s after start, stop countdown with undo, clear note-progress stepper, plain-language session-error copy.

### Not covered
Workflow run cancel; dark theme on residency (app didn't pick up emulation); /ai-operations/metrics (needs working tenant); composed-prompt inspector; DNA ingest (no sign succeeded); Malayalam (script is English); TTS (by rule).

### Residue
`e2e-1093-agent` exists, both versions deprecated (no delete path). Consultation `01a163b7-cf0b-799b-9466-c37b62ea971c` STOPPED/unsigned. EMR stand-in has 4 new posts. Mic agent restarted (log `r14/out/mmr-t1093.log`, stop counter 2 → next recording plays the revisit WAV). Browser admin session is super_admin.

## Change History
- 2026-10-22 — ticket created; plan approved with defaults.
- 2026-10-22 — preflight, lanes L1–L5, full scribe e2e and code verification run; findings recorded; status Review.
