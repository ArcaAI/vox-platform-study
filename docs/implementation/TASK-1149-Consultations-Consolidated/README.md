# TASK-1149 — One Consultations list and one timeline detail

| Field | Value |
|---|---|
| Status | In Progress |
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

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Ticket written after the boards were consolidated and published. Owner direction recorded as OD-1 and OD-2 |
