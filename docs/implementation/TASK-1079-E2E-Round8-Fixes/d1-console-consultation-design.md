# TASK-1079 · D1 — Console consultation session detail: diagnosis + enhancement design

Status: design only (lane D1). No app code changed. Inputs: `11-ux-ui-principles.md`, `12-design-workflow.md`,
`13-nextjs-apps.md`, `10-skeleton-loading.md`; code on `dev-2.2` @ `53ec840aa`.

## 1. Surfaces in scope

| Surface | Code |
|---|---|
| List `/consultations` | `apps/admin-console/src/features/consultations/components/consultations-screen.tsx` (row click → `ConsultationDetailPanel` drawer, `:384`; id cell links to the full page, `:188`) |
| Detail `/consultations/[id]` | `.../components/activity/consultation-activity-screen.tsx` (ScreenTemplate `fill`, tabs Activity / Guardrail, master-detail column ≥ md, `DetailDrawer` < md) |
| Timeline rows | `@arcaai/ui` `HistoryTimelineList` → `packages/ui/src/components/timeline/timeline-item.tsx` |
| Detail column | `.../activity/version-history-panel.tsx`, `activity-detail.tsx`, `run-detail.tsx`, `segment-run-panel.tsx` |
| Data | `.../api/activity.ts` → gateway `admin/consultations/:id/activity`, `…/items/:itemId/versions[/:n[/diff]]`, `…/runs` (`apps/api/src/modules/consultation-history/admin-consultation-history.controller.ts`) → `packages/applications/src/services/consultation/history/consultation-history.service.ts` |

## 2. Defect → root cause → fix

### D-1 Only the small check button opens the detail; clicking the row collapses it
- **Root cause.** `timeline-item.tsx:69-99` makes the whole row header a `<button onClick={() => onToggle(item.id)}>` (expand/collapse), and selection is a separate 32 px `<button data-slot="timeline-item-select">` with a check icon (`:100-113`). The console passes `onItemSelect={selectRow}` (`consultation-activity-screen.tsx:269`) and every row is `defaultExpanded: true` (`activity-model.tsx:101`), so the primary click target hides the preview the user wanted to open. Selection = "a check box" reads as multi-select, not "open".
- **Fix.** Add a `selectMode?: 'button' | 'row'` (default `'button'`, back-compatible) to `HistoryTimelineList`/`TimelineItem`. In `'row'` mode: the header button calls `onSelect`, `aria-pressed`/`aria-current="true"` on the selected row, no check button, the chevron becomes a separate small icon button ("Show/Hide preview", `aria-expanded`) — or is dropped entirely because the console's rows are a fixed two-line preview (recommended: drop toggling, `collapsible={false}`). Enter/Space on the focused row selects. Console passes `selectMode="row"`.

### D-2 "AI runs" filter still lists transcript-segment rows
- **Root cause.** `consultation-history.service.ts:96` — `AI_SOURCES = [ContextItemSource.AI, ContextItemSource.TRANSCRIPTION]`, applied as the `aiRuns` source filter at `:269`. ASR-produced `TRANSCRIPT_SEGMENT` rows have source `TRANSCRIPTION`, so they pass; with default `grouping='runs'` (`:226`, `:323`) they come back as collapsed `segment_run` rows. The console's AI group sends no `kinds` (`activity-filters.tsx:30-34` has no `ai` entry; `:63-69`), so nothing narrows it.
- **Fix (backend, preferred).** Split the constant: keep `AI_SOURCES` for run-summary lookup (`attachRuns`), add `AI_RUN_FILTER_SOURCES = [AI]` for `query.aiRuns`; exclude `TRANSCRIPT_SEGMENT`/`RECORDING` item types when `aiRuns` is set. **Console belt-and-braces:** `GROUP_KINDS.ai = ['NOTE','PRE_SUMMARY','CASE_NOTE','FACT_LEDGER','ENCOUNTER_RECAP','STRUCTURED']` so the query is correct against an un-upgraded gateway. Open decision OD-2: does a *full transcript* produced by an ASR agent count as an "AI run"? (Recommend: no — ASR lives under Transcript, with its own agent badge.)

### D-3 Detail column's version view shows "Not found"
- **Root cause.** Items written by paths that never create an initial `ContextItemVersion` row — STT segment ingest (`internal/stt/segments`), harness-written PRE_SUMMARY / NOTE (only `captureAiDraftSnapshot`, `harness-internal.service.ts:3419`, and only for some kinds) — have zero version rows. Then:
  - `version-history-panel.tsx:156` falls back to `entry.latestVersion.number` (= `row.currentVersionNumber`, service `:451`), so `viewed = 1`;
  - `VersionBody` → `GET …/versions/1` → `getItemVersion` → `contextItemVersionRepository.getVersion` returns `null` → `NotFoundException` (service `:634-635`) → the panel's `ErrorState` renders "Not found";
  - `RunDetail` (`…/runs?version=1`) succeeds, so the panel is half-broken.
  Secondary suspicion to verify in lane B: `listVersionMeta` filters `tenantId` (`consultation-history.read-repository.ts:159`) while `getVersion` (generated repo `:32`) does not — any version row stamped with a different tenant (SYSTEM-run harness writes) is invisible to the list but visible to the detail; check row tenancy on a live consultation.
- **Fix.** (a) Backend: when an item has no version rows, `getItemVersion(n)` with `n === currentVersionNumber` serves a **synthesized current version** from the item itself (`changeSource: 'initial'`, `changedBy: row.createdBy`, `content` = decrypted current content, flag `synthesized: true`), and `listItemVersions` returns that one synthesized summary — never 404 for the current version of a readable item. (b) Root write fix (separate, owner call OD-3): write `CreateInitialVersion` on every item-creating path (segment ingest, harness persist). (c) Console: if `versions` is empty, render "Current content (no recorded history)" and skip the diff + version list.

### D-4 "Latest version: v1 · unknown"
- **Root cause.** Same zero-version-row condition: `toItemEntry` sets `changeSource: latest?.changeSource ?? 'unknown'` (service `:454`); the console prints it verbatim (`activity-detail.tsx:77`).
- **Fix.** Backend derives the fallback from the item: `changeSource = row.source === 'AI' ? 'ai_generated' : row.source === 'TRANSCRIPTION' ? 'transcription' : 'initial'` (never the literal `unknown`). Console formats with a label map (`ai_generated → AI generated`, `user_edit → Edited by clinician`, `initial → Created`…) and shows `changedBy` resolved to a display name (or "System") rather than a raw UUID.

### D-5 Pre-summary preview shows only a heading and "…"
- **Root cause.** `activity-item-row.tsx:134` renders the raw content with `line-clamp-2 whitespace-pre-line`. PRE_SUMMARY content is markdown that opens with a heading line followed by a blank line (`## Pre-summary\n\n- …`), so line 1 = heading, line 2 = empty → the clamp ellipsis lands on the blank line. (Also: `unwrapLegacySummary` `:85` only unwraps `{"summary": "…"}`; a JSON-sectioned pre-summary would preview as `{`.) Note the row title already says "Pre-summary", so the heading is pure duplication.
- **Fix.** A pure `previewText(kind, content)` helper (unit-tested): unwrap legacy JSON → strip markdown heading lines, horizontal rules, list markers and citation labels (`stripCitationLabels`) → collapse blank lines → join the first two non-empty lines; then `line-clamp-2` without `whitespace-pre-line`. Applies to NOTE / PRE_SUMMARY / CASE_NOTE / FACT_LEDGER. If the page hit the decrypt cap (no `content` key) show "Preview not loaded — open to read" instead of "No text content".

## 3. Information architecture (recommendation)

**Keep the split that exists, make it consistent:**
- `/consultations` list → row click opens a **`DetailDrawer` summary** (status, lifecycle, workflow, counts, latest note preview, "Open session" primary button). Fast triage without leaving the grid.
- "Open session" / id link → **full page `/consultations/[id]`** (ScreenTemplate). A session has encounters, a long timeline, versions, runs and guardrail — too much for a drawer, and the URL (`?tab=&item=&v=`) must be shareable.
- Inside the full page, item detail stays **master-detail** (second column ≥ md, `DetailDrawer size="lg"` < md) — not a nested drawer on desktop.

### Page frame (ScreenTemplate, `contentMode="fill"`)

```
┌ header ─────────────────────────────────────────────────────────────────┐
│ Consultation  [STOPPED · Note ready]  enc 2  ·  Dr A  ·  Patient ref   [← Back] │
├ stats (scrolls horizontally < md) ──────────────────────────────────────┤
│ Encounters 2 │ AI runs 14 │ Tokens 41k/6k │ Cost $0.04 │ Edited 3 │ Guardrail 1 warn │
├ statusBanner ── (hold / guardrail-needs-ack, only when present) ────────┤
├ tabs ── Timeline | Notes & versions | AI runs | Guardrail | Encounters ──┤
│                                                                          │
│  (tab content — one scroll container per panel)                          │
│                                                                          │
├ footer StatusFooter: "Decrypted for this view · read audited · v-API 2" ┤
└──────────────────────────────────────────────────────────────────────────┘
```

Tabs (line variant, `?tab=` via nuqs):
| Tab | Content | Source |
|---|---|---|
| **Timeline** (default) | today's activity feed, filters, encounter + gap bands | `…/activity` |
| **Notes & versions** | one card per note-like item (NOTE, PRE_SUMMARY, CASE_NOTE, RECAP) per encounter, latest version + version count; click → detail column with version list + diff | `…/activity?kinds=NOTE,PRE_SUMMARY,CASE_NOTE,ENCOUNTER_RECAP&grouping=none` |
| **AI runs** | a run table (VirtualizedDataGrid-style, via `AdminDataGrid`): node · agent · model · outcome · stop reason · took · tokens · cost · produced item; row click → run detail (prompt-inspector link, trace link when gated on) | `…/activity?aiRuns=true` (after D-2 fix) + `…/items/:id/runs` |
| **Guardrail** | existing `ConsultationGuardrailTab` (verdict list, notices, acknowledge) | unchanged |
| **Encounters** | one row per encounter: seq, visit type, started/ended, duration, gap after, segment count, recap; "Show in timeline" sets `encounterSeq` | encounter blocks + `…/encounters/:seq/recap` |

The current "AI runs" filter group in the Timeline is retired in favour of the tab (OD-1) — the filter mixed two shapes (items vs runs), which is how D-2 stayed invisible.

### Timeline row (after D-1/D-5)

```
┌───────────────────────────────────────────────────────────── selected ─┐
│ ▍Pre-summary   v2 · edited   AI   ⚠ guardrail warned        10:42 · E1 │
│ ▍Chest pain for 2 days, radiating to the left arm; no fever.            │
│ ▍Hypertensive, on amlodipine 5 mg …                                     │
│ ▍agent pre-summary-v3 · gemma-4 · 3.1 s · 2.4k/310 · $0.001             │
└─────────────────────────────────────────────────────────────────────────┘
  whole row = one button (aria-pressed), hover bg-accent, selected bg-accent/50 + primary left rule
```

### Detail column (item)

```
┌ Pre-summary ─────────────────────────────── [Copy id] [×] ┐
│ Tabs: Content | Changes | AI run | Guardrail              │
│ ─ Content ──────────────────────────────────────────────  │
│  Viewing v2 (current) · Edited by Dr A · 10:51            │
│  [rendered markdown / StructuredList]   ▸ Raw JSON        │
│ ─ Versions (2) ─ v2 current · v1 AI generated 10:42 ──── │
│ ─ Changes ─ [v1 ▾] → v2   + / − line diff (ins/del)       │
│ ─ AI run ─ agent · node · model · prompt version · ctx bar │
│            outcome · stop reason · [Inspect prompt] [Trace]│
│ ─ Guardrail ─ verdicts for this item, notices, ack state  │
└───────────────────────────────────────────────────────────┘
```
Item meta (`ItemOverview`) moves into a compact header line + a collapsible "Details" list; the raw item id moves behind a copy button (`font-mono`).
Diff: compare picker defaults to previous version; "No recorded history" when only a synthesized version exists.

### Mobile (< md)
Stats scroll horizontally; tabs scroll horizontally; detail = `DetailDrawer` full-screen with the same inner tabs; AI-runs grid collapses to cards (container query).

## 4. States

| State | Treatment |
|---|---|
| Loading feed | `<Skeleton>` rows shaped like timeline rows (title line + 2 preview lines + meta line), 6 rows; stats strip = 6 `Skeleton h-14` tiles; no text "Loading" |
| Loading detail | header skeleton + 6-line content skeleton; versions list = 3 `h-10` skeletons |
| Loading AI runs | `AdminDataGrid` built-in skeleton |
| Empty feed / filtered empty | `EmptyState` (existing copy) + "Clear filters" action on filtered empty |
| Empty runs | `EmptyState` "No AI runs yet" |
| No version rows | inline note "No recorded history — showing current content" (not an error) |
| 403 | existing `RestrictedCard` |
| 404 consultation | segment `not-found` ("not yours or missing" — 404-over-403) |
| Error | `ErrorState` with Retry, per panel (a failing runs call never blanks the content) |
| Decrypt cap hit | "Preview not loaded — open to read" on the row |

## 5. Accessibility (WCAG 2.2 AA)
- Timeline is a `feed`/list of `article`s; each row's single button carries the accessible name `"{kind}, version {n}, {time}"`; selection exposed with `aria-pressed` (or `aria-current="true"`); arrow keys move focus between rows (existing roving focus), Enter selects, Esc closes the detail and returns focus to the selected row.
- Detail column is a `region` labelled "{kind} details"; focus moves to its heading on open (not trapped; non-modal).
- Diff uses `<ins>/<del>` with visible `+`/`−` (not colour alone); badge colours paired with text.
- Targets ≥ 32 px pointer / 44 px touch; `motion-reduce` respected; one `h1`; both themes contrast-checked; axe scan 0 violations on list, page (each tab), detail open, mobile drawer.
- Sticky chrome is ScreenTemplate pinned regions → no focus obscuring (2.4.11).

## 6. Implementation lanes (step 2)

| Lane | Tier | Owns (files) | Deliverable / proof |
|---|---|---|---|
| **B1 backend history** | sonnet | `packages/applications/src/services/consultation/history/consultation-history.service.ts` (+ its `__tests__`), read-repo if tenancy finding confirmed | D-2 source split + type exclusion; D-3 synthesized current version in `getItemVersion` / `listItemVersions`; D-4 derived `changeSource`; own new tests red→green |
| **B2 write-path initial versions** (only if OD-3 = yes) | opus | segment ingest service, `harness-internal.service.ts` persist path | `CreateInitialVersion` on create; idempotent; tests |
| **U1 timeline row-select** | sonnet | `packages/ui/src/components/timeline/{timeline-item,history-timeline-list,types}.tsx` + tests/story | `selectMode="row"`, non-collapsible option, a11y names; ui package tests for the touched files only |
| **C1 console detail page** | opus | `features/consultations/components/activity/**`, `api/activity.ts` | D-1 wiring, D-5 `previewText` helper (+ unit tests), tab IA (Timeline / Notes & versions / AI runs / Encounters), detail column inner tabs, states, empty-versions handling, `GROUP_KINDS.ai` belt |
| **C2 console list drawer** | sonnet | `features/consultations/components/consultations-screen.tsx`, `consultation-detail-panel.tsx` | drawer summary + "Open session" button; skeleton |
| **V verify** (orchestrator) | — | — | post-merge gates; live run on cluster consultation with a PRE_SUMMARY + transcript; axe both themes |

Order: B1 ∥ U1 ∥ C2 → C1 (needs U1's prop; can stub) → B2 optional → V. File sets are disjoint.

## 7. Open decisions for the owner

| # | Decision | Recommendation |
|---|---|---|
| OD-1 | Move "AI runs" from a Timeline filter group into its own tab (runs table)? | Yes |
| OD-2 | Do ASR/transcription outputs count as "AI runs"? | No — Transcript group/tab, ASR agent shown as badge |
| OD-3 | Fix at the write path (initial version row for every created item) in addition to the read-side synthesis? | Yes, as lane B2; read-side synthesis still ships for existing rows |
| OD-4 | Row click = select (drop expand/collapse) for the console timeline? | Yes (`selectMode="row"`, non-collapsible) |
| OD-5 | List row → drawer summary + "Open session", vs row → straight to full page? | Drawer summary (keep), primary button to full page |
| OD-6 | Show `changedBy` as a resolved display name (extra user lookup) or keep ids? | Display name, id on hover/copy |
