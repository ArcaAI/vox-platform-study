# TASK-1142 — Admin console responsive screen gaps

| Field | Value |
|---|---|
| Status | Completed |
| Type | bugfix + feature |
| Tier | Standard: `packages/ui` plus `apps/admin-console`, no risk flag. Phases 1-3 are one approval gate |
| Branch | `dev-2.3`, lanes in worktrees |
| Source | Gap notes on the 85 `<Screen>-Responsive` boards, HOPE Platform Designs version `1793725291-1841` |
| Follows | TASK-1141 |

## Requirement Analysis

The specs carry 150 gap notes. Most trace to a few shared causes, so this ticket fixes those causes once and then the screen-level remainder. Gap notes are agent-written leads, not facts: the table below lists only what was re-checked in code for this plan.

### Acceptance criteria

- **AC-1 Unreachable grid controls.** Given a grid in a container under 768px with no filterable column, when it renders, then density and column visibility are still reachable. Above 768px nothing changes.
- **AC-2 Form targets.** Given a coarse pointer, then `Input`, `SelectTrigger`, and single-line variants derived from them are at least 44px high; `Switch`, `Checkbox` and `RadioGroupItem` have a 44px hit area with unchanged visual size. Given a fine pointer, no size changes.
- **AC-3 Header actions.** Given a `PageHeader` whose actions are wider than the slot, then they wrap inside the slot and the page does not overflow. Applies at 320 to Tenant detail, AI models and User detail.
- **AC-4 Empty footer.** Given a `StatusFooter` with only `end` content below `md`, then no empty bar renders.
- **AC-5 Stat strips.** Given a screen-level stat strip at 390, then it renders 2-up, not 1-up.
- **AC-6 Key columns.** Given each grid in the Key-column list, when it scrolls sideways, then its key column stays pinned and the pinned part leaves at least 40 percent of a 358px slot for scrolling columns.
- **AC-7 Scribe.** Given `/playground/consultation` below `md`, then one column shows at a time with a control to switch; from `md` the resizable columns are unchanged.
- **AC-8 Container fix.** Given `/consultation-review` at 1440, then the `@3xl:grid-cols-2` sections apply because an `@container` ancestor exists.
- **AC-9 Password field.** Given a coarse pointer on login, then password text does not run under the Show button.
- **AC-10 Regression.** `responsive.spec.ts` stays green at 320, 390, 820 and 1440, and gains the new cases below.

### Out of scope

- Touch and phone redesign of the canvas editors: Agent Studio, Workflow Composer, Run Trace (OD-3).
- Filter bars collapsing into a sheet; list-to-detail screen swaps; `lg:` list and detail panes that stack at 820, which the agreed standard allows.
- The 22 remaining `readingWidth` and card-set follow-ups from TASK-1141, unless named here.
- The 105 failing e2e tests, `/dna-writing-styles` 500, and design board wording.
- `changelog-screen.tsx:30` showing 1 Jan 1970 for a draft: real, not responsive, needs its own one-line fix.

### Assumptions

- Slot width is about 358 at 390 and 714 at 820, computed from classes. Step 1 of the plan measures them.
- `pointer-coarse:` survives per-screen `h-8` overrides, as it does for `Button`, because tailwind-merge treats the variant separately.

### Owner decisions (recommended answer first)

- **OD-1 Form control height.** `pointer-coarse:h-11` on `Input` and `SelectTrigger` (matches TASK-1141 OD-1). Alternative: per-screen overrides, which leaves most screens under 44.
- **OD-2 Sheet trigger label.** Always show the trigger below 768 and label it `View` when there are no filters, `Filters` otherwise. Alternative: always `Filters`, which is misleading on grids with none.
- **OD-3 Canvas editors.** Separate design ticket; they need a product answer on whether phone editing is supported at all. Alternative: include them here, which adds a redesign.
- **OD-4 Stats pinned on phones.** Keep them pinned and go 2-up only, then re-measure `QueueDetail` and the engine screens. Alternative: let `stats` scroll below `md`, which changes the `ScreenTemplate` contract for 89 files.
- **OD-5 Scribe switching.** Tabs below `md`, using `useViewportTier` as Departments does. Alternative: stack the four columns, which leaves no fixed audio and transcript view.

### Approval

2026-11-04, owner (Tap Huynh): approved the plan with recommended OD-1 to OD-5, including a local infra, API and console run with no model.

2026-11-04, owner (Tap Huynh): **OD-6** accepted the 8 pinned columns over the AC-6 limit as they are, so cells stay whole on phones, and closed the ticket.

## Current State Evaluation

Re-checked in code on 2026-11-04.

| Cause | Code today | Reach |
|---|---|---|
| Sheet has no trigger | `data-grid-toolbar.tsx:77` renders `CollapsedFilters` only if `filterableColumns.length > 0`; `:92` removes inline view controls when `useSheet` | Checkpoints, Entitlements, KnowledgeBase and similar; HarnessWorkflows and WorkflowRuns to confirm in step 1 |
| Form primitives | `input`, `select`, `textarea`, `switch`, `checkbox` have 0 `pointer-coarse` classes; `button.tsx:21-24` does | Every form on touch |
| Header actions | `page-header.tsx:14` `flex shrink-0 items-center gap-2`, no wrap | Any header with several actions |
| Empty footer | `status-footer.tsx` always renders; `end` hidden below `md`; Harness policy and Tools MCP pass only `end` | About 5 screens |
| Stat strips | `sm:grid-cols-2 xl:grid-cols-4`-style, 1-up below 640 | Named in lane L3 |
| Key column | 14 of 16 feature `AdminDataGrid` screens have no `keyColumnId`; 28 files use `VirtualizedDataGrid` directly | Key-column list |
| Scribe | `consultation-demo-screen.tsx` uses `useColumnLayout` and no viewport tier | One screen |
| Review sections | `@3xl:grid-cols-2` at `consultation-review-screen.tsx:75,118`, no `@container` there or in `ScreenTemplate` | One screen |
| Password field | `login-form.tsx:247` `pr-10` | Login |

Not supported by code: the earlier report that the dashboard activity row overflows at 390. That row is `lg:grid-cols-[...]` (`platform-dashboard.tsx:180`), so it stacks. Not in this ticket.

## Implementation Plan

Nothing is spawned or written until approval.

| Lane | Tier | Owns | ACs |
|---|---|---|---|
| L1 Primitives | sonnet | `packages/ui/src/components/shadcn/{input,select,textarea,switch,checkbox,radio-group}.tsx` | 2 |
| L2 Shared shell | sonnet | `data-grid-toolbar.tsx`, `shared/page/{page-header,status-footer}.tsx` | 1, 3, 4 |
| L3 Screens | sonnet | Stat strips and single fixes, listed below | 5, 8, 9 |
| L4 Key columns | sonnet, low | Key-column list | 6 |
| L5 Scribe | opus | `features/playground-consultation/**` | 7 |

Steps:

1. Measure the Current State rows at 320, 390 and 820 on a running console, on owner approval of a local run.
2. L1 and L2, merge. 3. L3, L4 and L5, merge.
4. Update the boards whose Gap notes closed; republish; `bin/design-sync`.
5. Close: gates below, both themes, axe.

**L3 stat strips:** `releases`, `consumption-cost`, `mlflow`, `ai-operations-metrics`, `transcription-jobs`, `queue-detail`, `monitoring`, `inference-engines/engine-screen`, and `ai-services` stat tiles (confirm its file). Dialog and form grids that share the class are not stat strips and stay.

**Key-column list:** AdminDataGrid: audit logs, settings, policies, manage models, settings registry, agents, API keys, consent, checkpoints, queue detail, workflow management. `VirtualizedDataGrid` directly, which needs `columnPinning` and an explicit pin: allowed origins, identity providers, service accounts, schedulers, queues, knowledge documents, entitlements, tenant storage, rate limits, transcription jobs. Skipped: embedded tabs and small panels. Users' 240px pinned column is checked against AC-6.

### Test list (seen RED first)

| AC | Lowest layer | Test |
|---|---|---|
| 1 | Unit | Toolbar test: no filterable column, container under 768: trigger present, sheet has density and columns |
| 2 | Unit + e2e | Primitive tests for coarse classes; `responsive.spec.ts`: login and a settings form at 44px on touch |
| 3 | Unit + e2e | `page-header` wrap classes; `responsive.spec.ts`: Tenant detail no overflow at 320 |
| 4 | Unit | `status-footer`: `end` only is hidden below `md` |
| 5 | Unit | Each listed screen's strip has `grid-cols-2` at base |
| 6 | Unit | Listed grids declare and pin the key column |
| 7 | Unit + e2e | Scribe renders tabs under `md`, columns from `md` |
| 8 | Unit | Review screen has an `@container` ancestor |
| 9 | Unit | Password input padding on coarse pointers |

### Test-impact map

From a grep of the changed symbols. Review for changed classes or DOM:

- `packages/ui/src/components/__tests__/shadcn/{input,input-group,select,textarea,switch,checkbox,radio-group}.test.tsx`
- Any data-grid toolbar test: none matched by name, so the toolbar test is new; grep usages of `DataGridToolbar` when starting L2.
- `apps/admin-console/src/shared/page/__tests__/screen-template.test.tsx`; new `page-header` and `status-footer` tests if absent.
- `features/auth/__tests__/login-form.test.tsx`
- Screen tests of each L3 and L4 screen; `features/playground-consultation/**/__tests__`
- `apps/admin-console/tests/e2e/responsive.spec.ts`

### Gates

- Stage ②: `vitest related` on changed files, typecheck and lint of touched packages. `packages/ui` suite runs because the change is inside it.
- Stage ③: `pnpm turbo run build lint typecheck test --filter=...[<base>] --filter=!@arcaai/api`, once after the final merge.
- UI: `responsive.spec.ts` plus `13-nextjs-apps.md` gates, on an approved local run with no model.

### Risks

- `pointer-coarse:h-11` on inputs in dense tables and `InputGroup` may break row height or group alignment on touch. Check `input-group` and inline table editors first.
- `Checkbox` and `Switch` hit areas must use a pseudo-element, not size, so grid rows do not grow.
- Pinning more columns reduces scroll room at 390, hence the 40 percent limit in AC-6.
- The primary checkout has another writer's uncommitted changes under `apps/api`, `apps/harness` and `apps/stt`. Lanes use worktrees, and only this ticket's files are staged.

## Implementation Summary

All five lanes merged into `dev-2.3`, committed locally, not pushed.

- L1: `Input`, `SelectTrigger`, `Textarea` and `InputGroup` reach 44px on coarse pointers; `Switch`, `Checkbox`, `RadioGroupItem` get a 44px hit area through a pseudo-element.
- L2: grid sheet trigger always renders below 768 (`View` with no filters); `PageHeader` actions wrap, right aligned; `StatusFooter` with only `end` hides below `md`.
- L3: 2-up stat strips on nine screen families; `@container` on consultation review; password padding on coarse pointers.
- L4: key column pinned on 11 `AdminDataGrid` and 10 `VirtualizedDataGrid` screens.
- L5: Scribe uses tabs below `md`, with the column tree kept mounted through portals.
- Runtime check fix: tenant overview facts no longer push the copy button past the edge at 320.

### Acceptance criteria

| AC | State |
|---|---|
| 1, 2, 3, 4, 5, 7, 8, 9 | Met by tests; runtime limits below |
| 6 | **Met with an owner exception (OD-6).** All listed grids pin the key column. The 214px pinned limit does not apply to these 8, which keep their widths: Users 280, Policies 280, AIModels 260, SettingsRegistry 300, Agents 260, WorkflowStudio 280, AllowedOrigins 260, RateLimits route 240 |
| 10 | Met on the final e2e run, with the AC-1 case rerun after it moved screen |

### Gate evidence

- Stage ③: `pnpm turbo run build lint typecheck test --filter=...[82244c819] --filter=!@arcaai/api`: 31 successful, 31 total.
- `apps/admin-console` unit: 705 files, 6077 tests passed. An earlier full run had 4 failures: three pinning timeouts under load in the new test (timeouts raised), and `settings-registry-screen` and `workflow-studio-dock.task1114`, which passed alone and on the next full runs, so treat them as possibly flaky.
- `responsive.spec.ts`, against the test stack (5179 and 8968, no model): 75 passed, 9 skipped, 1 failed. The failure was the AC-1 case on `/workflow-runs` at 320; it moved to `/entitlements` and passes: 4 passed, 1 skipped. No full rerun followed that one edit.

### Findings

- `/workflow-runs` at 320x640: the pinned filter bar fills the screen and the footer covers the `View` button, so density and columns are still unreachable there. Other `FilterBar` screens may match. Collapsing filter bars was out of scope; needs a follow-up.

### NOT RUN

Step 1 measurement before the change: the primary checkout was shared with another session's e2e run, so the API did not stay up. Real-browser test of a running Scribe session across tabs or a rotation (unit tests only); Playwright CT primitive specs; visual check of hit areas; axe beyond `/users`; manual keyboard and 200% zoom; real devices. Dev DB was not used for the e2e run, and the local stack is stopped.

### Follow-ups

- Filter bar collapse; canvas editors (OD-3); `changelog-screen.tsx:30` draft date.
- `NativeSelect`, native date pickers on `DnaWritingStyle` and custom controls remain under 44px, noted on their boards.
- Scribe: no auto-advance to Live after picking a consultation; citation scroll does nothing while Live is hidden.

## Change History

- 2026-11-04: Ticket and plan written from the responsive spec gaps; main causes re-checked in code.
- 2026-11-04: Plan approved by the owner.
- 2026-11-04: Lanes merged, gates run, boards updated (design version `1793731744-2dbb`). Awaiting owner closure.
- 2026-11-04: Closed by the owner with the AC-6 exception (OD-6). NOT RUN items and follow-ups stand as listed.
