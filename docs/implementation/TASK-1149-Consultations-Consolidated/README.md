# TASK-1149 — One Consultations list and one timeline detail

| Field | Value |
|---|---|
| Status | Review |
| Type | feature |
| Tier | Major. Risk flag: public API (one additive read field). No schema change, no authz change |
| Branches | `task-1149` (list), `task-1149-ui` (detail), both off `dev-2.3` |
| Design source | https://claude.ai/artifact/HKEpqiKxZPZvMbByQQqQSH, Clinical page, version 1793769976-07af; `~/agent-hub/designs/hope-v2/platform-console/` boards `Consultations`, `ConsultationDetail`, `ConsultationDetail-Running`, `ConsultationDetail-SessionInfo`, the two States and two Responsive boards; `REVIEW.md` §Consolidated |
| Builds on | TASK-1143 (live monitor, player, context), TASK-1147 (review evidence link) |

## Requirement Analysis

Owner, 2026-11-04: "consolidate all Consultation screens and interfaces, we expect UXUI to be: admins can see all consultation session including running/open sessions. the consultation details view must follow a timeline of events/context-items, where the admins can playback recordings. then update the admin-console."

### Acceptance criteria

List:
- **AC-1 One list.** Given a tenant admin or super admin with a working tenant, when they open `/consultations`, then one page shows every consultation, with no Live or All tabs: groups Needs attention, In session, After the session, then Finished.
- **AC-2 Realtime in place.** Given the list is open, when a running or open session changes, then its row updates and moves group with no reload. Pause, reconnect and the announcements from TASK-1143 still work.
- **AC-3 Filters.** Chips All, Needs attention, In session, After the session and Finished, with counts, in the URL as `?show=`. `?view=live` still opens the page and shows All.
- **AC-4 Columns.** Patient, Status with a reason line, Doctor with department, Enc., Auto-close, Last activity, Consult, in that order, in every group.
- **AC-5 Row opens the page.** Selecting any row opens `/consultations/:id`. The row sheet no longer opens from the list.
- **AC-6 Latest changes.** A header toggle shows the change feed beside the table. It is off by default.
- **AC-7 Clean frame.** The chart is a thin full-width strip, the table is full width, and developer wording such as "Filter mismatch" and endpoint hints is gone.
- **AC-8 Other roles.** A caller who is neither tenant admin nor super admin gets the same table with no live connection, no live call and no live chips. A super admin with no working tenant keeps the cross-tenant totals.

Detail:
- **AC-9 One page.** `/consultations/:id` has no page-level tabs. Player on top, timeline left, inspector right.
- **AC-10 Timeline.** Events and context items (attachments, recaps, notes, summaries, guardrail items) are in one time-ordered list by encounter with the existing filters, including Notes.
- **AC-11 Playback.** Any row with a recording position offers Play from that position, and the player stays visible while the page scrolls or the inspector changes.
- **AC-12 Inspector.** Tabs Context, Transcript, AI runs, Guardrail, in the URL as `?panel=`. Default is Context, or Transcript while a session runs.
- **AC-13 Selection.** Selecting a row shows its detail in the inspector, including note versions, with Close returning to the previous tab and focus to the row.
- **AC-14 Old links.** `?tab=recording` opens Transcript, `context` Context, `runs` AI runs, `guardrail` Guardrail, `notes` the Notes filter, `encounters` and `timeline` the default.
- **AC-15 Running session.** The stage tracker and live transcript still work, on this same page.
- **AC-16 Session info.** A header button opens the former row sheet (Overview, Usage, Prompt inspector).
- **AC-17 Narrow screens.** Below `md` the inspector opens as a full-screen sheet from buttons under the timeline.

### Out of scope
- Patient names: the data has only a masked id (TASK-1143 OD-9).
- Other design review findings not listed above.
- Changes to who may read what. Gateway routes and audit stay as they are.

## Current State Evaluation

- List: `apps/admin-console/src/features/consultations/components/consultations-screen.tsx`, `live/consultation-live-screen.tsx`, `live/live-sessions-table.tsx`.
- Detail: `components/activity/consultation-activity-screen.tsx` with tabs for Timeline, Recording, Context, Notes, AI runs, Guardrail.
- `ConsultationLiveSession` has no `autoCloseAt`, so AC-4 needs one additive read field. The list API filters on one `status`, so Finished is a client filter over the loaded page, the same shape as the existing Type filter.

## Implementation Plan

### Decisions
| OD | Date | By | Decision |
|---|---|---|---|
| OD-1 | 2026-11-04 | Owner | Consolidate, boards first, then the console. Recorded as the plan approval |
| OD-2 | 2026-11-04 | Owner | The list shows all consultations, with running and open sessions in it. It does not open on an Active filter |
| OD-3 | 2026-11-04 | Orchestrator, for owner review | Detail tabs become inspector tabs, so nothing is lost while the timeline stays visible. Notes use the timeline filter and the item's versions |
| OD-4 | 2026-11-04 | Orchestrator, for owner review | The row sheet moves behind Session info on the detail page, keeping Usage and Prompt inspector |
| OD-5 | 2026-11-04 | Orchestrator, for owner review | Add `autoCloseAt` to the live list read, additive and with no authz change |

### Lanes
| Lane | Branch, worktree | Owns |
|---|---|---|
| L-LIST | `task-1149`, `../hope-v2-task-1149` | `components/consultations-screen.tsx`, `live/consultation-live-screen.tsx`, `live/live-sessions-table.tsx`, `live/use-consultations-view.ts`, `components/aggregate-chart-card.tsx`, their tests, and the `autoCloseAt` read path and generated artifacts |
| L-DETAIL | `task-1149-ui`, `../hope-v2-task-1149-ui` | `components/activity/**`, `live/running-session.tsx`, their tests, and the tests in `components/__tests__/consultation-activity-*`, `consultation-timeline*` |

`components/consultation-detail-panel.tsx` is reused unchanged. L-LIST stops importing it, L-DETAIL starts. Merge order: L-LIST, then L-DETAIL.

### Test-impact map
| Test | Change |
|---|---|
| `components/__tests__/consultations-screen.live-tabs.task1143.test.tsx` | Replace: no tabs, one list |
| `components/__tests__/consultations-screen.test.tsx`, `.task1059.test.tsx` | Update: row opens the page, no sheet, wording, columns |
| `live/__tests__/consultation-live-screen.task1143.test.tsx` | Update or fold into the list tests |
| `components/__tests__/consultation-activity-*`, `consultation-timeline.task1143.test.tsx` | Update: no page tabs, inspector |
| `components/activity/__tests__/recording-tab.task1143.test.tsx`, `live/__tests__/running-session.task1143.test.tsx` | Update for the inspector |
| `components/__tests__/consultation-detail-panel.task1079.test.tsx` | Keep; add one for opening it from the detail header |

### Gates
Lanes stop at stage ②. Orchestrator runs stage ③ once after merge, the five artifact checks, the affected API e2e, and a browser pass in both themes.

## Implementation Summary

Status: merged into `dev-2.3` as `99d7d803a` on the owner's instruction (2026-11-04). Awaiting the owner's review and a real clinical session.

### What changed
- **List:** one `VirtualizedDataGrid` with groups, no tabs. `components/consultations-table.tsx`, `components/consultations-list-model.ts`, `live/live-status.tsx`; `live/consultation-live-screen.tsx` and `live/live-sessions-table.tsx` deleted. `?show=` filter, row links to the page, thin strip, Latest changes toggle.
- **Detail:** `components/activity/consultation-activity-screen.tsx` has no page tabs: player, timeline, inspector (`?panel=`). Old `?tab=` links are rewritten once. `notes-versions-tab.tsx` deleted.
- **Session info:** `components/consultation-detail-panel.tsx` opens from the detail header with Overview, Usage and Prompt inspector. "Open session" and developer wording are gone.
- **API:** additive `autoCloseAt` on the live list. No schema, authz, audit or stream frame change. A frame doesn't carry it, so a row's deadline can be stale until the next list read.

### Gate evidence
Stage ③ at `d036c9b58`: `pnpm turbo run build lint typecheck test --filter='...[dev-2.3]'`:
```
 Tasks:    43 successful, 43 total
@arcaai/admin-console:test:  Test Files  727 passed (727)
@arcaai/admin-console:test:       Tests  6565 passed (6565)
@arcaai/applications:test:       Tests  23606 passed | 4 skipped (23610)
@arcaai/api:test:       Tests  5900 passed | 5 skipped (5905)
@arcaai/domains:test:       Tests  2266 passed | 2 skipped | 9 todo (2277)
```
Post-merge at `99d7d803a`, `pnpm turbo run build lint typecheck test --filter='...[HEAD^1]'` from the primary checkout: `Tasks: 43 successful, 43 total`, with the same test counts. The only change since `d036c9b58` is under `docs/`.

Artifact checks: `[openapi-coverage] OK`, `[gen-api-portal] no drift`, `[vox-node-codegen] no drift`. Route manifest left the tree clean.

Affected API e2e on a live gateway, `RESET_DB=false`: `44 passed`, `1 skipped` (`task-1143-session-detail-authz`, `consultation-live-cross-tenant`, `consultation-history-cross-tenant`, `consultation-history-list-cross-tenant`, `consultation-lifecycle-task1045`).

Browser pass on a real gateway and test DB, all passed: no tabs, a new session appears and changes in place with no reload, four groups, columns in order, `?show=`, `?view=live`, row opens the page, default inspector tab while running and after reload, row Play controls, player position unchanged when the timeline scrolls, row detail and Close with focus returning, old `?tab=` links, Session info tabs, no page overflow at 390 wide, inspector sheet on a phone. Screens read in both themes.

Gate ② in L-LIST reported one failure, `harness-tts-internal.controller.test.ts:187`, `recordUsage` called twice. It passed 3 of 3 alone and in stage ③. Cause not investigated.

### NOT RUN
- A real clinical session with STT, Text and Harness. Transcript and audio were posted through the internal routes, as in TASK-1143. Recaps, summary source times and AI runs with real content were not seen in the browser.
- `pnpm test:integration`: no integration test changed, and it would truncate the shared test DB.
- Console Playwright `consultations.spec.ts`: updated by L-LIST but not run; its status labels were already stale.
- Axe in a browser. Component tests use axe; the manual keyboard and zoom pass was not done.

### Dev check after deploy (2026-11-04)
Pipeline 1571 succeeded and `GET /health` reports `0.0.0-dev-2-3.ad940a3d`. On `admin.taphuynh.dev`, as a super admin on the Global working tenant, the one list and the timeline page render.

**Open defect:** live updates do not connect there. The list shows "Live updates stopped" and the rows go stale. `GET admin/consultations/live/events` answers 404, and the gateway logs `reason: origin_tenant_binding_violation`, `origin: https://admin.taphuynh.dev`, `requestTenantId: 50000000-…`. The same route through the BFF, which sends no browser `Origin`, answers 200 `text/event-stream`. Global has no `TenantAllowedOrigin` rows. `OriginTenantBindingGuard` sees the ticket's restored tenant, while its own comment assumes a super admin arrives with an empty tenant on a SYSTEM-granted console origin. This merge changed neither the guard nor the ticket path. The e2e specs send no `Origin`, so they cannot catch it. The transcript stream was not tried but uses the same ticket path. Which tenants hold the origin's grant was not read.

**Fixed on dev by a data change (owner approved 2026-11-04, OD-3).** `https://admin.taphuynh.dev` was registered on the SYSTEM tenant through `/allowed-origins`, as the owner's super admin session: row `01a1a70a-7e37-78f1-a285-3e7f40fc3a96`. SYSTEM previously held only the six loopback rows. `registry.allows` now admits this origin for every tenant. No code changed, and this row lives only in the dev database, so another environment or a dev database rebuild needs the same grant. From the console origin on the Global working tenant, `admin/consultations/live/events` and `admin/consultations/:id/transcript/live` both answer 200 `text/event-stream` (status and content type read only), and the list shows Live. Other tenants, a tenant admin, and frames from a real running session were not tested.

### For owner review
- At 1000 px tall the pinned header, totals and player take about 460 px, so the timeline gets the rest. The boards show a taller page. Moving the totals into Session info would give the room back.
- Timeline rows use the existing `HistoryTimelineList`, so they show full dates rather than the board's time rail.
- A doctor still gets "Page not found" on `/consultations`, as before: the route is for admins. AC-8's "same table" applies only to a role that passes that guard.
- Finished is a client filter over the loaded page, so one page can hold fewer rows than its size.
- Type filter can't judge live rows, because they carry no visit type, so they stay visible under it.
- Saved column layouts reset once, because the grid has a new persistence key.
- Running board's recorded-parts strip is not built: parts stay in the Transcript tab.
- Below `md` the list keeps a three-column table rather than the board's cards.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Ticket written after the boards were consolidated and published. Owner direction recorded as OD-1 and OD-2 |
| 2026-11-04 | Two lanes built and merged on `task-1149`. Session info panel finished. Gates and browser pass recorded |
| 2026-11-04 | Owner approved merge and push. Merged into `dev-2.3` as `99d7d803a`, post-merge gate green, status Review |
| 2026-11-04 | Deployed to dev by pipeline 1571. Screens confirmed; live stream defect recorded above |
| 2026-11-04 | Owner chose a SYSTEM grant for the dev console origin (OD-3). Row added on dev; both streams answer 200 |
