# TASK-1147 — Consultation review screen loads real evidence

| Field | Value |
|---|---|
| Status | Review (merged into `dev-2.3`, not pushed) |
| Type | bugfix (console screen that could never load) |
| Tier | Standard: console only, no route, no schema, no SDK change |
| Branch | `agent/nice-allen-c9e531`, merged into `dev-2.3` as `c9fe98c41` |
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

`/consultation-review` now loads through the existing routes and is linked from the consultation header. No gateway route, DTO, schema, SDK or generated artifact changed.

| Area | Change |
|---|---|
| `consultation-review/api/client.ts` | Composes activity (`kinds=NOTE`, all pages), the note version when the feed capped it, provenance, and the cited segments by `seqs` |
| `consultation-review/lib/review-claims.ts` (new) | A note line is the claim. Sources: `cited`, `partial`, `other`, `none` |
| `consultation-review-screen.tsx` | Selection shows the cited segments, or the quote, or the warning. No selection shows the transcript with "Load more". Empty states for no id and no note. Back link |
| `consultation-review/lib/transcript-highlights.ts` | Marks quote words inside a segment. `hasSegmentProvenance` removed with the offset model |
| `app/.../consultation-review/page.tsx` | `WorkingTenantGate`, as on `/consultations/[id]` |
| `consultation-activity-screen.tsx` | "Review evidence" link, hidden on restricted and not-found headers |
| `shared/consultation-note/` (new), `shared/format` | `parseNoteClaims`, the note text helpers and `formatRecordingOffset` moved so two features can share them; the consultations feature re-exports what it used |

### Evidence

RED before the code, from the review suites and the timeline test:
```
FAIL src/features/consultation-review/lib/__tests__/review-claims.test.ts  Error: Cannot find module '../review-claims'
FAIL .../api/__tests__/client.test.ts > reads the newest note...           GatewayError: not found
FAIL .../consultation-review-screen.test.tsx > AC-1 lists the note lines   Unable to find an element with the text: BP is 148/92
```
Stage ②:
```
vitest related (changed console files)   Test Files 263 passed (263); Tests 2555 passed (2555)
eslint (touched paths)                   no findings
tsc --noEmit                             one error, packages/ui/src/components/shadcn/sidebar.tsx(242,17) TS7006, untouched here
next build --webpack                     Compiled successfully; route /consultation-review present
```
The `sidebar.tsx` error was seen with `packages/ui` resolved through the worktree's symlinked `node_modules`. It is not in a file this ticket changes; re-check it in the primary checkout on merge.

Real gateway browser pass, on the isolated test stack (gateway from the primary checkout at the same commit, console from this worktree). Segments went through `POST internal/stt/segments` and the note through `POST internal/harness/consultations/:id/draft`, as tenant admin on a tenant `50000000-…` consultation:
```
header        link "Review evidence" -> /consultation-review?consultationId=<id>
claims        6 listed; 2 Evidence linked, 1 Partly linked, 1 Attachment A2, 2 No source (one a label naming missing segment S99)
placeholder   "Allergies: Not stated" not listed
select cited  Doctor, 1:00 + the segment, highlighted
select partly the no-citation note + quote "chest pain" marked
select none   the warning
other tenant  activity 404 (tenant 50000000-...-0001 consultation): "Not found", Back to consultations
no id         "No consultation selected", no consultation read
themes        dark and light checked by screenshot; 390 wide has no horizontal overflow
```
Audit rows for one screen open, ids and counts only. 0 rows for this consultation contain the transcript words searched for:
```
view=activity        entryCount=1
view=note_provenance contextItemId=<id> hasProvenance=true citedSegmentCount=0
view=transcript      seqCount=3 segmentCount=2
view=transcript      segmentCount=3
```
Axe: 0 violations in the screen test (`has no axe violations`).

Stage ③, in the primary checkout after the merge (Turbopack build, `@arcaai/ui` excluded per the scope rule):
```
pnpm turbo run build lint typecheck test --filter='...[2f3a6fefb]' --filter='!@arcaai/ui'
@arcaai/admin-console:build  Compiled successfully
@arcaai/admin-console:test   Test Files 725 passed (725); Tests 6451 passed (6451)
Tasks: 13 successful, 13 total; 0 cached
```
This also clears the `sidebar.tsx` type error above: typecheck is green in the primary, so it came from the worktree's symlinks.

### NOT RUN

- **A note written by the real harness**: STT, Text and Harness were not running. The test note went through the harness's real write route, and that route rearranged it under template headings. Whether real notes keep `[S7 E1]` labels is the assumption above, and citations from real NER are unproven in this screen.
- **Provenance with a segment id in the browser**: the seeded evidence had none (`citedSegmentCount=0`), the multi-transcript shape. Speaker and time on a quote are covered by unit tests only.
- **Gateway e2e**: no route changed. `consultation-history-cross-tenant.spec.ts` and `task-1143-session-detail-authz.spec.ts` were not re-run.
- **WorkingTenantGate as a super admin (AC-9) and "Load more" against a long transcript (AC-7)**: AC-7 by unit test; AC-9 is the same component as `/consultations/[id]`, not exercised here.
- **Manual keyboard and 200% zoom pass**.

### Findings for follow-up

- `pnpm test:db:seed` seeds nothing without `RUN_SEED=all`, then fails in the media seed on a foreign key. `pnpm test:db:reset` inherits this.
- Selecting a claim on a phone puts the evidence below the fold, with nothing scrolling to it.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Ticket opened; owner chose OD-1 to OD-3 |
| 2026-11-04 | Built and verified on a real gateway; committed on the worktree branch |
| 2026-11-04 | Owner named `dev-2.3`. Merged as `c9fe98c41`; stage ③ passed. Status Review |
