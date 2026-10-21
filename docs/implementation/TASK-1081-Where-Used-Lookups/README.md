# TASK-1081 — Where Used Lookups

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Admins can't see what depends on a prompt template, document template or AI model before changing, deleting or unloading it. Audits: TASK-1080 C5 F22 (prompt delete confirm admits it can't tell), document templates (no where-used), C4 F27 (BYO model removal uses `GET admin/ai-models/:id/usage`, which covers models only).

## Current State Evaluation
Only `GET admin/ai-models/:id/usage` and `GET admin/agents/:slug/versions/:n/usage` exist. Prompt templates are pinned by agents (`instruction` fragments, `promptTemplateId`), department slots and workflow `core.agent` prompt pins (`PUT …/nodes/:nodeId/prompt`); document templates by tenant default + consultation context schemas.

## Implementation Plan
1. Backend: `GET admin/prompt-templates/:id/usage`, `GET admin/document-templates/:id/usage` → `{ count, agents[], workflows[], departments[] }` (tenant-scoped, 404-over-403, read ability on the resource); one repository query per relation, no N+1; e2e cross-tenant spec. 2. Console: show counts + names in delete/deprecate/unpublish confirms and a "Used by" section in each drawer (C5 F22, document templates, models). Best practice: show consequences before a destructive action (Nielsen 5), never block on a failed lookup — say it could not be checked.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Discovery (relations map) | `hope-scout` | haiku |
| Backend routes + tests | `hope-lane-deep` | sonnet, high |
| Console confirms + drawers | `hope-lane` | sonnet |
| Review (security/tenancy) | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
