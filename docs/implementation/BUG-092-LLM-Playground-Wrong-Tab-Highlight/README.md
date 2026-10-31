# BUG-092: LLM Playground tab strip highlights "Guardrails" while NER is showing

| Field | Value |
|---|---|
| Status | Review (NOT REPRODUCED from source; guard test only) |
| Type | bugfix (Trivial/Standard, no risk flag) |
| Source | TASK-1112 finding F-3, dev cluster, 2026-10-31 |
| Related | TASK-1109 (PlaygroundFrame), TASK-1112 |

## Requirement Analysis
Acceptance criteria:
- AC-1 Given the playground at `/playground/llm`, when any of Text generation / Guardrails / NER is selected, then exactly that trigger has `data-state=active` and its `aria-controls` panel is the one visible.
- Out of scope: other playground screens, `packages/ui` Tabs.

## Current State Evaluation
- Tab state is NOT a URL search param: `<Tabs defaultValue="text">` in `playground-llm-screen.tsx` (uncontrolled, Radix); triggers `text|guardrails|ner` match the three `TabsContent` values exactly. The value/key-mismatch hypothesis is false.
- A render test (below) over all three tabs passes on the current code. The sidebar's active match (`matchNavEntry`) cannot select `/guardrails` on `/playground/llm`.
- The defect is therefore NOT reproduced from source. Next step is to compare the deployed build/commit with this tree before changing code.

## Implementation Plan
- Test (new): `playground-llm/components/__tests__/playground-llm-tabs.bug092.test.tsx` — per tab, active trigger == visible panel.
- Test-impact map: no existing test pins the behaviour; `playground-llm-screen.test.tsx` only clicks the Text tab (line 403).

## Approval
2026-10-31, user (via the orchestrating session's gate): approve — keep the guard test, close at Review noting "not reproduced".

## Implementation Summary
No product code changed. Added `playground-llm-tabs.bug092.test.tsx` (3 cases). Evidence (`apps/admin-console`, `vitest related`): `Test Files 1 passed (1) · Tests 3 passed (3)`; `eslint src --max-warnings 0` clean. Test was never RED because the defect does not exist in this tree.
`pnpm typecheck` (admin-console) reports one error in an untouched file, `playground-live-transcription/api/use-live-stt-session.ts(426,11) TS2353 maxEpisodeMs` — `maxEpisodeMs` exists in `packages/agentic-sdk-v2` source (BUG-066), so the worktree's built `@arcaai/vox` dist is stale; not caused by this change.
**Open:** F-3 was seen on the deployed build. Next step for whoever owns it: check which commit the cluster's admin-console runs, and look at hover/focus styling of the Guardrails trigger (`focus-visible`/`hover:text-foreground` in `packages/ui/.../tabs.tsx`) if it still reproduces.

## Change History
- 2026-10-31 ticket opened; guard test written, passes (not RED); status Review.
