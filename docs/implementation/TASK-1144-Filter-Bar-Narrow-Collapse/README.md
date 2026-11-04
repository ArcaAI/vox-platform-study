# TASK-1144 — Collapse pinned filter bars on narrow viewports

| Field | Value |
|---|---|
| Status | Completed |
| Type | bugfix |
| Tier | Standard: `apps/admin-console` only, no risk flag |
| Branch | `dev-2.3`, merged from worktree branch `agent/modest-cohen-ad7368` in `2dd317d9d` |
| Source | TASK-1142 Findings: `/workflow-runs` at 320x640 |
| Follows | TASK-1142 |

## Requirement Analysis

At 320x640 on `/workflow-runs`, the pinned filter bar fills the screen and the footer covers the grid's `View` button, so density and column controls cannot be reached. TASK-1142 moved its AC-1 e2e case to `/entitlements` for this reason.

### Acceptance criteria

- **AC-1 Reachable.** On `/workflow-runs` at 320x640 and 390x844, the filters, the `View` button and the grid are all reachable, and the page has no page-level horizontal scroll.
- **AC-2 One control.** Below 768px viewport width, a collapsible `FilterBar` shows one `Filters` button, with a count of active filters, in a single row. The filters open in a bottom sheet.
- **AC-3 Result count stays visible.** `Showing x of y` stays on the bar when collapsed, in its live region.
- **AC-4 Desktop unchanged.** At 768px and wider the DOM and layout of every `FilterBar` are as before.
- **AC-5 No lost input.** Text typed in `FilterSearch` is applied if the sheet closes inside the 300ms debounce.
- **AC-6 E2E.** `responsive.spec.ts` covers `/workflow-runs` again.

### Out of scope

- `FilterBar`s that are not pinned (table below): they scroll with their content.
- `departments-screen.tsx` and the consultation activity filters: they do not use `FilterBar`.
- Phones in landscape at 768px or wider, for example 844x390: the bar stays inline (about 118px on touch). Recorded as a known limit, not fixed here.

## Current State Evaluation

### Who uses `FilterBar`

Heights are from a scratch model in a real browser that copies the bar's gaps, padding and control sizes. They are **not** measured on the running console, because no HOPE stack was up (port 5179 was answering, but that server belongs to another project). Touch controls are 44px, pointer controls are as declared.

| Screen | Slot | Controls | 320 touch | 390 touch | 320 pointer | 390 pointer | Decision |
|---|---|---|---|---|---|---|---|
| `workflow-runs-screen.tsx:214` | pinned toolbar, `fill` | 3 selects, 2 dates, 1 switch | 316px, 6 rows | 316px, 6 rows | 236px | 236px | Collapse |
| `harness-workflows-screen.tsx:168` | pinned toolbar, `fill` | search, 2 selects, count | 206px, 4 rows | 150px, 3 rows | 158px | 118px | Collapse |
| `harness-observability-screen.tsx:99` | pinned toolbar, `scroll` | search, 2 selects, hint | 202px, 4 rows | 146px, 3 rows | 154px | 114px | Collapse |
| `changelog-screen.tsx:90` | pinned toolbar, `scroll` | search, select, count | 150px, 3 rows | 118px, 2 rows | 118px | 86px | Collapse |
| `rate-limits-screen.tsx:484` | inside content | search, 2 selects, count | 206px, 4 rows | 150px, 3 rows | 158px | 118px | Keep: not pinned |
| `rate-limit-rules-panel.tsx:287` | inside content | 1 select, `New rule` | 62px, 1 row | 62px, 1 row | 46px | 46px | Keep: not pinned, and a sheet would hide the primary action |

### Height budget on `/workflow-runs` at 320x640 (estimate)

Top bar about 56, content padding 32, page header about 160 (title, wrapped meta, `Refresh`), gap 16, filter bar 316, gap 16, footer with its gap 48. That is about 644px of 640, which leaves the grid nothing and matches the finding. Collapsed, the bar is 62px and the grid gets about 250px for its toolbar, rows and pagination.

### Why collapse rather than scroll

- A `fill` screen hands its height to the grid, which owns its scroll. Letting the toolbar scroll would need an outer scroll around the grid, and rule 11 bans nested scroll areas.
- Collapsing matches the bottom sheet the grid toolbar already uses below 768 (`data-grid-toolbar.tsx:184`), so the phone pattern stays the same.

### Why viewport width and opt-in

- The cause is the viewport's height budget, and the owner's standard for AC-4 is that desktop stays the same. A container measure would also collapse the bar at 820 and 1024, where the sidebar narrows the content but height is not short. `useIsMobile` from `@arcaai/ui` is already used in the console and has the same 768 threshold.
- A `collapsible` prop leaves the two `rate-limits` bars untouched.

## Implementation Plan

Tests first. Each step is checked before the next.

| # | Change | File | Check |
|---|---|---|---|
| 1 | Failing unit tests: narrow collapses and opens a sheet; count badge; `Showing x of y` stays; wide stays inline; not `collapsible` stays inline when narrow; search draft applied on unmount | `src/shared/data/__tests__/filter-bar.test.tsx` (new) | Red |
| 2 | `FilterBar` gains `collapsible` and `activeCount`. Below 768: `Filters` button plus badge, bottom `Sheet` titled `Filters`, children stacked, same sheet sizing as the grid | `src/shared/data/filter-bar.tsx` | Green |
| 3 | `FilterSearch` applies a pending draft on unmount | `src/shared/data/filter-bar.tsx` | Green |
| 4 | Pass `collapsible` and `activeCount` on the four pinned screens | the four screen files above | Screen tests still pass |
| 5 | E2E: `/workflow-runs` below 768 reaches the filters, `View` and the grid with no horizontal scroll, and `View` does not overlap the footer; at 820 and 1440 the filters stay inline. Axe scan with the sheet open | `tests/e2e/responsive.spec.ts` | Needs the test stack, see below |

`useIsMobile` calls `window.matchMedia`, which jsdom does not provide. If existing screen tests lack a mock, step 4 adds one in the shared test setup rather than in each test.

### Verification

- `pnpm --filter @arcaai/admin-console test`, `typecheck`, `lint`, `build`.
- `responsive.spec.ts` needs the HOPE test stack, which needs the owner's explicit go-ahead. Its web port, 5179, is currently taken by another project's server, so that has to be cleared or the port overridden.

## Implementation Summary

`FilterBar` gained `collapsible` and `activeCount`. Below 768px a collapsible bar shows one `Filters` button with a count, and the filters open in a bottom sheet. `FilterSearch` now applies a pending draft when it unmounts. The four pinned screens opt in.

### Files changed

- `apps/admin-console/src/shared/data/filter-bar.tsx`
- `apps/admin-console/src/shared/data/__tests__/filter-bar.test.tsx` (new)
- `apps/admin-console/src/features/workflow-runs/components/workflow-runs-screen.tsx`
- `apps/admin-console/src/features/harness-ops/components/harness-workflows-screen.tsx`
- `apps/admin-console/src/features/harness-ops/components/harness-observability-screen.tsx`
- `apps/admin-console/src/features/changelog/components/changelog-screen.tsx`
- `apps/admin-console/tests/e2e/responsive.spec.ts`

No migrations or API changes. The matchMedia mock the plan allowed for was not needed, because happy-dom provides it.

### Live measurements

Measured on this worktree's console (`next dev` on 5286) against the test gateway on 8968, signed in as the super admin with a working tenant, so the `Acting on` banner is showing.

| Screen | Viewport | Bar before | Bar after | Grid before | Grid after | Horizontal overflow |
|---|---|---|---|---|---|---|
| `/workflow-runs` | 320x640 touch | 316px | 62px | 2px | 68px | 0 |
| `/workflow-runs` | 390x844 touch | 316px | 62px | 58px | 312px | 0 |
| `/workflow-runs` | 1440x900 | 84px | 84px | 440px | 440px | 0 |
| `/changelog` | 320x640 touch | not measured | 62px | no grid | no grid | 0 |
| `/changelog` | 390x844 touch | not measured | 62px | no grid | no grid | 0 |
| `/changelog` | 1440x900 | not measured | 54px | no grid | no grid | 0 |

Before the fix at 320x640, the footer's top edge was at 644px, below the 640px viewport.

### Evidence

- Unit: `pnpm --filter @arcaai/admin-console test`: 723 files, 6428 tests passed. The new `filter-bar.test.tsx` failed 3 of 6 before the code, and all 6 pass now.
- `typecheck`, `lint` (`--max-warnings 0`) and `build`: clean. Prettier is clean on `filter-bar.tsx`, its test and the lines added here. It still flags older lines in `workflow-runs-screen.tsx`, `harness-workflows-screen.tsx` and `responsive.spec.ts`, which were left alone.
- `responsive.spec.ts` at 320, 390, 820 and 1440: 80 passed, 13 skipped by design.
- Red check: with `collapsible` removed from `/workflow-runs`, the new 320 case failed with `Received: viewport ratio 0`. Restored and rerun afterwards.
- One-off checks at 320, not kept in the suite: axe in dark with the sheet open found no violations; focus returns to `Filters` on Escape; choosing a filter updates the URL; two filters in the URL show `2` on the button; text typed in the `/changelog` sheet and closed at once reached the URL as `version=2.3`.

### Known limits

- **Harness screens not checked live.** `/harness/workflows` and `/harness/observability` answer `Page not found` on this test tenant, consistent with `console.workflowHarness.enabled` being off there. Their unit suites pass and they use the same component, but their collapsed layout has not been seen in a browser.
- **The grid is still small at 320x640.** It gets 68px with the `Acting on` banner showing, which is about one row, and the empty-state icon is clipped. Rows scroll inside it, so it is reachable. Giving it more room means changing the page header or the banner, which this ticket does not touch.
- **The gateway came from the primary checkout.** It was already running, so it was reused and the database was not reset. This change is console-only.
- **Port note.** Port 5179, which TASK-1142 used, is held by another project on this machine. Local runs need another port through `ADMIN_CONSOLE_URL`.
- **Manual pass.** The 200% zoom and screen-reader passes from the `web-accessibility` skill were not run.

## Change History

- 2026-11-04: Ticket opened with audit and plan.
- 2026-11-04: Implemented and verified on the worktree branch. `/workflow-runs` is back in `responsive.spec.ts`. The heights in Current State came from the scratch model; the live table above confirms the 316px figure.
- 2026-11-04: Merged into `dev-2.3` on the owner's instruction (`2dd317d9d`, not pushed). Post-merge gates in `apps/admin-console`: 723 test files and 6428 tests passed; typecheck, lint and build clean. `responsive.spec.ts` was not rerun after the merge; the four commits it picked up do not touch these files.
