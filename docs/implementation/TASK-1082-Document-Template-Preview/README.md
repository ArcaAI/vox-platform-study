# TASK-1082 — Document Template Preview

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
No preview of a document template with sample data, and no backend view of the compiled schema (TASK-1080 C5 F32). Today's version compare is client-side only.

## Current State Evaluation
Document templates hold section shapes (JSON schema per section) compiled at publish. Owner rule: template STRUCTURE is frozen — a preview must never write or change a template.

## Implementation Plan
1. Backend: `POST admin/document-templates/:id/preview` `{ versionNumber?, sample? }` → compiled schema + rendered skeleton (section headings, field types, required markers); dry-run only, no model call (a filled-in example is generated from the schema, not an LLM). 2. Console: Preview tab in the drawer, side-by-side pinned vs draft, uses the existing CodeEditor (read-only) and the shape diff. Best practice: preview before publish (Nielsen 1, 5); skeleton loading; keyboard-accessible tabs.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend preview route | `hope-lane` | sonnet |
| Console preview tab | `hope-lane` | sonnet |
| Review (UX/a11y) | `hope-reviewer` | sonnet, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
