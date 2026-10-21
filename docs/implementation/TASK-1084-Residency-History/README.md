# TASK-1084 — Residency History

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Model residency has no history: no audit trail of load/unload/pin/policy changes and no time series of what was loaded when (TASK-1080 C4 audit; F02 runtime pin + TTL missing from the catalogue DTO).

## Current State Evaluation
Residency operations exist (`POST load|unload`, `PUT pins`, policies, `GET operations/:id`) and emit sys-events; catalogue DTO has no `adminPinned`/TTL.

## Implementation Plan
1. Backend: `GET admin/model-residency/history?modelKey&from&to` from the audit/sys-event log (who, action, reason, outcome, duration); add `adminPinned` and `pinExpiresAt` to the catalogue DTO (closes C4 F02). 2. Console: History tab in the residency drawer + true Pin/Unpin bound to runtime state. Best practice: history is read-only and paginated (keyset); times in local time with relative recent; reasons shown verbatim.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend history + DTO | `hope-lane-deep` | sonnet, high |
| Console tab + pin binding | `hope-lane` | sonnet |
| Review (truth-match) | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary

**No new store.** Every residency command and policy write is already an audit record: `ModelResidencyService.audit()` broadcasts a `ResourceUpdated` on `ResourceType.ModelResidencyPolicy` whose `data.action` names it (`model-residency.load|replace|unload|pin|unpin|link|default-device|suggestion.dismiss`, `….load|replace.succeeded|failed` with `loadSeconds` / `error`, the controller's `policy.unload|pin|unpin`), and policy create / update / delete are the ordinary CRUD audit of the resource. The history is a read of that `AuditLog` trail (tenant `SYSTEM`).

**Backend**
- `GET admin/model-residency/history?modelKey&service&from&to&cursor&limit` — `ModelResidencyHistoryController` (sibling of `ModelResidencyController`, same class gate: `@ForbidApiKey`, `manage:ModelResidencyPolicy`, `svc:admin:model-residency:manage`) over `ModelResidencyHistoryService` (new, `IModelResidencyHistoryService`). Platform admin only, imperatively, row-independent, first (403 for a tenant admin or a working tenant). Read-only; reading the audit log is not itself audited.
- Keyset paging over the audit rows' `(createdAt, id)` (`common/cursorPagination.ts`). `modelKey` / `service` live inside the envelope-encrypted payload, so they are applied after `AuditLogEncryptionService.decryptIntoEntity`; a page scans up to 5 × 100 rows and the cursor is the last row *consumed* (no skip / repeat). A sparse filter can return a short page with `hasMore: true`.
- Row: `id, at, actor{kind user|service_account|system, id, displayName}, action, service, modelKey, device, reason (verbatim), outcome, detail (failure message), durationMs (finished loads), operationId`. `modelKey` = the audit record's `modelRef`; link / policy rows are resolved from `aiModelId` through `refFor(service, row)`.
- `updatePolicy`'s audit event now also carries `aiModelId` + `service` (additive), so a policy change can be attributed to a model.
- Catalogue: `residency.adminPinned` (any copy carries an operator pin) and `residency.pinExpiresAt` (from the agent report's optional `pin_expires_at`; the latest across pinned copies, only when every pinned copy reports one). **The runtimes hold a pin until it is released or the model unloads and report no expiry today, so `pinExpiresAt` is `null` until an agent starts reporting one** — the field and the console are wired for it. Closes TASK-1080 C4 F02.
- Contract fixture `tests/contracts/model-residency-catalogue.fixture.json` gained the two `residency` keys; the five artifacts (`openapi.json`, `route-manifest.json`, portal admin + business, vox-node `gen:admin`) were regenerated.

**Console (`features/model-residency`)**
- Drawer: Overview / History tabs (`TabsList variant="line"`; the tabs context wraps the drawer, body unchanged). History = `ResidencyHistoryTab` — table (When · Action · By · Reason · Result), local time with a relative form inside 24 h (absolute beside it, `<time dateTime>`), older entries as a local date, reasons and failure text verbatim, duration, skeleton / empty / error+retry states, "N entries" count and **Load more** following `nextCursor`. Fetched only when the tab is opened.
- Pin / Unpin bound to `residency.adminPinned`: pinned → "Pinned on the running service — until <local time> | no expiry …" + **Unpin** (`pinned:false`); not pinned → **Pin on running service**. A keep-policy `always` still shows the "Always-loaded policy" text and offers no unpin (released through the policy; an enforcing controller would re-pin).

**Tests (all new files; nothing existing edited except the contract fixture)**
- applications: `model-residency-history.task1084.test.ts` (17), `residency-catalogue.task1084-pin.test.ts` (6), `model-residency.policy-audit.task1084.test.ts` (1).
- api: `model-residency-history.controller.task1084.test.ts` (10).
- admin-console: `residency-history-tab.task1084.test.tsx` (9), `residency-history-display.task1084.test.ts` (7), `model-detail-drawer.history-pin.task1084.test.tsx` (12).

**Known limits / follow-ups**
- Historic policy-update audit rows (before this change) lack `aiModelId`, so they carry no `modelKey` and are excluded from a model-scoped view.
- A service-account actor shows its id (no name lookup).
- `modelKey` / `service` filters rely on decrypting rows; the plaintext JSONB `data` is still retained (dual-read soak), but the reader does not depend on it.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — implemented (backend history route + pin state on the catalogue, console History tab + Unpin); status Review.
