# TASK-1147 — Consultation review screen loads real evidence

| Field | Value |
|---|---|
| Status | In Progress |
| Type | bugfix (console screen that could never load) |
| Tier | Standard: console only, no route, no schema, no SDK change |
| Branch | `agent/nice-allen-c9e531`, based on `dev-2.3` at `bb2f965a6` |
| Follows | TASK-1143 OD-11, follow-up 1 |
| Boards | `~/agent-hub/designs/hope-v2/platform-console/project/ConsultationReview*.dc.html` |

## Requirement Analysis

`/consultation-review` calls `admin/harness/consultations/:id/review`, which no gateway route has ever served, so it always says Not found. TASK-1143 removed its link rather than ship a dead button. An admin needs this screen to check a note against its source transcript.

### Acceptance criteria

- **AC-1** Given a consultation with a note, when the screen opens, then each claim line of the newest note is listed. Placeholder lines ("Allergies: Not stated") are not claims.
- **AC-2** Given a line with a `[S7 E1]` label whose segment exists, then it reads "Evidence linked", and selecting it shows segment 7 with its speaker and recording time, highlighted.
- **AC-3** Given a line with no label whose words match a provenance evidence entry, then it reads "Partly linked", and selecting it shows the quoted words and says the line as a whole has no citation.
- **AC-4** Given a line with no source, or a label naming a segment that does not exist, then it reads "No source", and selecting it shows the warning. A consultation with more than one transcript gets no false "No source" on a labelled line.
- **AC-5** Given a line citing only an attachment or recap (`A2`, `R1`), then it names that source and is not counted as untraced.
- **AC-6** Given a consultation of another tenant, or an unknown id, then the gateway's 404 shows a not-found state with a way back to the list.
- **AC-7** Given no selection, then the transcript reads a page at a time with a "Load more" action, and highlighting never alters its text.
- **AC-8** Given a consultation with no note, or no consultation id, then the screen shows an empty state rather than loading forever.
- **AC-9** Given an elevated session with no working tenant, then the working-tenant gate shows, as on `/consultations/[id]`.
- **AC-10** Given the consultation header, then "Review evidence" links to the screen, and the screen links back. Neither restricted nor not-found headers show it.
- **AC-11** Given the screen has loaded, then nothing refetches by itself, because every read writes an audit row.

### Out of scope

- A new gateway route (OD-1). The five generated artifacts therefore do not change.
- Board extras: "Next untraced", the "No source first" filter, the "Full note" tab, span paging, the row-sheet link. Follow-ups if wanted.
- Harness changes to `citationsMap`: entity-level claims, and no segment ids on a multi-transcript consultation.

### Assumptions

- A note's inline labels survive into the stored note text. TASK-1143's Context tab already depends on this.

## Current State Evaluation

| Fact | Evidence |
|---|---|
| Both routes are merged on `dev-2.3` | `apps/api/src/modules/consultation-history/admin-consultation-history.controller.ts:184`, `:253` |
| They are gated, tenant-checked and audited with ids and counts | `packages/applications/src/services/consultation/history/consultation-history.service.ts:1048`, `:1194`, `:1298`; e2e `apps/api/tests/e2e/task-1143-session-detail-authz.spec.ts`, `consultation-history-cross-tenant.spec.ts` |
| `citationsMap.claims` holds named-entity mentions, not sentences | `apps/harness/src/harness/services/provenance.py:294-323` |
| Segment ids are attached only with exactly one transcript | `packages/applications/src/services/consultation/harness/harness-internal.service.ts:3854` |
| `AdminCitedSegment` has no text, and its id and `idx` are a different identity from a transcript segment's | `packages/types/src/consultation-admin-read.ts:87-105` |

The evidence offsets point into an aggregate transcript the screen would have to read separately, so the old offset model is dropped: a line's source is a whole segment, plus the evidence quote.

## Implementation Plan

### Decisions

| # | Date | By | Decision |
|---|---|---|---|
| OD-1 | 2026-11-04 | Owner | Re-point the client at the existing routes. No new `GET admin/consultations/:id/review` |
| OD-2 | 2026-11-04 | Owner | A claim is a note line. Its inline label is the source, provenance evidence the fallback. Confidence shows only where provenance supplies it |
| OD-3 | 2026-11-04 | Owner | TASK-1147; build straight after these answers |
| OD-4 | 2026-11-04 | Agent, for owner review | A fallback match says "Partly linked", not "Evidence linked", because one matched word does not ground a whole sentence. Matching is on word boundaries |

### Test list

| AC | Test |
|---|---|
| 1-5 | `consultation-review/lib/__tests__/review-claims.test.ts`, pure |
| 1-8, 11 | `consultation-review/components/__tests__/consultation-review-screen.test.tsx`, including axe |
| 1, 6 | `consultation-review/api/__tests__/client.test.ts`: which routes it calls, capped note text, no call to the dead route |
| 10 | `consultations/components/__tests__/consultation-timeline.task1143.test.tsx` |

### Test-impact map

| Existing test | Change |
|---|---|
| `consultation-review-screen.test.tsx` | Rewritten against the new fetches. The offset fixture no longer describes the data |
| `transcript-highlights.test.ts` | Keep `buildTranscriptHighlights`; remove the `hasSegmentProvenance` cases with the function |
| `consultation-timeline.task1143.test.tsx:227-232` | Pinned the link's absence; now pins its presence. Outdated by this ticket's purpose |
| `consultations/.../note-claims.task1143.test.ts`, `preview-text.task1079.test.ts` | Unchanged and must stay green after `parseNoteClaims` moves to `shared/` |
| `features/__tests__/task-1142-l3-mobile-layout.test.ts:38` | Reads the screen source for its container query; the query stays |

### File order

1. `shared/consultation-note/` takes `parseNoteClaims` and the note text helpers, since features never import each other. The consultations feature re-exports them.
2. `consultation-review/lib/review-claims.ts`, then `api/`, then the screen.
3. Route page gains `WorkingTenantGate`; header link.

### Gates

Stage ②: `vitest related` over the changed files, `typecheck` and `lint` of `@arcaai/admin-console`. Stage ③ on merge: admin-console build, lint, test, plus the UI gates of `13-nextjs-apps.md`. No route, so no e2e or artifact gate.

## Implementation Summary

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Ticket opened; owner chose OD-1 to OD-3 |
