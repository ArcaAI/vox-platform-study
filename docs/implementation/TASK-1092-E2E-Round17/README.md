# TASK-1092 — E2E Round17

**Status:** Pending · **Type:** verification · **Branch:** `dev-2.2` (+ ALaaS `design/web-ui-shadcn-redesign`)
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Run e2e round 17 for everything merged on 2026-10-21 (TASK-1079 round-17 fixes + TASK-1080 UX) and track what is still open. Owner standard: realistic two-encounter consultation, local ALaaS → local HOPE, capability matrix, logs + DB watched, no TTS, no model load/change without approval.

## Current State Evaluation
Still open going in: F13 HoI clinic history label (not reproduced); F10/F11/F12 depend on ASR (D1 now uses `realtime-transcription-en`, which needs a reseed or admin-API rollout; D2 measurement needs model approval D3b); D4 'Not discussed' marker vs frozen template; D8 regenerate sampling replay (model approval); D17 seed prompt rollout timing; D18 old branches review; open questions — does an explicit `agentSlug` win over the ArcaAI workflow's ASR node (no 409)?, does `generation.cancel` stop HOPE's post-Stop note run (A2 M10)?, does the console proxy buffer agent `?mode=stream`? (C1); F8 first utterance not re-run in the real UI; none of the TASK-1080 screens browser-verified.

## Implementation Plan
1. Stack: reseed (picks up `realtime-transcription-en`); start HOPE stack + ALaaS broker/web_ui/stand-in agent — ask for model-load approval first (stack:dev auto-loads an LM Studio model). 2. Scripted two-encounter scenario + real-UI run, ml-en run; capability matrix incl. F1–F13 re-checks, D11 close → rows completed, D12 chip, D15 first mic label, F8 opening line. 3. Console walkthrough of Agent Studio, Workflow Studio (human review, keyboard connect), Runs, Models/residency, Prompts/Documents — axe scan per screen, both themes, 320px. 4. ALaaS UI: start failure, Stop undo, reconnect banner, gap markers, Versions refresh. Report per owner standard.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Stack bring-up + scripted e2e drive | orchestrator (this session) | — |
| Evidence dump analysis | `hope-scout` | haiku |
| Console/ALaaS UI walkthrough + axe | `general-purpose` with browser | sonnet |
| Findings triage (root cause) | `hope-reviewer` | opus, medium |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
