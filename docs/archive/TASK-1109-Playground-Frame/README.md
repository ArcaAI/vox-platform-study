# TASK-1109 — Shared PlaygroundFrame (one width, one Run slot, identity chip, plain-language errors)

**Status:** Review — all five screens on the frame · **Type:** refactor (UI) · **Branch:** dev-2.3 · **Source:** Playground design review, 2026-10-31 (canvas "HOPE Playground Redesign") · **Pilot screen:** Live Transcription

## Summary
The five Playground screens each build their own page frame on `ScreenTemplate`. They use three content widths (760 / 1100 / 1440 px), put the primary action in three different places, and show raw API routes in error messages.
This ticket adds one shared `PlaygroundFrame` in `features/playground-shared`. It gives every screen one width, one Run/Stop slot, the identity chip pinned in the header, and a plain-language error with a "Request details" disclosure. Live Transcription moves onto it first.
The other four screens move in follow-up tickets, one per screen, once the pilot ships.
Decisions OD-1 to OD-4 are settled (2026-10-31). Next step: the pilot lands, then the four follow-up screens.

## Requirement Analysis

| # | Requirement | Acceptance criterion |
|---|---|---|
| R1 | One width system | Every frame region uses `PLAYGROUND_FRAME_MAX` with fluid gutters (OD-1). No screen passes its own width wrapper. |
| R2 | One action slot | The frame takes `run: { running, onRun, onStop, connection, progressLabel, disabled, disabledReason?, runLabel?, stopLabel? }` and renders `RunBar` at the header's right edge. A screen that has no single run action passes `actions` instead (OD-2). |
| R3 | Identity chip | The current user, tenant and role are shown in the pinned header through `PersonaControl`. The free-floating `PlaygroundPersonaBar` in `playground/layout.tsx` is removed only once every screen is on the frame (until then, a screen on the frame suppresses it, see Plan step 4). |
| R4 | Plain-language errors | A `PlaygroundError` component takes `{ title, description?, onRetry?, details?: { method, path, status?, requestId? } }`. The details show only inside a collapsed "Request details" disclosure. No route string appears in visible copy by default. |
| R5 | Keyboard | ⌘/Ctrl+Enter runs and Esc stops, scoped to the frame (not a global keydown). Neither fires while focus is in a text field that already uses those keys (OD-3). |
| R6 | No regression | The pilot screen keeps every current behaviour: the agent/language pickers, the streaming/batch tabs (`?tab=` param), the footer session line, and the error boundaries. |

Out of scope: the three-column "configure → run → inspect" layout, fixed-row textareas, and splitting the Scribe monolith. Each one is its own follow-up.

## Current State Evaluation

| Fact | Where |
|---|---|
| Every screen composes `ScreenTemplate` directly, with its own width wrapper `mx-auto max-w-[…] px-4` repeated in each slot | `features/playground-*/components/*-screen.tsx` |
| The widths in use are LLM 1440, Live Transcription 1100, Voice 760, DNA 760, and Scribe full-width (`contentMode="fill"`) | same |
| `CanvasHeader` / `PlaygroundCanvas` are already shared by four screens (not Scribe) | `features/playground-shared/components/playground-canvas.tsx` |
| `RunBar` is built and tested but has no importer | `features/playground-shared/components/run-bar.tsx` |
| `PersonaControl` IS used, through `PlaygroundPersonaBar` in the layout. It renders ABOVE the screen's `ScreenTemplate`, so it scrolls with nothing and sits outside the pinned header. (The design review said it was unused; that was wrong, corrected here.) | `app/(console)/playground/layout.tsx` |
| Live Transcription has no header action by design (BUG-026: Start lives in the streaming tab's empty state, Stop in its session card). Its agent-load error shows `GET /agents?task=SPEECH_TO_TEXT` inline. | `live-transcription-screen.tsx:106-130` |
| Feature isolation: features never import each other. `playground-shared` is the sanctioned shared feature already imported by all five. | rule 13 §Structure |

## Decisions (owner, 2026-10-31)

| Id | Decision |
|---|---|
| OD-1 | **Wide/large-screen best practice, not one fixed cap.** The frame is fluid: header, toolbar, tabs and footer span the content region with responsive gutters (`px-4 md:px-6`). Content is capped at 1920 px (`PLAYGROUND_FRAME_MAX`) so ultra-wide monitors don't stretch panes edge to edge. Multi-pane work areas (transcript + controls, prompt + output) grow with the screen and split by container width. Single reading columns (prose, forms, Voice/DNA) keep a ~760 px measure (`PlaygroundCanvas size="narrow"`), because line length and not screen width decides readability. |
| OD-2 | Live Transcription gets Start/Stop back in the header (reverses BUG-026). The header run slot is the ONLY Start/Stop. The empty-state and previous-session Start buttons and the session card's Stop are removed, so there is exactly one control per action. Contextual recovery (429 quota Retry, session-error Restart) stays in place. |
| OD-3 | ⌘/Ctrl+Enter = run, Esc = stop, scoped to the frame (an `onKeyDown` on the frame root, never a window listener). ⌘/Ctrl+Enter is ignored inside a `<textarea>`; Esc is ignored inside inputs, selects and textareas. **Space = pause is deferred:** `useLiveSttSession` exposes only `start`/`stop`, with no pause/resume, so pause needs a hook + capture change. Tracked as a follow-up. |
| OD-4 | "Request details" is visible to everyone. It is the caller's own request: method, path, status and request id, with no PHI. |

## Implementation Plan

### TDD test list (write first, see red)
`features/playground-shared/components/__tests__/playground-frame.test.tsx`
1. Renders `title`, `description`, the identity chip (mock `useSession`), and children inside one `[data-slot="playground-frame"]` with the width class on every region.
2. With `run`, renders the Run button. With `running: true`, it renders Stop and the connection badge. `disabled` + `disabledReason` sets `aria-describedby` to visible reason text.
3. ⌘+Enter calls `onRun` once. Esc while running calls `onStop`. Neither fires when focus is in a `<textarea>`. The listener is removed on unmount.
4. With `actions` and no `run`, renders `actions` in the same slot. With both, throws in dev (one slot only).
5. Forwards `toolbar`, `tabs`, `footer` and `contentMode` to `ScreenTemplate` (the existing `screen-template` tests stay green).

`features/playground-shared/components/__tests__/playground-error.test.tsx`
6. Shows the title/description, and Retry calls `onRetry`.
7. `details.path` is NOT in the document until "Request details" is expanded. Once expanded it shows method, path, status and request id in `font-mono`.
8. Uses `role="alert"` for first-render errors and is announced once.

`features/playground-live-transcription/components/__tests__/live-transcription-screen.test.tsx` (extend)
9. The header run slot starts a session with the chosen `agentSlug`/`language`, and Stop calls `live.stop`.
10. An agent-load failure shows "Couldn't load transcription agents" + Retry, and the route text is hidden by default.
11. Tabs and `?tab=batch` still work, and the pickers stay disabled while busy.

axe: run vitest-axe on the frame and on the pilot screen, in both themes (0 violations).

### File order
1. `features/playground-shared/components/playground-error.tsx` (new) — R4.
2. `features/playground-shared/components/playground-frame.tsx` (new) — wraps `ScreenTemplate` (`@/shared/page/screen-template`) and `CanvasHeader` + `RunBar` + `PersonaControl`, and owns the width constant `PLAYGROUND_MAX_W` plus the scoped key handler.
3. `features/playground-shared/components/playground-canvas.tsx` — add `size?: 'default' | 'narrow'`. Default width comes from `PLAYGROUND_MAX_W`.
4. `app/(console)/playground/layout.tsx` — render `PlaygroundPersonaBar` only for routes not yet on the frame (a small `FRAMED_ROUTES` set with a comment naming the follow-up tickets that drain it). Delete the bar and the set once all five screens are on the frame.
5. `features/playground-live-transcription/components/live-transcription-screen.tsx` — swap to `PlaygroundFrame`, move Start/Stop/Pause into `run` (pending OD-2), and replace the inline agent error with `PlaygroundError`.
6. `features/playground-live-transcription/components/streaming-tab.tsx` — the empty-state Start calls the lifted handler, and the session-card Stop is removed (now in the header).
7. Ticket README: Implementation Summary + evidence.

### Follow-up tickets (one per screen, after the pilot ships)
LLM (move Run, drop the 1440 wrapper) → Voice + DNA (narrow canvas, `actions` slot) → Consultation Scribe (`contentMode="fill"`, multi-step actions; largest, last). The final ticket deletes `PlaygroundPersonaBar` and `FRAMED_ROUTES`.

### Verification criteria
- `pnpm --filter @arcaai/admin-console test lint build` green (paste output).
- Runtime check with `next-dev-loop` on `/playground/live-transcription`: start → transcript streams → stop. Agent-load failure (block `/agents` in the network) shows plain copy, and the details disclosure reveals the route. ⌘+Enter and Esc work. Light and dark themes. Phone width (toolbar wraps, chip truncates).
- axe 0 violations, plus a keyboard-only pass.

## Design Conformance Audit (2026-10-31)

Built screens checked against the canvas "HOPE Playground Redesign" (boards 00, 50.1–50.5).

### Fixed in this pass: shared shell (board 00)
| Design element | Change |
|---|---|
| h1 + identity chip (+ screen badges) on ONE title row, description underneath | `PlaygroundFrame` renders its own header (`data-slot="playground-frame-title-row"`); `CanvasHeader` removed (no other callers) |
| Status reads LEFT of the action ("Idle" · Run) | `RunBar` order: reason → connection chip → progress → button |
| Shortcut shown on the control ("Run ⌘↵", "Stop Esc") | `Kbd` inside the Run/Stop button, `aria-hidden`, with `aria-keyshortcuts` carrying it for assistive tech (accessible names unchanged) |

### Open gaps per screen (NOT built — each needs a decision or data the screen doesn't have)
| Board | Design element | Built today | What it needs |
|---|---|---|---|
| 00 | Config bar of chips under the header (agent · model · language) | Live Transcription has a toolbar of selects; LLM keeps provider/model inside the prompt card | Layout move per screen |
| 00 | 3-zone body: setup rail · input/output · inspector | Each screen keeps its own card grid | Per-screen re-layout (largest item) |
| 00 | Green identity pill "Dr. A. Rao · Tenant · Role" | `PersonaControl` ("Acting as yourself", impersonation popover) | Restyle the trigger and add tenant + role text without losing the switcher |
| 50.5 LLM | Left rail: provider, model, template, parameter sliders, recent runs | Prompt-editor card holds the same controls; no run history | "Recent runs" needs a per-user run list (no endpoint is used for it today) |
| 50.5 LLM | Right inspector: first-token ms, tokens, guardrail, funding/connection/task id, "Show raw request" | Providers & guardrails card + request-summary strip | First-token latency is not measured client-side today |
| 50.5 LLM | Header "Compare ⇆" and "Diff vs previous" | — | New feature (side-by-side runs) |
| 50.5 LLM | Status pill with tokens/s ("Streaming · 41 tok/s") | Connection chip only | Pass `progressLabel` from the stream's chunk count / elapsed time |
| 50.2 Transcription | Pause button, "Recording 02:41" pill | Start/Stop only | Live STT pause/resume (hook + capture), follow-up 4 |
| 50.2 Transcription | Mic picker in the config bar, "Locked while recording" | Mic label shown in the session card | Device enumeration + `deviceId` on start |
| 50.2 Transcription | Input-level strip above the transcript; right "Session" panel (segments, speakers, agent chosen by, previous sessions) | Session controls card + transcript pane side by side | Re-layout; "agent chosen by" needs `agentSource` from the session response; "previous sessions" needs a list read |
| 50.1 Scribe | Header stepper Capture → Transcript → Review → Sign + "Resolve & sign (n)" | Stepping is implicit in the columns; sign-off lives in the case-note column | Lifecycle → step mapping + lifting sign-off into the frame `actions` slot |
| 50.1 Scribe | 4th column "Needs attention" (unsupported values, suggestions, evidence, guardrail) | Correction proposals / citation evidence / guardrail are panels inside the case-note column | Move existing panels into a dedicated column |
| 50.3 Voice | 3-step enrollment stepper (Consent → Record 3 → Verify); profile rows with health + Test match / Re-record | Enrollment card with 3 sample slots; profile list card | Stepper re-layout; "Test match" is a new call |
| 50.3 Voice | "New profile" stays enabled and explains when diarization is off | Disabled with a visible reason (current, accessible) | Design decision: the board's note conflicts with the shipped pattern |
| 50.4 DNA | "Current style" summary (tone / structure / abbreviations) + Before / With your style preview | My-style card shows the report | Summary fields must come from the report schema; the preview needs a sample rewrite call |
| 50.4 DNA | History with Compare / Restore; privacy, redaction, scope and erase in ONE "Manage" drawer | Separate stacked cards (settings, redaction, scope, ingest, reports, erasure) | Re-layout into `DetailDrawer`; "Restore a version" is a new action |

## Implementation Summary
All five Playground screens are on `PlaygroundFrame` (2026-10-31): Live Transcription (pilot), LLM, Voice Profiles, DNA writing style, Consultation Scribe. The layout-level persona bar is gone. Not committed.

| File | Change |
|---|---|
| `features/playground-shared/components/playground-frame.tsx` (new) | `PlaygroundFrame` + `PLAYGROUND_FRAME_REGION` (fluid gutters, 1920px cap). Identity chip in the header, one action slot (`run` → `RunBar`, or `actions`), frame-scoped ⌘/Ctrl+Enter / Esc. |
| `features/playground-shared/components/playground-error.tsx` (new) | Plain-language error with a closed native `<details>` "Request details" disclosure. |
| `features/playground-shared/components/run-bar.tsx` | `disabledReason`: visible text wired by `aria-describedby`. |
| `features/playground-shared/components/playground-persona-bar.tsx` | Split out `PlaygroundIdentity`. The layout bar skips `FRAMED_PLAYGROUND_ROUTES` so the chip never shows twice. |
| `features/playground-live-transcription/components/live-transcription-screen.tsx` | Moved onto the frame. Start/Stop in the header (OD-2). Agent-load failure uses `PlaygroundError`. Plain-language subtitle. |
| `features/playground-live-transcription/components/streaming-tab.tsx` | Removed the empty-state Start, the previous-session Start and the session-card Stop. Kept quota Retry / error Restart. |
| `features/playground-llm/components/playground-llm-screen.tsx` | Moved onto the frame (drops the 1440 wrapper). Header RunBar: Run while idle, with the visible reason "Write a prompt first" / "Provide exactly one context source"; Stop while a stream is live (cancels the task). A pending sync call shows a disabled Stop because it can't be cancelled. Connection chip: connecting / live / error. Plain-language subtitle. |
| `features/playground-llm/components/output-pane.tsx` | Removed the pane's Cancel button and its `onCancel`/`cancelPending` props. Cancel is the header Stop (one control per action, as OD-2). |
| `features/playground-shared/components/playground-persona-bar.tsx` | `/playground/llm` added to `FRAMED_PLAYGROUND_ROUTES`. |
| Tests | LLM: new header test (disabled reason, ⌘+Enter ignored in the prompt textarea, runs from elsewhere in the frame); cancel test now uses the header Stop and asserts no pane Cancel. `output-pane-guardrail.task1050.test.tsx` drops the removed props; the persona-bar test uses a still-unframed route. |
| `features/playground-shared/components/playground-frame.tsx` (wave 3) | `width?: 'wide' \| 'narrow'`. Narrow caps EVERY region (header, toolbar, tabs, content) at 760px, so the title lines up with the cards. Exposed as `data-width` on the frame root. |
| `features/playground-voice-profiles/components/voice-profiles-screen.tsx` | Narrow frame. "New profile" (with its visible diarization-off reason) in the `actions` slot. Plain-language subtitle. |
| `features/playground-dna-style/components/my-dna-style-screen.tsx` | Narrow frame. "Generate my style" in the `actions` slot (a job you can't cancel, so not `run`). Subtitle no longer mentions SSE. |
| `features/playground-shared/components/playground-canvas.tsx` | Removed `PlaygroundCanvas`, which these moves left with no callers, and its test case. Planned `size="narrow"` replaced by the frame's `width` prop: one width owner instead of two nested caps. `SplitCanvas` was already unused before this ticket and is left as is. |
| `FRAMED_PLAYGROUND_ROUTES` | + `/playground/voice-profiles`, `/playground/dna-writing-style`. Only Consultation Scribe still uses the layout bar. |
| Tests (wave 3) | Frame: new narrow-width case. Voice and DNA screen tests assert the narrow frame and the header action inside it; both mock `next/navigation` for the identity chip. Persona-bar test moved to `/playground/consultation`. |
| `features/playground-consultation/components/consultation-demo-screen.tsx` | Wide frame, `contentMode="fill"`, replacing `PageHeader` + `ScreenTemplate`. No header action: capture, generate and sign-off are per-consultation steps in the columns. The governing-workflow badge moved to the `badges` row. Plain-language subtitle (was "… on @arcaai/vox"). |
| `features/playground-shared/components/playground-identity.tsx` (new) | `PlaygroundIdentity` moved here, the only identity surface. |
| Deleted | `playground-persona-bar.tsx` (+ test), `FRAMED_PLAYGROUND_ROUTES`, and `app/(console)/playground/layout.tsx`, whose only job was rendering the bar. The playground segment now inherits the console layout directly. |
| `docs/traceability/admin-console.md` | `playground-shared` module and test lists updated. |
| Tests (wave 4) | Scribe screen test asserts the wide frame, the h1 and the columns inside it. New `playground-identity.test.tsx` carries over the persona-bar's skeleton + PersonaControl cases. |
| Tests (pilot) | New `playground-frame.test.tsx` (6), `playground-error.test.tsx` (3), a persona-bar framed-route case, and screen tests rewritten for OD-2/OD-3/R4. |

Deviation from plan: the empty-state Start was removed instead of kept as a secondary entry, so there is exactly one Start control. Space = pause is deferred (OD-3), because the live hook has no pause.

### Evidence (2026-10-31)
- Red first: both new test files failed on missing modules before the implementation existed.
- `npx vitest run` (admin-console): **661 files, 5,743 tests passed**.
- `pnpm typecheck`: clean. `pnpm lint` (`--max-warnings 0`): clean. `pnpm build`: succeeded.
- Runtime: `/playground/live-transcription` on the running dev server renders the h1, the identity chip in the header (no duplicate layout bar), the header Start session button, and the line tabs. The only console error is a pre-existing 403 from the persona control's impersonation lookup for a non-admin caller. Not exercised: a live mic session in the browser (covered by the screen tests with fake WS/capture), the axe scan, a dark-theme pass, and phone width.

### Evidence — LLM (2026-10-31)
- Red first: the new header test and the updated cancel test failed before the screen change.
- `npx vitest run` (admin-console): **661 files, 5,744 tests passed**. `pnpm typecheck` and `pnpm lint` clean. `pnpm build` exit 0; its "Ecmascript file had an error" lines are pre-existing Edge-runtime warnings from `instrumentation.ts`.
- Runtime: `/playground/llm` on the running dev server renders the frame header with the identity chip, a disabled Run with "Write a prompt first", the three line tabs and the three panes. No horizontal overflow. Not exercised in the browser: a real generation/stream (covered by the screen tests), axe in the browser (the suite's axe test passes), dark theme, phone width.
- Left as is (out of R4, which covers errors only): the prompt card still describes routes ("POST /text-generations/generate …") and the response card says "Runs under your own account". Both are developer copy for a later plain-language pass.

### Evidence — Voice + DNA (2026-10-31)
- Red first: the frame's narrow case and both screens' frame assertions failed before the change.
- `npx vitest run` (admin-console): **661 files, 5,744 tests passed**. `pnpm typecheck` and `pnpm lint` clean. `pnpm build` exit 0.
- Runtime: both routes render on the running dev server with the title, the identity chip and the header action aligned to the 760px card column, and no duplicate layout bar. Not exercised in the browser: an enrollment or a generation (covered by the screen tests), dark theme, phone width.
- Left as is: DNA card headers still print routes (`GET/PUT /settings`, `GET /my-style`), and the DNA "Requires acting as a doctor" reason is visible but not wired with `aria-describedby` (pre-existing). Both are for the plain-language pass.

### Evidence — Consultation Scribe + persona-bar removal (2026-10-31)
- Red first: the Scribe frame assertion failed, and the identity test failed on its missing module.
- `npx vitest run` (admin-console): **661 files, 5,743 tests passed** (−1 net: the persona-bar test file was replaced). `pnpm typecheck` and `pnpm lint` clean. `pnpm build` exit 0.
- Runtime: on this session's dev server (:5178), `/playground/consultation` renders the frame header (h1, plain subtitle, identity chip) above the column workspace and the ScribeFooter. The console shows HTTP 500s from the gateway (`/tenants/me/config`, `/consultations?limit=50`, `/users/me/settings` …); the API side is failing, independent of this change, so the columns stayed on their skeleton/empty state and no consultation flow was exercised in the browser.

### Design-board lanes (2026-10-31)
Five parallel worktree sessions rebuilt one screen each to its board, using only data the screen already has. Lanes ran no gates (owner rule); the orchestrator merged them into `dev-2.3` and ran every gate once.

| Lane | Branch → merge commit | Tier |
|---|---|---|
| Consultation Scribe (50.1): lifecycle stepper, header "Resolve & sign", 4th "Needs attention" column | `agent/task-1109-scribe-1bd400` → `2b0b9bff6` | Opus · high |
| LLM (50.5): setup rail · prompt/output · inspector | `agent/task-1109-llm-20ace0` → `1d4f5d6a9` | Opus · medium |
| Live Transcription (50.2): config bar with mic, level strip, session panel | `agent/task-1109-transcription-aa3acf` → `1326adb67` | Sonnet · high |
| Voice Profiles (50.3): enrollment stepper, profile rows (New profile stays disabled + reason, owner decision) | `agent/task-1109-voice-0dffcd` → `e9b3ada19` | Sonnet · medium |
| DNA writing style (50.4): current-style card, history, "Privacy & data" drawer | `agent/task-1109-dna-953eab` → `023912e8c` | Sonnet · high |

Not built (need new data or features): LLM Compare / Diff / Recent runs / first-token latency; Live Transcription Pause and previous sessions; Voice "Test match"; DNA before/after preview and Restore.

### Evidence — after merge (2026-10-31, `dev-2.3` @ `023912e8c`)
- `npx vitest run` (admin-console): **665 files, 5,765 tests passed**.
- `pnpm typecheck` exit 0 · `pnpm lint` (`--max-warnings 0`) exit 0 · `pnpm build` exit 0. Its five "Ecmascript file had an error" lines are the pre-existing Edge-runtime warnings in `instrumentation.ts`.
- Nothing broke, so no fix commits were needed.
- Runtime, signed in as the seeded `doctor`: all five routes render on the frame with live data. Console errors are designed or pre-existing states: 403 from the persona control's impersonation lookup (doctor is not an admin), 409 from the voice enrollment target with diarization off (the "Speaker diarization is off" state shown), and one 400 not traced to these screens. At an 800px viewport the Scribe's four columns are tight; not checked at desktop width, in light theme or at phone width.
- Lane worktrees removed and their branches deleted after the merge.

### Full width + density pass (2026-10-31, owner request)
- **OD-1 revised:** the frame no longer caps width (the 1920 / 760 caps and the `width` prop are gone). It also adds no gutters of its own: the console shell already pads `p-4 md:p-6`, and the frame's extra `px-4 md:px-6` doubled that. The h1 uses the console's `PageHeader` scale (`text-2xl`).
- Voice Profiles and DNA use a `data-slot="playground-columns"` grid (`xl:grid-cols-2`): enrollment | profiles; style + generate + ingest | history + Privacy & data, with the doctor gate spanning both columns.
- **Card density:** `@arcaai/ui` `Card` gained `size="sm"` (`data-size`, `py-4 gap-4`, 16px header/content/footer gutters via `group-data-[size=sm]/card`). Every playground card uses it, and the redundant `gap-4` overrides and the screens' extra `py-6` wrappers are removed.
- Evidence: admin-console vitest 665 files / 5,765 tests passed; `@arcaai/ui` suite 266 files / 850 tests passed (run because `Card` changed, rule 01); typecheck and lint clean in both packages (one prettier warning on `card.tsx` fixed); `pnpm build` exit 0. Runtime at 1680px: DNA, Voice and LLM fill the width.

### Follow-ups
1. ~~LLM → frame~~ done. 2. ~~Voice + DNA → frame~~ done. 3. ~~Consultation Scribe → frame; delete the persona bar~~ done. 4. Live STT pause/resume (hook + capture) to unlock Space = pause. 5. Plain-language pass on remaining developer copy (LLM prompt card routes, DNA card-header routes, WorkingTenantGate `meta` routes).

## Change History
- 2026-10-31 — Full-width frame + compact `Card size="sm"` on all playground screens.
- 2026-10-31 — Five design-board lanes merged into dev-2.3; gates run once post-merge, all green.
- 2026-10-31 — Design conformance pass: shell header/RunBar now match board 00; per-screen gaps audited (table above).
- 2026-10-31 — Consultation Scribe moved onto the frame (fill mode); PlaygroundPersonaBar, FRAMED_PLAYGROUND_ROUTES and the playground layout deleted; tests/lint/typecheck/build green.
- 2026-10-31 — Voice Profiles and DNA writing style moved onto the narrow frame; PlaygroundCanvas removed; tests/lint/typecheck/build green.
- 2026-10-31 — LLM Playground moved onto the frame; tests/lint/typecheck/build green.
- 2026-10-31 — OD-1 to OD-4 decided. Pilot implemented on Live Transcription; tests/lint/typecheck/build green.
- 2026-10-31 — Ticket created from the Playground design review. Plan written. Waiting on OD-1 to OD-4.
