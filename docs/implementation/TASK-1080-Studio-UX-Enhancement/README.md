# TASK-1080 — Studio & clinical UI UX enhancement (admin-console + ALaaS web-ui)

**Status:** In Progress · **Type:** feature/UX · **Branch:** `dev-2.2` (HOPE), `design/web-ui-shadcn-redesign` (ALaaS)
**Origin:** owner goal 2026-10-21 (with TASK-1079 round 17). Standard: Laws of UX, Nielsen's 10 heuristics, WCAG 2.2 AA,
`.claude/rules/11-ux-ui-principles.md`, `10-skeleton-loading.md`, `13-nextjs-apps.md`.

## Requirement Analysis
- ALaaS web-ui: UX/a11y to current standard; robust integration with `audio-stream-svc` and HOPE for the full scribe flow.
- admin-console: Agent Studio and Workflow Studio — manage, build, **test any** agent/workflow with realtime testing,
  debugging, insights; model management + residency; prompt and document templates — test, debug, release.

## Current State Evaluation (Wave 0 audits, 2026-10-21, static code read)
| Area | Findings | Critical | High |
|---|---|---|---|
| Agent Studio (`features/agents`, `shared/agent-wizard`) | 40 | 2 (published test sends `{text}` only; no test for STT/TTS/NER) | 15 |
| Workflow Studio (`features/workflow-studio`, `workflow-runs`, `shared/sandbox`) | 34 | 2 (no human-review decide/hold-resume; "Reload latest" drops settings → data loss) | 10 |
| Models/residency, prompt + document templates | 42 | 1 (legacy LM Studio unload bypasses residency guards) | 11 |
| ALaaS web-ui | 40 | 0 | 12 (silent start failure, one-click Stop, gaps invisible, raw error codes, blocking `alert()` + google.com probe, stale Versions) |

Out-of-lens (ALaaS, security): `VITE_EMR_BEARER_TOKEN` in the browser bundle (`RichTextEditor.jsx:10`), `postMessage(…,"*")`
(`audioService.js:105`), client-side `API_KEY` (`ClinicalUIPopUp.jsx:399`) — owner decision needed.
ALaaS `uxui-L1..L3` worktrees are superseded snapshots of the redesign (nothing to port); `verify-L1..L3` hold only a mock `regNo` change.

## Implementation Plan
Wave 2 lanes (frontend; backend only where a route already exists), one worktree each, own tests only:
| Lane | Tier | Owns |
|---|---|---|
| C1 Agent Studio | opus | `features/agents/**`, `shared/agent-wizard/**` |
| C3a Workflow Studio | opus | `features/workflow-studio/**`, `shared/sandbox/components/fixture-picker.tsx` |
| C3b Runs + consultation run chip (D12) | sonnet | `features/workflow-runs/**`, `shared/sandbox/api/**`, workflow-runs route pages + nav entry, `features/consultations/components/consultation-workflow-meta.tsx` |
| C4 Models & residency | sonnet | `features/{ai-models,model-residency,inference-engines,ai-providers}/**` |
| C5 Prompts & documents | sonnet | `features/{prompt-templates,document-templates}/**`, `shared/occ/**` |
| A2 ALaaS web-ui | opus | after TASK-1079 lane A merges |

Deferred — need backend features (owner decision): where-used (prompts/doc templates/models), document-template
preview/dry-run, prompt test metrics (tokens/latency/cost), residency history, test-unsaved-prompt, agent run history ledger.

## Implementation Summary
All Wave 2 lanes merged 2026-10-21 (C1 Agent Studio, C3a Workflow Studio, C3b Runs + D12 chip, C4 Models/residency, C5 Prompts/documents, ALaaS A2 web-ui). Console + ALaaS suites green; not yet browser-verified. Backend gaps listed in Implementation Plan remain deferred.

## Change History
- 2026-10-21 — ticket opened; Wave 0 audits recorded.
- 2026-10-21 — Wave 2 merged; gates green except pre-existing async-contract doc path; awaiting owner review.
