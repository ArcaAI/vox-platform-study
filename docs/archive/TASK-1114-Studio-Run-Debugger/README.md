# TASK-1114 — Studio Run Debugger (Agent Studio + Workflow Studio realtime test & debug)

**Status:** Completed — closed 2026-11-01 on owner confirmation; merged and pushed on `dev-2.3` (`a0ebe5dab`) · **Type:** feature · **Tier:** Major
**Branch:** `dev-2.3` · **Origin:** owner goal 2026-10-31 · **Builds on:** TASK-1080 (studio UX wave), TASK-1083 (test
metrics), TASK-1086 (agent run history), TASK-1036/1038 (workflow Test tab, run protocol v2), OD-9 composed-prompt records.
**Risk flags:** PHI (rendered prompts/responses in the UI) · workflow/interpreter vocabulary (new admin run event) ·
public contract (run-protocol mirrors in `@arcaai/async-contract`, `vox-node`, `agentic-sdk-v2`) · API route shape (additive).

## Summary
- Done: one shared **Run Inspector** (span tree, waterfall, span detail with Messages / Input-Output / Model / Guardrail / Raw, live log console). It is mounted in a new full-page **Agent Studio** (config | test | inspector, with per-task ASR/TTS/NER panels), in a **debug dock** in the Workflow Studio, and read-only on **run history**. There is a new admin-only `model.response` event, real composed-prompt ids, draft tests for every task, ASR detail, TTS metrics, NER fields, and per-node `calls[]`.
- Gates: turbo build, lint, typecheck and test green; harness 5,087 passed; API e2e 64 passed; console e2e green for TASK-1114. A live browser check in both themes confirmed the trace reaching the inspector for a super admin after the OD-14 fix.
- Known: one pre-existing e2e failure (duplicate "Problems" name in the Workflow Studio inspector) and the minor deferred review items listed below.
- Closed 2026-11-01 (owner confirmed). Follow-ups are the items under "Deferred" plus the pre-existing "Problems" duplicate-name e2e failure.

### Approval record
| Date | Approver | Decision |
|---|---|---|
| 2026-10-31 | Tap Huynh (owner) | OD-1…OD-8 accepted as recommended. Designs must be made in the `hope-v2` design system **before** implementation moves further. |
| 2026-10-31 | Tap Huynh (owner) | Per-task agent boards requested for text generation, ASR, TTS and NER (NER confirmed supported). OD-9…OD-13 accepted as recommended and folded into this plan. |
| 2026-11-01 | Tap Huynh (owner) | Closure confirmed; README archived. |
| 2026-11-01 | Tap Huynh (owner) | **OD-14:** the admin trace stream refused every SUPER_ADMIN who had a working tenant set (a TASK-1038 defect, found by the browser check). Fixed with one narrow unscoped read, `UserRoleAssignmentRepository.hasEnabledSuperAdminAssignmentUnscoped`, used only by `WorkflowRunTraceAccessService`. Rejected alternatives: carrying the role in the stream ticket, or deferring to a new ticket. |

---

## Requirement Analysis

**Goal (owner, 2026-10-31):** a user can build, test and debug an agent or workflow in realtime. They see every useful event, model info, prompt messages, response, duration, usage and detailed log information. The test/debug surfaces follow current best-practice UX.

### Acceptance criteria (each → at least one test, lowest layer that proves it)

| # | Given / When / Then |
|---|---|
| AC-1 | **Given** any v2 event stream (agent run or workflow run) **when** it is folded **then** a `RunTrace` model yields `run → node → attempt → {llm call, guardrail check}` spans with status, start/end, duration, tokens, cost. A late, duplicate or out-of-order `seq` never duplicates a span. |
| AC-2 | **Given** a running test **when** events arrive **then** the span tree, waterfall, canvas overlays (workflow) and log console update live. The Stop control cancels, and partial results stay visible after a cancel or failure. |
| AC-3 | **Given** an LLM span **when** the user opens *Model* **then** they see provider, model, connection (name, or `platform default`), funding tier, attempt n/N, a fallback chain with each failed candidate's error code, parameters (temperature, maxTokens, stream), finish reason, TTFT, total latency, tokens in/out, cost estimate and request id (copyable). |
| AC-4 | **Given** an LLM span with a `composedPromptId` **when** the user opens *Messages* **then** the system/user messages are fetched from `GET admin/composed-prompts/:id` and rendered as role-labelled blocks next to the streamed assistant output. The blocks are PHI-masked until *Reveal* is pressed. A 403 shows "You need Tenant admin to view prompts"; a 404 shows "Not recorded". |
| AC-5 | **Given** the harness or the gateway agent-run makes an LLM call **when** the call settles (ok or error) **then** exactly one admin-only `model.response` event is emitted. It carries `{attempt, provider, model, connectionId?, fundingTier?, outcome, errorCode?, finishReason?, ttftMs?, latencyMs, tokens{in,out}?, costEstimate?, requestId?, composedPromptId?}`. The event is never delivered on the public plane. |
| AC-6 | **Given** an LLM call that is recorded under OD-9 **then** `prompt.composed.composedPromptId` and `model.response.composedPromptId` equal the stored `ComposedPromptRecord.id`. The harness pre-allocates the id, and `POST internal/composed-prompts` accepts it idempotently. |
| AC-7 | **Given** the log console **when** events stream **then** it auto-follows. It pauses when the user scrolls up and shows "Jump to latest (N new)". It filters by level (info/warn/error) and category (run/node/llm/guardrail/io/binding), searches the text, and shows relative or absolute time. Each row expands to masked JSON with *Copy*, and the whole log downloads as masked JSON. |
| AC-8 | **Given** the Agent Studio **when** the user edits the draft and presses Ctrl/⌘+Enter **then** a draft test runs. The config, test input/output and inspector are visible side by side in resizable panes whose sizes persist per viewer. *Live* mode tests the published version through the same inspector. |
| AC-9 | **Given** the Workflow Studio composer **when** the user runs a test **then** a resizable, collapsible bottom Debug console (the Run Inspector) opens under the canvas. Selecting a canvas node selects its span and the reverse. The existing Test tab becomes the maximised form of the same run state, so there is one run store and no duplicate streams. |
| AC-10 | **Given** a finished run **when** the user presses *Re-run* **then** it starts with identical inputs. *Save as fixture* stores the inputs through the existing fixture picker (workflow). |
| AC-11 | **Given** a finished workflow run opened later (`/workflow-runs/[runId]`) **when** the trace loads **then** per-node rollups include per-call model, tokens, cost, TTFT and stop reason from `AiActivityRun` (additive fields on `RunNodeRollupResponse`). |
| AC-13 | (OD-9) **Given** a draft agent whose task is SPEECH_TO_TEXT, TEXT_TO_SPEECH or NAMED_ENTITY_RECOGNITION **when** the user runs a non-dry test **then** the draft spec runs through that task's own path with `runKind=test`, and `DRY_RUN_ONLY` is returned no more. A published version is never used for a draft test. |
| AC-14 | (OD-10) **Given** a completed ASR test job **when** a SUPER_ADMIN or TENANT_ADMIN opens it **then** the admin plane returns:<br>• segments: start, end, speaker, text<br>• words with confidence<br>• detected language with probability<br>• audio duration, word count, VAD/denoise/diarization flags<br>• `servedBy`: chain index, primary/fallback, engine, model<br>• queue wait<br>Text is masked until Reveal, and the read is audited. A lower role gets the same 404/403 as the other prompt and PHI reads. |
| AC-15 | (OD-11) **Given** a TTS test **when** synthesis settles **then** one `model.response` carries `ttfaMs`, `latencyMs` (synthesis), `audioSeconds`, `characters`, `sampleRate`, `format`, `device`, provider, model and `connectionId`. The console test uses blob delivery, so playback and metadata both arrive. |
| AC-16 | (OD-12) **Given** an NER invocation **when** apps/nlp returns entities **then** each `AgentNerEntity` also carries the optional `assertion`, `codes{snomed?,icd?,rxnorm?,loinc?,umls?}` and `normalizedText`. The response carries `vitals` and `metrics{inferenceMs, device, charCount, modelVersion}`. Existing fields are unchanged (additive only). |
| AC-17 | (OD-13) **Given** a test-only override (TTS voice/speed, ASR language, NER threshold) **when** the test runs **then** the override applies to that run only and is never written to the agent version. The UI labels it "This test only". The NER threshold re-filters the existing result on the client, with no new call. |
| AC-12 | a11y: the run state is announced through a polite live region. Tokens are not announced; announcements are buffered and the region has a pause control. Status is never shown by colour alone. Span tree is a WAI-ARIA treeview with arrow-key navigation. Ctrl/⌘+Enter runs, Esc stops. axe reports 0 violations in both themes. |

### Out of scope (follow-ups, listed at close)
Run-vs-run compare/diff · pinned/mocked node output · run a single node · test-case datasets and evals · span replay into the LLM playground · shareable trace links · STT/TTS-specific inspectors beyond the generic span (they render as generic spans).

### Assumptions
- The audience is the same as the existing debug plane. SUPER_ADMIN, or TENANT_ADMIN of the working tenant, may open the admin trace stream and composed-prompt records, and both reads are already audited. A caller below that sees the public-plane trace without Messages.
- Content stays out of the event stream. Message bodies are fetched on demand from the Transit-encrypted OD-9 record, as the harness docstring intends (`apps/harness/src/harness/temporal/interpreter/nodes/core.py:2676`). The stream keeps carrying sizes, ids and metrics only.
- Cost is the price-book **estimate** already used by TASK-1083 (`packages/applications/src/services/run-metrics/run-metrics.response.ts:25`). It is labelled "est.".

### Open questions — owner decisions (recommended answer first)

| OD | Question | Recommendation |
|---|---|---|
| OD-1 | Where should the Agent Studio live? | **A new full-page route `/agents/[agentId]/studio`**, three resizable panes: Config · Test · Inspector. The drawer's *Test run* tab becomes an "Open in Studio" link. The drawer is too narrow for a split debug view. Alternative: keep everything in the drawer, made wider. |
| OD-2 | Workflow Studio: should the Test tab be replaced by a docked console? | **Keep both, backed by one run store.** The bottom dock in Composer is for quick iteration; the Test tab is the maximised view with the inputs panel. Alternative: remove the Test tab. That is a bigger change and its tests would have to be rewritten. |
| OD-3 | Add a new admin-only event type `model.response`, rather than overloading `node.completed`/`output.data`? | **Yes.** One event per call settle is what makes the fallback chain and per-call metrics exact. It is added to all five mirrors plus `tests/contracts/run-protocol.fixture.json`. SDK packages only gain a type literal; the public plane never receives it. **An SDK version bump/release stays yours** (local runbook). |
| OD-4 | Should messages be masked by default in the Messages tab? | **Masked by default, with a per-span *Reveal*.** This matches `lib/phi.ts` and Run History's `reveal=true`. Copy and download use the current mask state. |
| OD-5 | Live (published) agent test transport: move from `invocations?mode=stream` to `POST :slug/runs?runKind=test` plus the admin trace stream? | **Yes.** It gives one protocol for both studios and, after W1, the admin debug events. The draft test keeps its TEXT-task path through a small adapter, because draft versions are not invocable by slug. |
| OD-6 | Gateway agent runs: emit `prompt.composed`/`model.request`/`model.response` too? | **Yes** (`apps/api/src/modules/agent/agent-run.service.ts`). Today agent runs emit public events only, so Live tests would show no model detail. |
| OD-7 | Should AC-11 (per-call metrics on historical workflow traces) be in this ticket? | **Yes, as W2.** It is additive DTO fields read from `AiActivityRun` with no migration. If you want the scope tighter, defer it. |
| OD-8 | Should `/workflow-runs/[runId]` and the agent *Runs* tab also adopt the Run Inspector? | **Workflow run detail: yes, in W3** (its read-only mode is cheap once the component exists). **Agent Runs tab: follow-up.** Its history has no event log, only masked I/O. |

### Per-task agent studio (added 2026-10-31 after the owner asked for designs per agent task) — open for owner decision

`AgentTask` has four values (`packages/database/src/prisma/db_main/enums.prisma:1030`). NER is real end to end:
- the seeded, published `medical-ner` agent (`seed/25-agents.ts:1083`)
- routing policy `nlp.ner` (`seed/16-ai-routing-policy.ts:97`)
- invocable through `agents/:slug/invocations`
- dispatched by realtime `core.agent` nodes (`realtime-node-registry.ts:352`)

The boards `Agent-TextGeneration`, `Agent-ASR`, `Agent-TTS` and `Agent-NER` show the target state. Below are the backend gaps they depend on. **All five were accepted as recommended on 2026-10-31** and are folded into AC-13…AC-17, the backend changes (items 5–8), lanes L-TASKS and L-AGENT-MEDIA, and the test list.

| OD | Question | Recommendation (accepted) |
|---|---|---|
| OD-9 | Draft test for SPEECH_TO_TEXT, TEXT_TO_SPEECH and NAMED_ENTITY_RECOGNITION? Today they are dry-run only: `agent.service.ts:1069-1075` returns 400 `DRY_RUN_ONLY`. | **Yes.** Run the draft spec through each task's existing path with `runKind=test`, so a draft is testable before publishing. |
| OD-10 | ASR test detail: expose segments, words with confidence, speakers, detected language, audio duration, word count and `servedBy` for a test job? Today the console sees only `resultText`. | **Yes, admin plane only.** Show it PHI-masked by default, as Messages is. The data exists in the `apps/stt` DTOs and on `TranscriptionJob.servedBy`. |
| OD-11 | TTS telemetry: surface first audio, synthesis ms, audio seconds, characters, provider, device and connection? The gateway receives the `X-Tts-*` headers and drops them (`agent.controller.ts:1620`). | **Yes.** Carry them on `model.response`, extended with optional media fields (`ttfaMs`, `audioSeconds`, `characters`, `device`). Run the console test in blob mode so the format, sample rate and duration also arrive. |
| OD-12 | NER result: keep `assertion`, ontology codes, `vitals`, `inference_ms` and `device`? `mapNerEntities` drops them (`agent-invocation.service.ts:1066`). | **Yes.** These are additive optional response fields. |
| OD-13 | Test-only overrides (TTS voice/speed, ASR language, NER threshold re-filter) that are not saved to the agent? | **Yes.** The UI marks them "This test only". The NER threshold re-filters on the client; the others are sent per request. |

---

## Current State Evaluation (discovery 2026-10-31: three code scouts + one UX research agent; key facts re-verified by the lead)

### Agent Studio (`apps/admin-console/src/features/agents/`)
- **Location:** a detail drawer (`components/agent-detail.tsx`, 1,414 lines). Tabs are at `:754-760`; *Test run* is at `:759` and *Runs* at `:760`. The Draft editor (`:879-1096`) is a different tab from the test, so you cannot edit and run side by side.
- **Draft test** (`components/draft-test-panel.tsx`): a dry run returns the assembled system/user prompt as two flat `<pre>` blocks, plus resolved provider/model/funding and fragments. A real run streams a TEXT task (`shared/streams/use-task-stream.ts`). It folds `chunk|reasoning|meta|usage|done|error`, and drops `meta` frames and the event order.
- **Live test** (`components/published-test-panel.tsx`): uses `POST agents/{slug}/invocations?mode=stream`, with a custom frame reader (`lib/sse-frames.ts`).
- **Metrics:** `components/run-summary.tsx` shows TTFT, total, tokens, cost estimate, served-by, version and finish reason.
- **Not shown:** event timeline, request/run id, connection, fallback attempts, rendered messages for Live, and a log.

### Workflow Studio (`apps/admin-console/src/features/workflow-studio/`)
- **Layout:** Composer, Test and Integration tabs (`components/workflow-studio-editor.tsx:1133`).
- **Test tab** (`components/test-tab/test-tab.tsx`) already consumes the admin v2 trace stream (`shared/sandbox/api/use-run-trace-stream.ts` → `GET admin/workflow-runs/:runId/trace/stream`). It has:
  - time travel (pause/step/1×–4×)
  - canvas overlays (`canvas/run-overlay.ts`)
  - a Step panel (bound inputs, outputs, attempt, model provider/model only)
  - an Events panel (filters, search, raw JSON)
  - guardrail and human-review panels
- **Not shown:**
  - prompt messages (`prompt.composed` carries sizes only)
  - `model.request.fallback/parameters`
  - any per-call response metrics (no such event exists)
  - cost
  - a waterfall
  - a link from an LLM span to its composed-prompt record

### Backend
- **Run-protocol vocabulary:** `apps/harness/src/harness/temporal/interpreter/run_protocol.py:32-60` (admin types `:56-57`, schemas `:504`, `:544`). It is mirrored in:
  - `packages/async-contract/src/run-protocol.ts`
  - `packages/vox-node/src/core/run-protocol.ts`
  - `packages/agentic-sdk-v2/src/core/run/run-protocol.ts`
  - `apps/admin-console/src/shared/sandbox/api/run-protocol.ts`
  - fixture `tests/contracts/run-protocol.fixture.json`
- **Events are a Redis mirror** (MAXLEN 10,000, retention TTL on the terminal event; `run_events.py:1-40`). Temporal history is the record.
- **Harness emit sites:** `_GenerationTrace` (`nodes/core.py:2676`) emits `prompt.composed`, `model.request` (`:1955`, `:2440`) and guardrail events. Nothing is emitted when a call settles.
- **OD-9 composed-prompt records:**
  - `ComposedPromptRecord` (`packages/database/src/prisma/db_main/composed-prompt.prisma:17`) holds the Transit-encrypted system/user messages.
  - Written fire-and-forget by `composed-prompt.recorder.ts` (gateway) and by the harness through `POST internal/composed-prompts` (`apps/harness/src/harness/services/api_client.py:633`).
  - Read decrypted and audited, by SUPER_ADMIN or TENANT_ADMIN only, at `GET admin/composed-prompts/:id` (`apps/api/src/modules/prompt-inspector/composed-prompt-admin.controller.ts:44`).
  - **`prompt.composed.composedPromptId` is defined in the schema (`run_protocol.py:540`) but never populated.**
- **Gateway agent runs** (`apps/api/src/modules/agent/agent-run.service.ts`) emit only `run.*`, `node.*`, `output.text.delta` and `output.data`.
- **TEXT reply** (`apps/text/src/text/models/responses.py:78-110`, `models/stats.py:116`) already returns the data `model.response` needs: provider, model, usage, latency, finish reason, `ttft_ms`, `total_ms`, and `usage_detail.connection_id` / `request_id`.
- **Historical rollup:** `RunNodeRollupResponse` (`packages/applications/src/services/workflow-run/dto/run-trace.response.ts:29`) has no model, tokens or cost. `AiActivityRun` (`ai-activity-run.prisma:12`) has them per call.

### UI primitives available
- `packages/ui`: `shadcn/resizable.tsx`, `scroll-area`, `timeline/`, `workflow-canvas/`
- admin-console `shared/`: `floating-pane/`, `copy-button.tsx`, `run-metrics/`, `streams/`, `guardrail/`, `reasoning/`
- **Missing:** a JSON viewer, a log console, and a span tree / waterfall.

### Best-practice baseline (research synthesis; sources: Dify, n8n, Langfuse, LangSmith, OpenAI Agents SDK tracing, Vercel AI SDK DevTools, Temporal UI, Phoenix, Braintrust, Anthropic Workbench)

| Must-have | Should-have | Nice-to-have |
|---|---|---|
| Debug surface beside or under the editor, with resizable/collapsible panes | Load a past run into the editor; pin node output | Prompt diff |
| Run → span tree; per-LLM-span model, params, messages, output, tokens, TTFT/latency, finish reason, error | Run compare | Playground span replay |
| Live stream with Stop; auto-follow that pauses on scroll-up; level/type filter | Datasets | Evals |
| Canvas node overlays plus per-node last run | Waterfall | Shareable links |
| Re-run with the same inputs | Min-level filter | — |
| PHI: redaction before storage, permissioned + audited reveal, masked copy/export | Attempt/fallback chain | — |
| Error and empty states, Ctrl/⌘+Enter, status not shown by colour alone, polite run-state announcer | Raw payload with copy | — |

**This ticket covers every must-have** and, among the should-haves, the waterfall, min-level filter, fallback chain, raw payload, Re-run and save-as-fixture. The rest are out of scope.

---

## Implementation Plan

### Target design

**Shared Run Inspector** — `apps/admin-console/src/shared/run-inspector/` (owned by neither feature; both import it)
```
┌ RunHeader ─ status chip · run id ⧉ · request id ⧉ · 3.4 s · TTFT 410 ms · 1.2k→380 tok · $0.004 est · Stop/Re-run ┐
├ Span tree (treeview) ──────┬ Span detail ─────────────────────────────────────────────────────────────────────────┤
│ ▾ run  ✓ 3.4 s             │ [Overview] [Messages] [Input/Output] [Model] [Guardrail] [Raw]                       │
│   ▾ n_summarize ✓ 2.9 s    │  Messages: SYSTEM ▸ (masked · Reveal)   USER ▸   ASSISTANT (streamed)                │
│     ▸ attempt 1 ✗ timeout  │  Model: lm-studio / gemma-4 · conn "Hope default" · attempt 2/2 (fallback from …)   │
│     ▾ attempt 2 ✓          │         temp 0.2 · max 2048 · finish stop · TTFT 410 ms · 2.9 s · 1.2k→380 · $0.004 │
│       · guardrail in ✓     │                                                                                     │
├ [Tree | Waterfall] ────────┴─────────────────────────────────────────────────────────────────────────────────────┤
│ Log console: level ▾ category ▾ 🔍  ⏸ live · ⤓ JSON          12:01:03.410 +0.41 s  model.response  ok …  ▸       │
└────────────────────────────────────────────────────────────────────────────────────────────── Jump to latest (3) ┘
```
- **Model:** `lib/run-trace.ts` is a pure fold from v2 envelopes to `RunTrace` (AC-1). It reuses `shared/sandbox/api/run-fold.ts` ordering, and adapters cover the draft TEXT-task stream.
- **Components:**
  - `run-inspector.tsx` (resizable layout)
  - `span-tree.tsx` (ARIA treeview)
  - `span-waterfall.tsx`
  - `span-detail/*`
  - `log-console.tsx`
  - `json-viewer.tsx` (collapsible, masked)
  - `run-state-announcer.tsx`
  - `use-composed-prompt.ts` (TanStack Query → BFF proxy `admin/composed-prompts/:id`)

**Agent Studio** (`/agents/[agentId]/studio`, OD-1): ScreenTemplate header with version picker, Draft|Live switch, *Run* (Ctrl/⌘+Enter) and *Stop*.
- **Left pane:** the Draft config form, extracted from `agent-detail.tsx`'s Draft tab into a reusable `draft-config-form.tsx`.
- **Center pane:** test input (variables / text / audio upload as today) and the streamed output, with dry-run findings shown inline.
- **Right pane:** the Run Inspector.

**Workflow Studio** (OD-2): the Composer gets a bottom dock (Run Inspector, collapsible, height persisted).
- One run store is shared by the dock and the Test tab: `useTestRun` is lifted into the editor.
- Canvas↔span selection is synced.
- The Test tab keeps the inputs, human-review and guardrail panels; its Step and Events panels are replaced by the inspector.

### Backend changes (additive)
1. **`model.response`** (admin): add it to the harness vocabulary and schema plus the five mirrors and the fixture. The harness emits it in `_GenerationTrace` at call settle, from the TEXT reply and stats. The gateway agent run emits it the same way (OD-6).
2. **`composedPromptId`:**
   - The harness pre-allocates a uuidv7.
   - `POST internal/composed-prompts` accepts an optional `id` and does nothing if a record with that id already exists.
   - The harness puts the id on `prompt.composed` and `model.response`.
   - The gateway recorder does the same for agent runs.
   - No migration: the `id` column already exists.
3. **Agent run admin events** (OD-6): `agent-run.service.ts` emits `prompt.composed`, `model.request` and `model.response`. The admin trace stream must admit `kind=AGENT` runs; verify this first and add it if missing.
4. **Historical per-call metrics** (OD-7): add `calls[]` to `RunNodeRollupResponse` from `AiActivityRun`, batched in one query per trace (no N+1).
5. **Draft test for every task** (OD-9): `packages/applications/src/services/agent/agent.service.ts:1069-1075`. Replace the `DRY_RUN_ONLY` refusal with per-task dispatch of the draft spec:
   - STT: a transcription job carrying the draft `resolvedSpec`
   - TTS: synthesis with the draft parameters
   - NER: classify with the draft labels and threshold
   All three are marked `runKind=test`. The ack/finalize contract gains a task-shaped result.
6. **ASR test detail** (OD-10):
   - New admin read `GET admin/audio/transcription-jobs/:id/detail` in `apps/api/src/modules/streaming/admin-transcription-job.controller.ts`.
   - New DTO next to `packages/applications/src/services/stt/job/dto/job.response.ts`.
   - Source: decrypt `encryptedResultMetadata` with the prompt-inspector audience and audit the read.
   - First lane step: verify that the segments and words are in that metadata. If they are not, record it and persist them on completion; that needs no migration if the encrypted JSON holds them.
7. **TTS telemetry** (OD-11):
   - The `apps/api/src/modules/agent/agent.controller.ts` speech path (around `:1487-1625`) maps the `X-Tts-*` headers onto `model.response` and onto the blob JSON.
   - The console calls `delivery: "blob"`.
   - `tts-blob-delivery.ts` already carries the sample rate and audio seconds.
8. **NER mapping** (OD-12): `mapNerEntities` (`packages/applications/src/services/agent/agent-invocation.service.ts:1066`) keeps assertion, codes and normalized text. The NER branch (`:640-672`) returns `vitals` and the metrics. Add the matching optional fields to `AgentNerEntity` (console `features/agents/api/types.ts:226`).

### Waves & lanes (worktrees off `dev-2.3`; lanes run ONLY their own changed test files — the lead gates once after the merge)

| Wave | Lane | Tier | Owns (exclusive) |
|---|---|---|---|
| W1 | **L-PROTO** contract | opus · medium | `apps/harness/.../interpreter/run_protocol.py`, `nodes/core.py` (`_GenerationTrace`), `services/api_client.py`, `services/composed_prompt_recorder.py`, the 4 TS mirrors, `tests/contracts/run-protocol.fixture.json` |
| W1 | **L-AGENT-RUN** gateway | opus · medium | `apps/api/src/modules/agent/agent-run.service.ts` (+ its tests), `apps/api/src/modules/workflows/workflow-run-trace.controller.ts` (admit AGENT), `packages/applications/src/services/composed-prompt/{composed-prompt.recorder.ts,composed-prompt.service.ts,dto/composed-prompt.dto.ts}`, `apps/api/src/modules/internal/composed-prompt-internal.controller.ts` |
| W1 | **L-INSPECTOR** UI core | opus · medium | `apps/admin-console/src/shared/run-inspector/**` (new). Built against the frozen `model.response` schema below, using fixtures |
| W1 | **L-TASKS** per-task backend (OD-9…12) | opus · medium | `packages/applications/src/services/agent/agent.service.ts` (draft-test dispatch), `agent-invocation.service.ts` (NER mapping and metrics), `packages/applications/src/services/stt/job/**` (detail DTO and service), `apps/api/src/modules/streaming/admin-transcription-job.controller.ts`, `apps/api/src/modules/agent/agent.controller.ts` (speech path and TTS metrics), `apps/api/src/modules/agent/tts-blob-delivery.ts`, `apps/api/src/modules/agent-admin/agent-admin.controller.ts` (test ack/finalize shape), and their tests. **Must not touch** `agent-run.service.ts` (L-AGENT-RUN) |
| W2 | **L-AGENT-STUDIO** | opus · medium | `features/agents/**` except `features/agents/components/task-panels/**`; `app/(console)/(tenant)/agents/[agentId]/studio/**` |
| W2 | **L-AGENT-MEDIA** per-task test panels (OD-9…13 UI) | opus · medium | `features/agents/components/task-panels/**` (new): ASR (waveform, speakers, transcript), TTS (SSML editor, voices, takes), NER (highlights, entity table, threshold re-filter), and text-generation structured output. It mounts into the studio through a `TaskTestPanel` slot that L-AGENT-STUDIO freezes first |
| W2 | **L-WF-STUDIO** | opus · medium | `features/workflow-studio/**`, `shared/sandbox/api/run-protocol.ts` (consumer side only, after L-PROTO merges) |
| W2 | **L-ROLLUP** | sonnet · medium | `packages/applications/src/services/workflow-run/**` (rollup `calls[]`), its controller test |
| W3 | **L-RUNS** (OD-8) | sonnet · medium | `features/workflow-runs/**` read-only inspector adoption |
| W3 | Review | opus/fable · high | three lenses: correctness, PHI/tenancy, UX/a11y |

The merge order is W1 (PROTO → AGENT-RUN → INSPECTOR), then W2, then W3. The lead owns every merge, `pnpm install`, the DB and the infra.

**Frozen W1 contract — `model.response` data (closed schema):**
`attempt:int≥1, provider:str, model:str, connectionId?:str, fundingTier?:'byok'|'platform', outcome:'ok'|'error'|'cancelled', errorCode?:str, finishReason?:str, ttftMs?:int, latencyMs:int, tokens?:{in:int,out:int}, costEstimate?:{amount:number,currency:str}, requestId?:str, composedPromptId?:str`. Visibility `admin`, delivery `required`.

Optional media fields (OD-11, OD-12), added to the same closed schema:
- `ttfaMs?:int`
- `audioSeconds?:number`
- `characters?:int`
- `sampleRate?:int`
- `format?:str`
- `device?:str` (the closed vocabulary from `agent.controller.ts:281`)
- `inferenceMs?:int`
- `modelVersion?:str`

An LLM call never sets them. A TTS or NER call sets only its own fields.

**Frozen W1 interfaces between lanes (set 2026-10-31 at go):**
- **Composed-prompt id.**
  - `RecordComposedPromptRequest` gains `id?: uuid`. A record with an existing id in that tenant is a no-op returning 202 (L-AGENT-RUN).
  - The harness sends it (L-PROTO).
  - On the gateway, agent runs set the CLS key `composedPromptId`, and `ComposedPromptRecorder` uses it when it is present. So `agent-invocation.service.ts` (L-TASKS) is not edited for this.
- **Agent runs.** They cover TEXT_GENERATION and NER only (`agent-run.service.ts:40`). TTS and ASR are not v2 runs, so their inspector spans come from two adapters, `fromTtsBlob` and `fromTranscriptionJobDetail` (L-INSPECTOR), fed by the shapes below.
- **TTS blob response.** It gains `metrics?: {ttfaMs?, synthesisMs?, audioSeconds?, characters?, sampleRate?, format?, device?, provider?, model?, connectionId?, byteSource?, responseBytes?}` (L-TASKS). AC-15's "`model.response`" is delivered as this object for TTS, with the same field names, because TTS has no run stream.
- **ASR detail.** `GET admin/audio/transcription-jobs/:id/detail[?reveal=true]` returns:
  - `{jobId, status, agentSlug?, agentVersionId?, queuedAt, startedAt, completedAt, queueWaitMs?, processingMs?}`
  - `audio{durationSeconds?, sampleRate?, vadApplied?, denoiseApplied?, diarizationApplied?}`
  - `language?{code, probability?}`, `wordCount?`, `charCount?`
  - `servedBy?{chainIndex, source:'primary'|'fallback', modelSlug?, provider?, engine?}`
  - `retryCount`, `maxRetries`
  - `segments: Array<{start, end, speakerId?, text: string|null, words?: Array<{word, start, end, confidence?}>}> | null`
  - `masked: boolean`, `payload: 'present'|'expired'|'absent'`

  When masked, `text` is null and `words` are omitted (L-TASKS).
- **NER.**
  - `AgentNerEntity` gains `assertion?: 'PRESENT'|'ABSENT'|'HISTORICAL'|'FAMILY'|'HYPOTHETICAL'|null`, `normalizedText?: string|null` and `codes?: {snomed?, icd?, rxnorm?, loinc?, umls?}`.
  - The response gains `vitals?: Array<{name, value, unit?}> | null`.
  - `RunMetrics` gains optional `inferenceMs?`, `device?`, `charCount?` and `modelVersion?` (L-TASKS).
- **Draft test, non-text** (OD-9, L-TASKS).
  - `POST admin/agents/:id/test {dryRun:false, mediaId?, overrides?{voice?, speed?, language?, languageMode?}}` returns an ack with `result`, one of:
    - `{kind:'ner', entities, vitals, metrics}`
    - `{kind:'tts', mediaId, url, expiresAt, format, sampleRate, durationMs, metrics}`
    - `{kind:'stt', jobId}`, which the client polls; then it reads the detail.
  - Overrides apply to that run only. On the published business-plane endpoints, overrides are used only if the endpoint already accepts them; W1 adds no new public request fields.

**Merge order:** W1 = L-PROTO → L-AGENT-RUN → L-TASKS → L-INSPECTOR. W2 = L-AGENT-STUDIO, L-AGENT-MEDIA, L-WF-STUDIO, L-ROLLUP.

### Test list (RED first, per AC)

| AC | Test (new file unless noted) | Layer |
|---|---|---|
| 1 | `shared/run-inspector/lib/__tests__/run-trace.task1114.test.ts`: span tree from a recorded fixture; dedupe/out-of-order `seq`; fallback attempts as siblings; agent `nodeId:"agent"` | unit |
| 2 | `run-inspector.task1114.test.tsx`: live append updates tree and log; Stop → cancel call; partial output kept after `run.failed` | component |
| 3 | `span-detail-model.task1114.test.tsx`: every field in AC-3; "platform default" when no connection; copy request id | component |
| 4 | `span-messages.task1114.test.tsx`: fetch by id; masked → Reveal; 403 and 404 copy | component |
| 5 | harness `tests/unit/temporal/interpreter/test_task1114_model_response.py`: one event per settle (ok, error, fallback); never on the public plane; schema-valid. `packages/async-contract/src/__tests__/run-protocol.task1114.test.ts`: fixture parity | unit/contract |
| 5/6 | `apps/api/src/modules/agent/__tests__/agent-run.admin-events.task1114.test.ts`: admin events emitted; ids match the recorder | unit |
| 6 | `composed-prompt.recorder.task1114.test.ts`: caller-supplied id is honoured and idempotent; harness `test_task1114_composed_prompt_id.py` | unit |
| 7 | `log-console.task1114.test.tsx`: auto-follow, pause on scroll, N-new pill, filters, search, masked download | component |
| 8 | `agent-studio.task1114.test.tsx` + e2e `apps/admin-console/tests/e2e/agent-studio.task1114.spec.ts`: Ctrl/⌘+Enter runs, panes visible, Live via runs | component + e2e |
| 9 | `workflow-studio-dock.task1114.test.tsx` + e2e extension of `workflow-studio.spec.ts`: dock opens; node↔span sync; one stream | component + e2e |
| 10 | `rerun.task1114.test.tsx`: same inputs; save as fixture | component |
| 11 | `run-trace.service.calls.task1114.test.ts`: `calls[]` built from one batched query | unit |
| 13 | `packages/applications/src/services/agent/__tests__/agent.draft-test.tasks.task1114.test.ts`: STT/TTS/NER drafts dispatch with the draft spec and `runKind=test`; a published version is never used. Update `agent.draft-test.task890.test.ts`, whose `DRY_RUN_ONLY` expectation is now obsolete (reason recorded in the commit) | unit |
| 14 | `packages/applications/src/services/stt/job/__tests__/job-detail.task1114.test.ts`: segments, words, language, servedBy and duration; masked by default; audited reveal; non-admin refused before any row is resolved. Controller test for `admin-transcription-job.controller.ts` | unit |
| 15 | `apps/api/src/modules/agent/__tests__/agent.controller.tts-metrics.task1114.test.ts`: `X-Tts-*` → `model.response` and blob JSON; streamed mode has no synthesis ms | unit |
| 16 | `packages/applications/src/services/agent/__tests__/agent-invocation.ner.task1114.test.ts`: assertion, codes, vitals and metrics kept; old fields unchanged. Extend `agent-invocation.ner.task930.test.ts` only if its fixtures need the new fields | unit |
| 17 | `features/agents/components/task-panels/__tests__/{asr,tts,ner,text}-panel.task1114.test.tsx`: overrides are labelled and sent per request, never saved; NER threshold re-filters without a call; ASR waveform/transcript keyboard access; TTS takes | component |
| 12 | axe in every component test above, run in both themes; `span-tree` keyboard test; announcer test | component |

### Test-impact map (found by grepping the changed symbols)
- **Update:**
  - `features/agents/components/__tests__/agent-detail.task1080.test.tsx` and `agent-detail.task890.test.tsx`: the *Test run* tab becomes an "Open in Studio" link.
  - `published-test-panel.task1080.test.tsx` and `.pre-summary.task1091.test.tsx`: the transport moves to `:slug/runs` (OD-5).
  - `draft-test-panel.*` (4 files): the panel moves into the studio, and its assertions are kept.
  - `features/workflow-studio/components/test-tab/__tests__/test-tab.test.tsx`: the Step and Events panels are replaced by the inspector.
  - `event-display*.test.ts`: kept if `event-display.ts` is reused by the log console; otherwise moved.
  - `shared/sandbox/api/__tests__/run-protocol.test.ts` and `run-fold.test.ts`: the new type.
  - `packages/async-contract/src/__tests__/run-protocol.test.ts`, the vox-node and agentic-sdk-v2 `run-protocol.task1039.test.ts`, and harness `test_task1038_run_protocol_parity.py`: the vocabulary count and fixture.
  - `shared/docs/__tests__/sse-frame-protocol.test.ts`: the docs list of event types.
  - e2e `agents.spec.ts` and `workflow-studio.spec.ts`: selectors.
- **Update (OD-9…13):**
  - `packages/applications/src/services/agent/__tests__/agent.draft-test.task890.test.ts`: the `DRY_RUN_ONLY` refusal becomes per-task dispatch.
  - `agent-invocation.ner.task930.test.ts` and `agent.service.test.ts`: NER output shape.
  - `apps/api/src/modules/agent/__tests__/agent.controller.tts-compute.task959.test.ts`, `agent.controller.tts-connection.task958.test.ts` and `tts-blob-delivery.task1036.test.ts`: new metrics.
  - `packages/applications/src/services/stt/job/__tests__/transcriptionJob.service.test.ts`: detail read.
  - `apps/admin-console/src/features/transcription-jobs/api/__tests__/transcription-jobs-api.test.ts`: only if the shared types move.
  - `published-test-panel.task1080.test.tsx`: the STT/TTS/NER branches move to `task-panels`.
  - e2e `apps/api/tests/e2e/tenant-admin-tail-surfaces.spec.ts`: the new admin route.
- **Delete:** none planned.

### Gates (lead, once, after the final merge)
- **Stage ③:** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`, `pnpm harness:test`, and `pnpm --filter @arcaai/api exec tsc --noEmit`.
- **Harness replay compatibility:** `workflows.py` is not touched; `nodes/core.py` emits only.
- **API e2e:** for agent runs and composed-prompts.
- **admin-console Playwright:** `agents`, `agent-studio`, `workflow-studio` and `workflow-runs`.
- **Runtime check** in the browser, both themes, with an axe scan.
- **Not on this list:** no DB migration; the `gen:*` checks run if the DTOs change OpenAPI.

## Implementation Summary
### W1 — merged into `dev-2.3` 2026-11-01 (local, not pushed)
| Lane | Merge | What landed |
|---|---|---|
| L-PROTO | `9ea1b1029` | Admin-only `model.response` in the harness vocabulary plus all four TS mirrors and the fixture. The harness emits one per call settle. It pre-allocates a uuidv7 `composedPromptId`, puts it on `prompt.composed` and on ok `model.response`, and sends it as the record `id`. Error and cancelled responses carry no id, because no record is written for them. |
| L-AGENT-RUN | `755d84d7f` | `RecordComposedPromptRequest.id` (idempotent), and the recorder reads the CLS `composedPromptId`. Agent runs (TEXT and NER) emit admin `prompt.composed`, `model.request` and `model.response`; `toPublicRunEvent` drops them on the public plane. The admin trace stream admits `kind=AGENT` runs. |
| L-TASKS | `e79a5abce` | Draft test for STT, TTS and NER (no more `DRY_RUN_ONLY`), with test-only overrides. `GET admin/audio/transcription-jobs/:id/detail`: segments and words come from `encryptedResultMetadata`, masked by default, and reveal is audited. TTS blob `metrics`. NER keeps assertion, codes and vitals, and `RunMetrics` gains inferenceMs, device, charCount and modelVersion. |
| L-INSPECTOR | `640a2b80c` | `shared/run-inspector/**`: the fold plus adapters (`fromTaskStream`, `fromTtsBlob`, `fromTranscriptionJobDetail`), header, ARIA span tree, waterfall, span detail tabs, log console, JSON viewer, announcer and `useComposedPrompt`. 58 tests with axe in both themes. Not mounted yet (W2). |

**Orchestrator integration fixes after the merges:**
- `592a577b0`:
  - Real `ModelResponseData` and CLS keys in agent-run, plus the async-contract barrel export.
  - The `workflow_run_trace:` ticket mint also finds agent runs. The console's ticketed SSE for an agent run was a 404 before; there is a new test for it.
- `24cb003f2`:
  - Agent runs pass the model target and NER call facts, so failed TEXT runs and NER runs also emit `model.response`.
  - Two run tests had expected only public events and fixed seqs. They now check each event on its own plane.
- `7e680eb14`:
  - The agent barrel exports `AgentDraftTestService` (the gateway typecheck had failed on it).
  - The Workflow Studio event list categorises and summarises `model.response`.
- `a591e64c4`: the inspector re-exports the merged type.

**Integration checks run, between waves only:**
- `pnpm --filter @arcaai/api exec tsc --noEmit` exit 0
- admin-console `tsc --noEmit` exit 0
- vox-node and vox `typecheck` exit 0
- `@arcaai/async-contract` and `@arcaai/applications` build exit 0

**Stage-③ gates NOT RUN yet:** turbo build/lint/test, `harness:test`, e2e, the five API artifacts, and the browser check. Per the owner rule they run once, after the last wave.

**Known follow-ups:**
- An ASR test job is not flagged as a test, because `TranscriptionJob` has no test flag.
- The ASR detail's `sampleRate` is never stored.
- `payload:'expired'` is never emitted for ASR, because nothing purges the ciphertext.
- Inspector "attempt n/N" counts only the calls seen so far.

### W2 — merged into `dev-2.3` 2026-11-01 (local, not pushed)
The slot between the studio and the task panels was frozen first, in `8918b4db4` (`features/agents/components/task-panels/types.ts`).

| Lane | Merge | What landed |
|---|---|---|
| L-ROLLUP | `160d63230` | `RunNodeRollupResponse.calls[]` (`RunCallResponse`, using the `model.response` vocabulary), filled from one tenant-scoped `AiActivityRun` read per trace (cap 2,000 rows) and grouped by `nodeId`. Cost is `costMicros/1e6` in USD, the price-book default, as `run-metrics.service.ts` does. Outcome: OK → ok, SKIPPED → cancelled, ERROR/TIMEOUT/DEGRADED → error (DEGRADED = an interrupted call). |
| L-WF-STUDIO | `992e50223` | `useTestRun` is lifted into the editor: one run store and one stream for the Composer and the Test tab. A collapsible, keyboard-resizable debug dock with a persisted height. Canvas ↔ span selection is synced. The Test tab's StepPanel and EventsPanel are deleted, replaced by the inspector. |
| L-AGENT-MEDIA | `1fe8d7f7b` | `task-panels/**`: ASR (waveform regions, speakers, word confidence, masked until Reveal), TTS (SSML editor, per-run overrides, takes), NER (highlights, entity table, client-side threshold, vitals), and `StructuredOutputView`. |
| L-AGENT-STUDIO | `c5f931fc6` | `/agents/[agentId]/studio`, addressed by lineage slug or version id: header with Draft/Live, Run (Ctrl/⌘+Enter), Stop (Esc) and Re-run of the last sent request. Panes: extracted `draft-config-form.tsx`, the test pane and the Run Inspector. Live runs go through `POST agents/:slug/runs?runKind=test` plus the admin trace stream. The drawer's Test run tab is now an "Open in Studio" link. |

**Orchestrator fixes after the merges:**
- `b6afa7da6`:
  - `published-test-panel.tsx` had no mount left, so it is deleted with its two tests. Each behaviour they pinned has a new home: `live-text-panel`, `TestFailurePanel`, the inspector, or `task-panels`.
  - The TASK-1091 pre-summary treatment (reserved, aria-busy output and the allergy-check marker) is ported into `live-text-panel` with its four cases. The gateway guard already runs on the runs path (`executeTextStreamed` → `invokeText`).
  - e2e `agents.spec.ts` now follows the studio link.
- `20bd9a54c`: `RunInspector` passes `onSelectNode` to `LogConsole`, so double-clicking a log row selects its node.

**Integration checks run, between waves only:**
- admin-console `tsc --noEmit` exit 0
- `@arcaai/applications` `tsc --noEmit` exit 0
- the merged W2 component tests, run together: 19 files, 156 tests passing

**Known follow-ups, added in W2:**
- TTS voice and speed overrides are draft-only (the published `/speech` takes `text`/`ssml` only), and there is no TTS language override in the draft DTO.
- The voice field is free text, because the console has no voice catalogue client.
- The inspector has no `hidePhi` prop. It always masks, with its own Reveal, which is the stricter direction.
- Workflow Studio has no Ctrl/⌘+Enter; the dock's empty state links to the Test tab.
- The old Events panel's "jump the run view back to this event" is gone; Freeze, Step and Play remain.
- The new read of a node's past model calls fails the whole trace read on a repository error. The step-history read beside it tolerates a 404.

### W3 — merged into `dev-2.3` 2026-11-01 (local, not pushed)
- **L-RUNS** (`3cf8dc64f`): `/workflow-runs/[runId]` shows a read-only Run Inspector fed by the stream the screen already opened. For a finished run that stream replays every stored v2 event, so there is still one stream per run. Graph ↔ span selection is synced. The node drawer gets a "Model calls" section from `calls[]`. A pruned trace keeps the old views.

### Review (three lenses, opus · high, read-only) and fixes
All three reviewers worked from the same scope: the 155 files changed since `e1466ccec`. The orchestrator re-verified every major finding against the code before fixing it.

| ID | Lens | Finding | Fix |
|---|---|---|---|
| PHI-1 | PHI | A service account holding only `svc:admin:transcription-job:read` could read revealed ASR transcripts. `assertPromptInspectorAccess` passes every service account. | `0f7186435`: the detail service refuses a service account before any row is read |
| PHI-2 | PHI | Span outputs were shown unmasked by default | `3bb80c393` (lane `18f231f6f`) |
| PHI-3 | PHI | Masking kept structural keys at any depth (`name`, `message`, `label` inside output values), including in the masked download | `3bb80c393` (`a69e1bc64`): everything under a payload key is masked |
| C-1 | correctness | NotePlan calls (several `model.response` events per candidate) collapsed into one span | `3bb80c393` (`b22221b7f`, `b122d2d1b`): one span per settled call; the node sums tokens and cost |
| C-2 | correctness | A terminal `run.resync` left call spans `running` | `3bb80c393` (`991f3dce0`) |
| U-1…U-7 | UX/a11y | Esc cancelled a run while closing a popup; Re-run skipped the save; focus was lost on Run/Stop; a single announcer was needed with a visible Pause; a lost stream showed no state; reflow at 200% zoom and the dock height; connection names; Messages and connection copy; a keyboard path from a log row to its step | `3bb80c393` + `b25b25647` (lane commits listed in the lane reports), `4108529b4` (shortcut hint) |
| C-7 | correctness | A superseded live run was cancelled only in the browser | `b25b25647` (`1fac854af`) |

**Deferred: minor, recorded and not fixed.**
- **PHI-4:** the TTS blob `metrics.connectionId` is on the business-plane `/speech` response. It is an internal id, not a secret.
- **Correctness:**
  - **C-3:** `composedPromptId` is announced before its record exists, so a failed call shows "Not recorded". A NotePlan record holds the plan call's own messages.
  - **C-4:** with no Transit provider, the gateway emits `model.request` only at settle.
  - **C-5:** the CLS id is latent: a second record in one invocation would be dropped.
  - **C-6:** `model.response ok` can be followed by `run.cancelled` in a race.
- **UX:**
  - Duplicate live regions in the older status bars.
  - No colour legend for speakers on the ASR waveform.
  - The run-history call list has no TTFT and no connection, because `AiActivityRun` stores neither.
  - The inspector does not follow the replay scrubber.

### Stage-③ gates (orchestrator, once, after the final merge)
| Gate | Result |
|---|---|
| `pnpm turbo run build lint typecheck test --filter=...[e1466ccec~1]` | 45/46 tasks green. `@arcaai/admin-console#test` had 693 files and 5,960 tests passing, but 8 unhandled errors from `run-trace-screen.test.tsx`: its ResizeObserver stub lacked `borderBoxSize`, which the W3 inspector panels read. Fixed in `dc69ac74b`; re-run `pnpm turbo run test --filter=@arcaai/admin-console`: 11/11 tasks, exit 0. The filter also covered the TASK-1100…1105 packages in the same range (applications, domains, database, api, vox-node, agentic-sdk-v2, types), all green. |
| Harness (`python -m pytest apps/harness/src/harness/tests/`, the `harness:test` suite without `conda run`) | `5087 passed, 3 warnings in 624.07s`, exit 0 |
| Five API artifacts | Regenerated and committed by the TASK-1100 session at `d4250c53b` / `62206f6d1`. That run includes the TASK-1114 surface, and its `api:openapi:check`, `api:portal:check` and `vox-node gen:admin:check` were green. |
| API e2e (`RESET_DB=false`, shared stack seeded at `c170ce86e`, test API at `563cbc740`) | agent-run(-history) cross-tenant, agent draft test, transcription-job cross-tenant, tenant-admin tail surfaces, agent management contract, route-authz matrix: **64 passed, 2 skipped**, exit 0 |
| Console Playwright, agents + agent-studio | agents: 8 passed (the skips need seed data). agent-studio: first every case skipped because of a spec race (`count()` before the grid rendered); fixed in `38b2daa2d`. Then **5 passed, 1 skipped** (no open draft in the seed): three panes, Live via `runs?runKind=test` reaching the inspector, axe 0 in light and dark. axe in a real browser found `scrollable-region-focusable` on the studio panes, which jsdom cannot see; fixed in `38b2daa2d`. |
| Console Playwright, workflow-studio + workflow-runs | Both specs were stale before TASK-1114 (renamed UI from TASK-965/1080/893); brought current in `d94755271`, deleting 2 tests of removed features. **26 passed** (all 7 TASK-1114 debug-dock tests), 4 skipped (no seeded workflow runs), **1 failed, pre-existing**: with the node inspector open, the toolbar "Problems" button and the inspector's "Problems" tab share one accessible name. |
| Browser check (in-app browser, console on :5179 against the test API) | The Agent Studio renders: tenant gate, skeleton, stacked layout at narrow width, Draft/Live with reasons, Run disabled with a reason. A Live run first answered 403 `RUN_TRACE_FORBIDDEN` on `trace/stream` for the super admin; that was the TASK-1038 defect, fixed under OD-14 in `70580598f`. **After the owner-approved restart of the test API on the fixed build:** the stream answers `200`, and the inspector shows 6 events, the span tree Run → node → Attempt 1 → LLM call, and the failure `MODEL_UNAVAILABLE` (the test stack has no model). The Model tab shows provider `lm-studio`, model, "Platform default" connection with platform funding, attempt 1 of 1, streaming, latency, and the fallback chain. The check also found the inspector's span tree and detail overflowing narrow panes, scrolling the details out of reach; fixed in `0c9b1d865` (e2e RED `{left:171, overflow:171}` → GREEN). Checked in **light and dark** (the app's own theme toggle); the theme was left on light. The U-6 "live trace unavailable" alert with Retry was seen working before the fix. |

## Change History
- 2026-11-01: closed on owner confirmation; status Completed; moved to `docs/archive/`.
- 2026-11-01: closure work. Real-browser e2e and the browser check found three more issues, all fixed: studio pane scrollers a keyboard user could not reach (`38b2daa2d`), the super-admin trace 403 (OD-14, `70580598f`), and inspector overflow in narrow panes (`0c9b1d865`). The stale workflow e2e specs were brought current (`d94755271`). Pushed `dev-2.3`.
- 2026-11-01: W3 (L-RUNS) merged. A three-lens review found 2 major PHI, 2 major correctness and 7 major UX issues; all majors were fixed and merged. Stage-③ turbo and harness gates are green. E2E and the browser check are pending the shared test stack.
- 2026-11-01: W2 merged into `dev-2.3` in this order: L-ROLLUP → L-WF-STUDIO → L-AGENT-MEDIA → L-AGENT-STUDIO. Then the post-merge cleanup above. Merges were coordinated with the TASK-1100…1105 session, which shares the primary checkout.
- 2026-11-01: W1 merged into `dev-2.3` in this order: L-PROTO → L-AGENT-RUN → L-INSPECTOR → L-TASKS. L-INSPECTOR went before L-TASKS because it touches only its new folder.
  - The orchestrator verified each lane's tests itself before merging, and made the integration fixes listed in the Implementation Summary.
  - The W1 worktrees and branches were removed after merging.
  - Lane note: L-AGENT-RUN, L-TASKS and L-INSPECTOR ran `vitest related` (wider than "own tests only"). Nothing broke; recorded for the next brief.
- 2026-10-31: the owner said **go** for W1. Four lanes were launched (opus, medium effort) in sibling worktrees `../hope-v2-task-1114-{proto,agentrun,tasks,inspector}` on branches `task-1114-*` from `e1466ccec`. node_modules are symlinked from the primary; there is no install in the worktrees. Lanes run only their own test files.
- 2026-10-31: the owner accepted OD-9…OD-13. They are folded in as:
  - AC-13…AC-17
  - backend items 5–8
  - the optional media fields on `model.response`
  - lanes L-TASKS (W1) and L-AGENT-MEDIA (W2)
  - test rows 13–17 and the test-impact additions

  `admin-transcription-job.controller.ts` sits in `apps/api/src/modules/streaming`, which the TASK-1100…1105 session also touches; it was told.
- 2026-10-31: added 4 per-task agent boards (text generation, ASR, TTS, NER; NER confirmed real end to end). The backend gaps they need are recorded as OD-9…OD-13, which await the owner.
- 2026-10-31: designs made in the hope-v2 tokens (`globals.css`, light and dark). There are 5 boards: Agent Studio live draft test, Agent Studio messages and log, Workflow Studio debug dock, Workflow Studio waterfall, and Run Inspector states. The master copy is `~/agent-hub/designs/hope-v2/studio-run-debugger/`, and the canvas is https://claude.ai/artifact/9tkCAnXg81GEbbaGduNVPg. Implementation waits on the owner's review.
- 2026-10-31: ticket opened (Claude). Discovery used three scouts and one research agent, and the lead verified the OD-9 record path, the empty `composedPromptId`, and that agent runs emit no admin events. The plan and OD-1…OD-8 are recorded here, and the work awaits the owner's go.
