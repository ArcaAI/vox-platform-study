# TASK-1090 — ALaaS Web Client Security

**Status:** Pending · **Type:** bugfix · **Branch:** `dev-2.2` (+ ALaaS `design/web-ui-shadcn-redesign`)
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
ALaaS web-ui security findings (TASK-1080 A2 audit): `VITE_EMR_BEARER_TOKEN` is compiled into the browser bundle (`apps/web_ui/components/RichTextEditor.jsx:10`); `postMessage(..., "*")` to the EMR parent (`services/audioService.js:~105`); `API_KEY` sent from client code (`ClinicalUIPopUp.jsx:~399`, `src/constants`).

## Current State Evaluation
Any user of the page can read the bundled token and key; `*` lets any embedding origin receive EMR status messages (PHI-adjacent).

## Implementation Plan
1. Move EMR calls and API-key-bearing calls server-side (audio-stream-svc BFF route with the user's session), delete the `VITE_*` secret, rotate the exposed token and key. 2. `postMessage` to the configured EMR origin(s) only, and validate `event.origin` on receipt. 3. Add a build check that fails if a secret-looking `VITE_*` var reaches the bundle; gitleaks rule. Best practice: OWASP — no secrets in client code; least-privilege targetOrigin.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Design (BFF shape, rotation plan) | `Plan` | opus, medium |
| BFF + client changes | `hope-lane-deep` | sonnet, high |
| Review (security lens) | `hope-reviewer` | opus, medium |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
