# TASK-1141 — Admin console responsive gaps

| Field | Value |
|---|---|
| Status | Completed |
| Type | feature |
| Tier | Standard: `packages/ui` plus `apps/admin-console`, no risk flag. Phases 1-3 are one approval gate |
| Branch | `dev-2.3` |
| Design source | HOPE Platform Designs, Shared Layouts page: `Responsive-*` boards, `~/agent-hub/designs/hope-v2/platform-console/` at version `1793685048-d42c` |
| Standard | `.claude/skills/responsive-web-design/SKILL.md`, `.claude/rules/11-ux-ui-principles.md` |

## Requirement Analysis

Close the gaps between the admin console and the responsive standard marked on `Responsive-Matrix`. Breakpoints stay the Tailwind defaults and the three tiers in `use-viewport-tier.ts`.

### Acceptance criteria

- **AC-1 Touch targets.** Given a coarse pointer, when the top bar and primary buttons render, then each hit area is at least 44px. Given a fine pointer, then sizes do not change.
- **AC-2 Tabs.** Given a tab list wider than its slot, at any width, then the list scrolls inside itself, the page does not scroll sideways, and the active tab is scrolled into view.
- **AC-3 Top bar.** Given a 320px viewport and an elevated session with a working tenant, then the top bar does not overflow and every control stays reachable.
- **AC-4 Safe areas.** Given a device with insets, when the top bar, status footer or a bottom sheet touches a screen edge, then it is padded by the matching `env(safe-area-inset-*)`.
- **AC-5 Sheet height.** Given a mobile browser toolbar that resizes, when a drawer or bottom sheet is open, then its height uses `dvh`. The shell stays `h-svh`.
- **AC-6 Key column.** Given a data grid that scrolls sideways, then a screen-declared key column stays pinned. Screens that declare none keep today's behaviour.
- **AC-7 Reading width.** Given a viewport of 1536 or wider, when a screen opts in as a reading or form surface, then content is capped and aligned with its page header. Data grids remain full width.
- **AC-8 Cards.** Given the shared card sets listed in the plan, when a set renders in any slot width, then its columns follow its container, not the viewport.
- **AC-9 Three panes.** Given 768-1279, when a `xl:` 3-column screen renders, then it shows two panes or a drawer, not one long stack. Departments already does this and is the reference.
- **AC-10 No page overflow.** Given 320, 390, 820 and 1440, when the core screens render, then the document has no horizontal scroll.

### Out of scope

- Design tokens, the breakpoint scale, a data grid card view and redesigning any screen.
- Hover-only action audit, per-screen Core Web Vitals work and raw-table screens, which become a follow-up if the audit in step 6 finds failures.

### Assumptions

- Matrix cells were derived from code reading. Slot widths are computed, so AC-3 and AC-10 start by measuring the running app.
- `h-svh` on `SidebarInset` is correct for this app-style shell, so the `min-h-svh` rule does not apply to it.

### Owner decisions (recommended answer first)

- **OD-1 Button size.** Raise to 44px on coarse pointers only (`pointer-coarse:`) and keep 36px and 28px on fine pointers. Alternative: 44px everywhere, which changes every screen's density. The `Responsive-*` boards currently read as the alternative and would be corrected.
- **OD-2 Hidden columns.** No automatic hiding: keep sideways scroll, a pinned key column and the existing column picker. Alternative: priority-based hiding, which adds a column contract to 24 grid screens and can hide data silently. The 1024 and 1280 boards would be corrected.
- **OD-3 Reading width.** Opt-in `ScreenTemplate` prop, `max-w-5xl`. Alternative: a shell-wide cap, which would also constrain grids.
- **OD-4 Top bar overflow.** Below `sm`, move the tenant control and theme toggle into `UserMenu`, and keep the trigger, breadcrumb and account button visible. Alternative: icon-only tenant button that still shows the tenant badge.
- **OD-5 Delivery.** One ticket with four lanes. Alternative: separate tickets per lane.

### Approval

2026-11-03, owner (Tap Huynh): approved the plan with recommended OD-1 to OD-5: coarse-pointer 44px only; no automatic column hiding; opt-in `max-w-5xl`; tenant and theme controls move into `UserMenu` below `sm`; one ticket, four lanes.

Step 1 measurement against a running app is deferred: owner rule forbids starting local HOPE without an explicit ask, because the stack also loads a model. It is reported as NOT RUN unless the owner allows a local console.

## Current State Evaluation

| Gap | Code today |
|---|---|
| Targets | `button.tsx:21-25` (`h-9`, `h-7`, `size-9`); `SidebarTrigger` `size-7` in `sidebar.tsx:241` |
| Tabs | `tabs.tsx` has no overflow handling; 4 of 52 files add `overflow-x-auto` by hand |
| Top bar | `site-header.tsx` right cluster has no breakpoint logic |
| Safe areas | None on `site-header.tsx` or `status-footer.tsx`; `viewport-fit` not set in `app/layout.tsx` |
| Sheets | No `dvh` in admin-console; `DetailDrawer` uses `h-svh` |
| Key column | `columnPinning` is per screen with no default |
| Width | Shell has no max-width |
| Cards | `lg:grid-cols-2` 29 uses, `md:grid-cols-2` 8; bare `grid-cols-3` remains 3-up at 320 |
| 3-col | `xl:` grids stack to one column below 1280; Departments is the exception |
| E2E | `playwright.config.ts` has only Desktop Chrome projects |

## Implementation Plan

Nothing is spawned or written until approval. Build order is `packages/ui`, then shell, then grid, then screens.

| Lane | Tier | Owns | ACs |
|---|---|---|---|
| L1 Primitives | sonnet, medium | `packages/ui/src/components/shadcn/{button,tabs,sidebar,sheet}.tsx` | 1, 2, 5 |
| L2 Shell | sonnet, medium | `apps/admin-console/src/shared/layout/*`, `shared/page/*`, `app/layout.tsx`, `playwright.config.ts` | 1, 3, 4, 7, 10 |
| L3 Grid | sonnet, low | `packages/ui/src/components/data-grid/*`, `shared/data/admin-data-grid.tsx`, per-screen key columns | 6 |
| L4 Screens | sonnet, medium | `features/**` card sets and `xl:` 3-col screens only | 8, 9 |

Frozen contract across lanes: `ScreenTemplate` gains one optional prop per OD-3; `AdminDataGrid` gains one optional key-column prop; every existing call site compiles unchanged. Lanes run in worktrees from `dev-2.3`, symlinking `node_modules` rather than running `pnpm install` in a nested worktree.

Steps:

1. Measure 320, 390, 820 and 1440 on the running app to confirm the gap list.
2. L1, merge. 3. L2 and L3 in parallel, merge. 4. L4, merge.
5. Correct the boards for OD-1 and OD-2, then change their Gap cells to Today.
6. Close: run the UI quality gates at each width in both themes and report anything new as a follow-up.

### Test list (seen RED first)

| AC | Lowest layer | Test |
|---|---|---|
| 1 | Unit | `button.test.tsx`: size variants carry coarse-pointer classes and fine sizes are unchanged |
| 2 | Unit + e2e | `tabs.test.tsx` overflow classes; `app-shell.spec.ts` active tab visible at 390 |
| 3 | E2E | `app-shell.spec.ts` at 320, elevated session: no overflow, controls reachable |
| 4 | Unit | `status-footer` and `site-header`: safe-area classes |
| 5 | Unit | Sheet and `DetailDrawer` height classes |
| 6 | Unit | `admin-data-grid.test.tsx`: key column pinned; absent prop unchanged |
| 7 | Unit | `screen-template.test.tsx`: capped only when opted in |
| 8 | Unit | Each converted set uses container variants |
| 9 | Unit | Converted screens branch by viewport tier, as Departments does |
| 10 | E2E | New `responsive.spec.ts`: core screens at four widths, `scrollWidth <= innerWidth` |

### Test-impact map

From a grep of the changed symbols. Review these for changed classes or DOM:

- `packages/ui/src/components/__tests__/shadcn/{button,tabs,select,toggle,menubar,navigation-menu}.test.tsx`
- `apps/admin-console/src/shared/page/__tests__/screen-template.test.tsx`
- `apps/admin-console/src/shared/data/__tests__/admin-data-grid.test.tsx`
- `apps/admin-console/src/shared/layout/__tests__/app-sidebar.test.tsx`
- `features/{users,tenants,queues,storage-browser,settings-registry,model-residency,prompt-templates}` screen tests, including `governance-tab` and `models-table`
- `features/playground-shared/components/__tests__/playground-frame.test.tsx`
- `apps/admin-console/tests/e2e/{app-shell,playground}.spec.ts`
- `packages/ui` is normally excluded from gates, but this change is inside it, so its suite runs.

### Gates

- Stage ②: `vitest related` on changed files, plus typecheck and lint of touched packages.
- Stage ③: `pnpm turbo run build lint typecheck test --filter=...[dev-2.3 base]`, once, after the final merge.
- UI screens: the `13-nextjs-apps.md` quality gates (runtime check, both themes, axe).

### Risks

- `pointer-coarse:` cannot be proven by unit tests alone, so `responsive.spec.ts` uses touch emulation.
- Tabs with `flex-1` triggers may change width once the list can scroll; the Tabs specimen and four existing overrides are the regression check.
- `@arcaai/ui` is shared, so check other consumers of `Button` for fixed-height layouts on touch.

## Implementation Summary

All four lanes merged into `dev-2.3`, committed locally, not pushed.

- L1 primitives: `Button` and `SidebarTrigger` coarse-pointer 44px; `TabsList` scrolls and keeps the active tab in view; `Sheet` uses `dvh`.
- L2 shell: tenant and theme controls in `UserMenu` below `sm`; safe areas; `viewportFit: cover`; `ScreenTemplate readingWidth`; `responsive.spec.ts` with four Playwright projects.
- L3 grid: `AdminDataGrid keyColumnId`, on Users and Tenants; an explicit unpin persists through `pinningCleared`.
- L4 screens: Playground LLM two-pane from `md`; six card sets on container variants.

### Gate evidence

`pnpm turbo run build lint typecheck test --filter=...[af039a3bb] --filter=!@arcaai/api`: 15 of 16 tasks successful; `@arcaai/ui#lint` failed on two Prettier warnings, fixed, then `pnpm --filter @arcaai/ui lint` passed. The full turbo run was not repeated after that formatting-only commit.

### Runtime evidence (2026-11-03, owner approved a local run)

Local infra, API and console on the dev DB. No model loaded and no AI services running.

- `responsive.spec.ts` at 320, 390, 820, 1440: final run 63 passed, 6 skipped, 0 failed. It found and led to fixes for pagination overflow and the `StatusFooter` end slot, which is now hidden below `md`.
- Full `chromium` e2e, once: 108 failed, 311 passed, 54 skipped. Triage by reading failures and the diff: 0 caused by this ticket, 39 environment (dev DB drift, feature gates, no worker), 67 stale specs or older code, 2 unknown (`tenants.spec.ts:51`, `:90`). No pre-ticket baseline was run, so this is an inference.
- Triage also found `/dna-writing-styles` returns 500 locally, cause untraced.
- Baseline comparison, `chromium` project, same specs, API and dev DB, run back to back: pre-ticket console (`af039a3bb`) 315 passed, 105 failed, 58 skipped; current console (`0d6e418c2`) 314 passed, 105 failed, 59 skipped. The failed sets are identical, so this ticket adds no failures and fixes none, including `tenants.spec.ts:51` and `:90`. The one other difference is `ai-models.spec.ts:116`, passed on baseline and skipped on current; both runs share a DB the tests change. A test that fails in both runs cannot show a regression on its own path, so those 105 tests give no evidence either way.
- A first baseline attempt (408 failed) was discarded: `@arcaai/types` was not built in the baseline worktree, so screens showed a build error.

### NOT RUN

Axe on screens other than `/users`; a manual keyboard and 200% zoom pass; real devices for safe areas.

### Follow-ups

- `keyColumnId` on the other 22 grid files; `readingWidth` adoption by reading and form screens.
- Remaining `lg:`/`md:` card sets listed by lane L4.
- `workflow-studio/components/integration-tab/shape-tables.tsx`: `@2xl:` variant has no `@container` in that file (existing, unchecked for an ancestor).

## Change History

- 2026-11-03: Ticket and plan written; approved by the owner.
- 2026-11-03: Lanes merged, gates run, boards aligned. Runtime pass run; two overflow defects and select-column order fixed. Awaiting owner closure.
- 2026-11-03: Final gates: turbo 16 of 16 successful (API excluded, untouched). Local run may have left a Workflow Studio draft in the dev DB.
- 2026-11-03: Baseline e2e run: same 105 failures before and after the ticket. Repeated e2e runs add to the possible leftover data in the dev DB.
- 2026-11-03: Phone boards updated for the wrapped pager and hidden footer end slot (design version `1793714808-6d2c`). Closed by the owner, with the NOT RUN checks above still not run.
