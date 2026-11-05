# TASK-1152 — Make past streamed consultations playable

| | |
|---|---|
| **Status** | Review (applied to all tenants on dev; awaiting owner closure) |
| **Type / tier** | feature / **Major** |
| **Risk flags** | PHI, tenancy, data migration on a live environment |
| **Branch** | `dev-2.3` |
| **Rules** | 00, 01, 04, 05, 06, 09 |
| **Follows** | TASK-1151 OD-3 |

## Requirement Analysis

**Problem.** Sessions recorded before TASK-1151 have WAVs in `hope-recordings-*`, but no `AudioRecording` rows and no manifest, so `GET admin/consultations/:id/recording` answers 404 `RECORDING_NOT_READY`.

### Acceptance criteria

| AC | Given | When | Then |
|---|---|---|---|
| AC-1 | any run without `--apply` | it finishes | nothing was written, and it reports counts per tenant and per skip reason, with ids and sizes only |
| AC-2 | a session whose job names a consultation in the bucket's tenant, with a non-empty WAV | `--apply` runs | the session is one part of that consultation's manifest, with `Media` rows for each stored side |
| AC-3 | a consultation with several sessions | it is backfilled | parts follow session start order, end to end, with no overlap, in one new manifest version |
| AC-4 | a segment in a backfilled session | its `recordingOffsetMs` is read | it equals the part's `startMs` plus its time within the session |
| AC-5 | a run already applied, or stopped at any step | it runs again | no duplicate `Media`, `AudioRecording`, part or version; an unchanged consultation gets no new version |
| AC-6 | effective `captureMode` `NONE` | any run | that tenant is skipped and reported; `RAW_ONLY` and `PROCESSED_ONLY` register only the allowed side |
| AC-7 | the capture config cannot be read | a run reaches that tenant | that tenant is skipped with a named reason, never treated as "no opinion" |
| AC-8 | a bucket's tenant differs from the job's or consultation's tenant | a run reaches it | it is refused and reported, nothing is written |
| AC-9 | a folder with no consultation row | a run reaches it | it is counted and left untouched |
| AC-10 | a consultation with a session still running | a run reaches it | it is skipped and reported |
| AC-11 | `01a1a58e-1c6c-72e7-a92d-573e0de26bc5` and a sample from each tenant, after apply on dev | the recording is read and played in the console | 200, the WAV plays, seeking works across parts, and "Play from" lands on the right speech |

### Out of scope

- Deleting or moving any stored audio.
- Sessions with no consultation row (see OD-2).
- Re-encoding existing WAVs (OD-4).
- Changing how live sessions register. New recordings stay on the TASK-1151 path.

### Assumptions

- Segment times run on the raw audio clock, so raw is the right part where the two sides differ materially (OD-5). Not verified by listening.
- Sessions are ordered by `TranscriptionJob.createdAt`, then session id. This agrees with the bound offsets, except inside capture groups, which share one offset.

## Current State Evaluation

All figures are from read-only checks of `hope-v2-dev` on 2026-11-05. Audio contents were not opened; sizes come from the stored object parts.

### Most folders cannot be mapped

The database was re-initialised around 2026-10-18: the oldest `Consultation` and `TranscriptionJob` rows date from then. Older folders point at consultations that no longer exist.

| Bucket | Folders before 2026-10-18 | Folders from 2026-10-18 | Past jobs with a consultation | Past jobs without one |
|---|---|---|---|---|
| `hope-recordings-arcaai` | 966 | 213 | 211 | 25 |
| `hope-recordings-arcaai-uat` | 0 | 147 | 88 | 57 |
| `hope-recordings-bcmch-pilot` | 0 | 41 | 41 | 0 |
| `hope-recordings-global` | 364 | 0 | 1 | 0 |
| `hope-recordings-demo-hospital` (no tenant row) | 10 | 0 | 0 | 0 |
| `hope-recordings-workflow-test` (no tenant row) | 2 | 0 | 0 | 0 |
| **Total: 1,743 folders** | **1,342** | **401** | **341** | **82** |

So about 340 sessions across about 200 consultations can be made playable, not 1,700. The dry run gives the exact number. This changes the ticket's "every past session" goal: see OD-2.

### Session to consultation

`TranscriptionJob.streamSessionId` is unique across the 425 streaming rows and maps to `consultationId` and `tenantId`. No job disagrees with its consultation's tenant, and none points at a missing consultation. `metaData.encounterSeq` gives the encounter where it is set. `metadata.json` in each folder also carries `consultation_id`, and is used only as a second source for a session with no job row, and only when that consultation exists in the same tenant.

### `appendRecordingPart` is the wrong tool here

`transcript-record.service.ts:503` was built for one part arriving as a session finalizes. For backfill it has three problems:

1. **Parts overlap.** Every past session with speech was settled: 262 jobs carry `recordingSpanMs`, which stops at the last segment. Registering one now takes the settled branch (`:523`), so `startMs` is the bound offset while `durationMs` is the whole WAV. The audio outlasts the speech, sometimes by far: session `01a18c6c-…` has a 540 s span and about 70 minutes of audio. Its part would cover the start of the next one. `partIndexAt` picks the first match, so "Play from" on the next session's opening speech would play the wrong audio.
2. **Unsettled sessions go to the end.** 79 jobs with a consultation have no span, and 78 of those have no segments. They take the other branch and land at the cursor, wherever that stands, so order depends on arrival.
3. **Retries duplicate.** It dedupes on `audioRecordingId`, and `createAudioRecord` mints a new one per call, so a re-run adds a second part. A manifest failure is also swallowed (`sttInternal.service.ts:1164`), leaving a row with no part.

Live sessions avoid the first problem because `_register_dual_capture` runs before the transcript final (`session_manager.py:7078`), so they take the unsettled branch and sit end to end.

### End-to-end placement already works

`recording-timeline.ts` keeps a segment's position as `part.startMs + (t0Ms - binding)`, because capture groups already make `startMs` and the bound offset differ. Offsets are computed at read time, so nothing stored needs rewriting. 22 groups of sessions share one offset, and this handles them too.

### Other findings

- **Closed consultations.** 143 are `CLOSED_INCOMPLETE`, 49 `CLOSED_COMPLETE`, 11 `STOPPED`. Neither `appendRecordingPart` nor the only trigger (version immutability) blocks these writes.
- **Player.** One `<audio>` per part, swapped by `src` (`recording-playback.ts`), so WAV and Ogg parts can coexist. `codec` is a display label.
- **Disk.** All WAVs total about 8.6 GB. `hope-silo` has 85 GB free of 492 GB.
- **Sides differ.** 110 sessions in `arcaai` and 317 in `global` have raw and processed more than 10 s apart, mostly in unmappable older folders. `arcaai-uat` and `bcmch-pilot` have none.
- **Environments.** This cluster has only `hope-v2-dev`; the `staging` and `prod` overlays have no namespace. `eks/` is a template set, and whether any EKS cluster runs is not visible from here (OD-6).
- **Tenants on `NONE`.** None on dev. Of 7 tenants, 3 have a config row, all with `captureMode` null. No `stt.recording.*` setting row exists, so the default `RAW_AND_PROCESSED` applies.
- **Webhooks.** `core.Webhook` has 0 rows on dev, so sys-events fan out only to audit and activity here.
- **Consent.** `ConsentGrant` is not enforced by any route, and its schema note says it enforces nothing yet. Nothing in code gates this backfill on consent (OD-3).
- **Earlier false alarm.** Stored WAVs looked capped at 5 MiB, but that is only the first multipart part. Audio is not truncated.

## Implementation Plan

### Design

- **Runner.** A new entrypoint, `apps/api/src/recording-backfill.main.ts`: same image as the gateway, an application context with no HTTP listener, like `model-publisher.main.ts`. It reuses repositories, tenant context, Vault, storage and sys-events, and adds no route, so the contract artifacts do not change. Run as a one-off Job from a template in `hope-v2-deployment` `deployment/k8s/out-of-band/`, with the pod labels the network policy needs and `ttlSecondsAfterFinished`.
- **Flags.** Dry run by default. `--apply`, `--tenant <id>`, `--consultation <id>`, `--limit <n>`. The report is JSON, with ids, counts and sizes only.
- **Service.** `RecordingBackfillService` in `packages/applications/src/services/consultation/recording-backfill/`, plus one new method on the transcript record service.
- **Discovery.** For each tenant with a recordings bucket (from `TenantBucket`), list `streams/` once to map session to folder, then join to jobs. Read `headObject` for size and `getObjectRange` for the 44-byte WAV header. Duration comes from the WAV itself, and no audio is otherwise read.
- **Register as WAV (OD-4).** `uri` is the existing `s3://…/complete.wav`, `codec` is `pcm_s16le`, which `_register_capture_media` already uses as its fallback. This adds no bytes, no second copy of PHI and no encoding work.
- **Which side is primary.** Processed, as live does, unless the sides differ by more than 10 s, then raw, reported as `side_mismatch` (OD-5). Both sides get `Media` rows when both exist and the tenant's mode allows.
- **One manifest write per consultation.** New `TranscriptRecordService.rebuildRecordingManifest(consultationId, parts)`:
  - Sort every session of the consultation, including any live parts already there, by session start. Lay them end to end from 0.
  - Compare with the current manifest. If equal, write nothing.
  - Otherwise append one version (`changeReason: 'recording_backfill'`), update each `AudioRecording.recordingStartMs`, set each encounter's window from its parts, and advance `recordingCursorMs` to at least `totalMs`, so a later session starts after the audio. The cursor never moves back. Job `metaData` is not touched, because the timeline needs the original bindings.
- **Idempotency.** `AudioRecording` is found by `sttSessionId` and `Media` by `uri`, and each is created only if missing. The manifest step is a pure comparison, so a run stopped at any point is finished by the next run.
- **Traceability.** Each manifest write is a version with `changeReason: 'recording_backfill'`, whose manifest names the rows it added. `AudioRecording` and `Media` have no metadata field to tag.
- **Capture mode.** Effective mode is tenant, then platform setting, read with `findAll` as TASK-1151 does, because `findByTenant` answers null on error. Re-read at the start of each tenant.
- **Active sessions.** Skip a consultation with a non-terminal streaming job or a recording status, checked again just before its write. Consultations run one at a time.
- **Sys-events.** `ResourceCreated` per `AudioRecording` and `ResourceUpdated` per manifest version, with ids only.

### Test list (each seen RED first)

| AC | Test | Layer |
|---|---|---|
| AC-1, 6, 7, 8, 9, 10 | `recording-backfill.service.task1152.test.ts` | unit |
| AC-2, 5 | same file: fresh run, re-run, and a stop after each step | unit |
| AC-3 | `transcript-record.rebuild-manifest.task1152.test.ts`: order, no overlap, capture group, existing live part, cursor never moves back, no version when equal | unit |
| AC-4 | `recording-timeline.task1152.test.ts`: a rebuilt manifest through `buildRecordingTimeline` | unit |
| AC-2, 3, 5 | `recording-backfill.integration.test.ts` against the test DB and MinIO (opt-in, `HOPE_INTEG_DB=1`; run on its own, because the `test:integration` setup resets the database before every test) | integration |
| AC-11 | Dry-run report and console pass on dev, pasted here | live |

### Test-impact map

| Tests | Action |
|---|---|
| `transcript-record` suite, `sttInternal` suite | No change expected: `appendRecordingPart` and `createAudioRecord` stay as they are |
| `recording-timeline` tests (gateway and console) | No change: new cases only |
| API boot and route-manifest checks | No change expected: no route added. Confirm `route-manifest.json` has no diff |
| `env-consumer-inventory` | Regenerate only if the entrypoint reads a new env var. None is planned |

### File order

1. `packages/applications/.../transcript-record/` new method and interface entry
2. `packages/applications/.../recording-backfill/` service and module
3. `apps/api/src/recording-backfill.main.ts`, its module, and the image's build entry if it needs one
4. `hope-v2-deployment`: Job template and a short runbook

### Rollout (each step needs the owner's go; nothing is written to the cluster before that)

1. Deploy the image through the normal pipeline. Nothing runs on deploy.
2. Dry run on all tenants. Paste the report here. **Owner reviews the counts.**
3. `--apply --consultation 01a1a58e-1c6c-72e7-a92d-573e0de26bc5`. Check 200 and play it in the console.
4. `--apply --tenant` ArcaAI UAT, then ArcaAI. Sample and play.
5. BCMCH pilot last, after a separate go (OD-3).
6. Run the dry run again: expect 0 pending. Paste it here.

**Rollback.** Audio is never touched. Append a manifest version without the parts added by the `recording_backfill` version; the consultation then answers 404 again and those rows are unreferenced. This is not built unless it is needed.

### Gates

- **Stage ②:** `vitest related` on changed files; `typecheck` and `lint` for `@arcaai/applications` and `@arcaai/api`, including `pnpm --filter @arcaai/api exec tsc --noEmit`.
- **Stage ③:** `pnpm turbo run build lint typecheck test --filter=...[0bef44726]`, `pnpm test:integration`, `api:openapi:check`, `api:portal:check`, `gen:admin:check` (expected no drift).
- One sequential writer, no worktree lanes. No Python or console code changes are planned.

### Open decisions (need the owner's approval)

| OD | Question | Recommendation |
|---|---|---|
| OD-0 | Ticket number | TASK-1152. The highest in tracked docs and commit history is TASK-1151. Check again before the first commit, since parallel sessions claim numbers |
| OD-1 | Runner | App-context entrypoint in the gateway image, run as a one-off Job. A database-only script like `backfill-context-item-media-id.ts` would have to copy the manifest logic |
| OD-2 | The 1,342 older folders, and sessions with no consultation, have nothing to attach to | Accept "every session with a consultation" as the goal. Report the rest and leave them untouched. These are patient recordings with no owning record, two buckets with no tenant at all, so whether to keep them needs its own decision and ticket |
| OD-3 | Backfill makes real patient audio newly playable for anyone who can read the consultation, including the BCMCH pilot's 41 sessions | Apply to BCMCH last, on a separate go, after you confirm they expect it |
| OD-4 | WAV or Ogg/Opus | Register the existing WAV. Downside: larger downloads, 135 MB for the longest session checked, where Opus would be about a tenth of that (TASK-1151's e2e stored 60,121 bytes for 20 s). Encoding later stays possible and would need new objects, CPU and a second PHI copy |
| OD-5 | Primary side when raw and processed differ by more than 10 s | Raw, on the assumption stated above. Check one by ear on dev before step 4 |
| OD-6 | Is any other environment live, such as an EKS `aws-*` cluster? | Please confirm. The run skips `NONE` tenants wherever it runs, but it has only been checked on dev |
| OD-7 | Sessions with audio and no speech (78) | Register them: "every session with stored audio". They add silent stretches to the player. Skipping them is a one-line filter if you prefer |

### Approval record

Approved by the owner on 2026-11-05, as written: OD-0 TASK-1152, OD-1 app-context entrypoint, OD-2 scope is sessions with a consultation and the rest stay untouched, OD-3 BCMCH last on a separate go, OD-4 register the WAV, OD-5 raw when the sides differ by more than 10 s, OD-7 register silent sessions. OD-6 (other environments) is still unanswered. This approves the implementation; each rollout step still needs its own go.

## Implementation Summary

The backfill is pushed (`15f80db70`, deployment repo `46febda`) and promoted to dev by pipeline #1087 (`2ef3949`). Only the dry run has run on the cluster.

| Where | What |
|---|---|
| `packages/applications/.../transcript-record/transcript-record.service.ts` | `rebuildRecordingManifest`: end-to-end parts, one version, nothing written when unchanged, refuses to drop a part |
| `packages/applications/.../consultation/recording-backfill/` | `recording-backfill.plan.ts` (pure: folder index, WAV header, side choice), `recording-backfill.service.ts`, module |
| `apps/api/src/recording-backfill.main.ts`, `apps/api/src/recording-backfill/` | One-run entrypoint, strict argument parsing, root module |
| `hope-v2-deployment` `deployment/k8s/out-of-band/recording-backfill.yaml` | Job template. `--apply`, the image and the hashed config map names are set per step |

No migration, route, env var or generated artifact changed.

**Differences from the plan.**

- New rows carry no `backfill` tag, because `AudioRecordingEntity` and `MediaEntity` have no metadata field. The `recording_backfill` manifest version identifies them instead.
- `pending` is counted only on a dry run, and `registered` only on apply.
- A bucket with no `TenantBucket` row is not scanned: `demo-hospital` and `workflow-test`, 12 folders. They stay untouched, as OD-2 decided, but the report does not count them.

### Gate evidence

| Gate | Result |
|---|---|
| RED | Rebuild: `Tests  11 failed (11)`. Service: `Test Files  1 failed`, no tests, because the service did not exist yet |
| Ticket tests | `Test Files  3 passed (3)`, `Tests  51 passed (51)` after final formatting |
| Integration, real Postgres and MinIO | `Test Files  1 passed (1)`, `Tests  3 passed (3)`: dry run writes nothing; apply gives parts `[0, 2000]` and `[2000, 1000]`; the signed link answers 206 with `RIFF`; a second run changes nothing |
| Built entrypoint | `node dist/recording-backfill.main.js --limit 1` on the test stack: boots with its real dependencies, prints the report, exit 0. `--aply` is refused |
| Stage ② | `vitest related`: `Test Files  1431 passed (1431)`, `Tests  18266 passed \| 1 skipped (18267)`. `tsc --noEmit` clean for `@arcaai/applications` and `@arcaai/api`. ESLint: 0 errors, formatting warnings fixed |
| Stage ③ | `turbo build lint typecheck test`, changed packages and dependents excluding `packages/ui`: `Tasks: 25 successful, 27 total`. **One console test failed, and that stopped the `@arcaai/applications` tests** (see below) |
| Stage ③, rerun | `turbo run test --continue` for `@arcaai/applications` and `@arcaai/api`: `Tasks: 13 successful, 13 total`, `Test Files  1831 passed \| 1 skipped (1832)` |
| Artifacts | `api:openapi:check`, `api:portal:check`, `gen:admin:check`: no drift. `route-manifest.json` unchanged |
| Not run | `pnpm test:integration` as a whole (no shared integration code changed, and a Playwright process was using the test stack); UI gates (no console code changed); AC-11, which needs the deploy |

**The console failure.** `settings-registry-screen.test.tsx` failed once in the full run, at `findByText(ENV_KEY)`. Alone it passes, `Tests  44 passed (44)`. This ticket changed no console code and the test does not touch recordings, so it looks load-related, but that cause is not proven. The rest of that run was `6647 passed`.

**An incident during testing.** One malformed command briefly started the shared integration config, whose setup resets the test database. The test database still held its seed afterwards (4 tenants, 44 users, 92 agents). Earlier failed test runs left two throwaway tenants and buckets on the test stack, and those are removed. Nothing touched the cluster.

### Rollout state

Steps 1 to 6 are done, all tenants on the owner's go of 2026-11-05. The first dry run was Job `hope-recording-backfill-dry-1`, image `api@sha256:0833b95d…`, exit 0, 21 s, 2026-11-05 02:57 UTC.

| Bucket | Folders | Pending sessions | Consultations | Audio | WAV size | Already registered | No consultation | No audio | Job with no audio | Raw chosen, sides differ |
|---|---|---|---|---|---|---|---|---|---|---|
| `hope-recordings-arcaai` | 1,174 | 186 | 103 | 4.6 h | 1.04 GB | 0 | 988 | 0 | 26 | 5 |
| `hope-recordings-arcaai-uat` | 147 | 88 | 61 | 3.7 h | 0.85 GB | 1 | 57 | 1 | 0 | 0 |
| `hope-recordings-bcmch-pilot` | 41 | 41 | 29 | 2.3 h | 0.53 GB | 0 | 0 | 0 | 0 | 0 |
| `hope-recordings-global` | 340 | 0 | 0 | 0 | 0 | 0 | 340 | 0 | 1 | 0 |
| `hope-recordings-system` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Total** | **1,702** | **315** | **193** | **10.6 h** | **2.42 GB** | **1** | **1,385** | **1** | **27** | **5** |

No tenant was skipped, and there were 0 tenant mismatches, 0 unreadable WAVs, 0 active consultations and 0 failures. Afterwards the database was unchanged: 5 `AudioRecording` rows, 1 manifest, 0 `recording_backfill` versions.

Reading the numbers:

- The already-registered session and the no-audio session are TASK-1151's two e2e sessions, the second on `NONE`.
- 315 is below the 341 estimated earlier, because 27 sessions with a consultation have no stored audio. They cannot be recovered.
- The report does not list individual sessions, so it does not itself confirm that `01a1a58e-…` is among the pending ones. Step 3 shows that.
- The Job's log also holds Prisma's `prisma:query` lines, which carry SQL text and no values in this run.

**Step 3: the sample (`hope-recording-backfill-sample-1`, `--apply --tenant <UAT> --consultation 01a1a58e-1c6c-72e7-a92d-573e0de26bc5`, 2026-11-05 03:51 UTC).** Report: `registered: 2`, `written: 1`, `failed: 0`, `audioMs: 119744`. The other tenants were not scanned or written.

| Check | Result |
|---|---|
| Manifest | One version, `recording_backfill`, `pcm_s16le`, `totalMs: 119744`. Parts `[start 0, 59744 ms, encounter 1]` and `[start 59744, 60000 ms, encounter 2]` |
| Rows | `AudioRecording` total 5 → 7. Four `Media` rows pointing at the existing WAVs. Processed is primary for both sessions |
| Timeline | Encounter windows `0–59744` and `59744–119744`. Cursor stays at `119872`: it is above `totalMs` and never moves back |
| `GET admin/consultations/:id/recording` | 200, through the console's own session |
| Signed links | Both 206 with a range request, bytes `RIFF`/`WAVE` |
| Play from 0:10 | First part: `currentTime` runs 10.99 → 16.01, element duration 59.74 s, no error |
| Play from 1:03 | Second part: `currentTime` 4.2 → 6.19. The 59.744 s part start plus that matches the 1:03 link |
| Play from 0:59, the second session's first segment | Second part from 0: `currentTime` 0.98 → 5.99 |
| Part boundary, seeking the element to 58.2 s | Moves on to the second part by itself: 59.14, then 0.03 in the next file |
| Visible clock | 0:10 → 0:14 in step with the audio; total reads 1:59 |
| Console errors | None |

Not checked: nobody listened to it, because the audio is PHI and was checked by its timing and headers only. The browser pane was in the background (`document.hidden` true). The slider's `aria-valuetext` changes on a seek and not during playback; it is not recording-specific and was not investigated. AC-11 still needs a sample from each tenant, and an ear on one of ArcaAI's 5 `sideMismatch` sessions (OD-5).

**Steps 4 to 6: all tenants (2026-11-05, 03:58–04:04 UTC).** Run one tenant at a time, each report read before the next.

| Job | Tenant | Sessions registered | Consultations written | Failed |
|---|---|---|---|---|
| `hope-recording-backfill-sample-1` | ArcaAI UAT, sample | 2 | 1 | 0 |
| `hope-recording-backfill-uat-1` | ArcaAI UAT | 86 | 60 | 0 |
| `hope-recording-backfill-arcaai-1` | ArcaAI | 186 | 103 | 0 |
| `hope-recording-backfill-bcmch-1` | BCMCH pilot | 41 | 29 | 0 |
| **Total** | | **315** | **193** | **0** |

Checks afterwards:

| Check | Result |
|---|---|
| `hope-recording-backfill-dry-2`, all tenants | 0 pending, 0 failed: arcaai 186 already registered, UAT 89, BCMCH 41 |
| Rows | 320 `AudioRecording` (5 + 315), 193 `recording_backfill` versions, 627 `Media` rows |
| Across all 194 manifests | 0 gaps or overlaps, 0 totals that disagree, 0 zero-length parts |
| Duplicates | 0 sessions with two rows, 0 `Media` rows sharing a URI |
| Cursor | 0 consultations with `recordingCursorMs` below `totalMs` |

Samples through the console's own session, with the working tenant set each time:

| Tenant | Consultation | `GET /recording` | Parts, all signed and end to end | Player |
|---|---|---|---|---|
| ArcaAI UAT | `01a1a58e-…` | 200 | 2, 1:59 | Played, sought, moved between parts (above) |
| ArcaAI UAT | `01a1a248-…` | 200 | 4, 1:59 | Link 206 `RIFF` |
| ArcaAI | `01a17750-…` | 200 | 8, 0:14 | Played through four of the parts in order, clock 0:00 → 0:04 |
| ArcaAI, raw primary | `01a152ea-…` | 200 | 3, 6:28 | Link 206 |
| BCMCH | `01a18674-…` | 200 | 8, 4:03 | Not played |
| BCMCH, the longest session | `01a18c6c-…` | 200 | 1, 70:35 | Played muted: duration 4235.6 s, seek to 50:00 in 595 ms, kept playing |

The 23 console 404 errors in that pass are the previous consultation's requests under the new working tenant: 404 is the expected cross-tenant answer. No recording request failed on its own tenant.

**A wrongly attached session (owner decision 2026-11-05: leave it).** Session `01a066e5-44cb-7ac3-9987-a8e140612011`, 3:37 of audio recorded 2026-09-03, is now the one part of `90000000-0000-0000-0001-000000000002` in ArcaAI. That row was re-seeded on 2026-10-18 under the same fixed id and has no segments, so the audio belongs to the earlier incarnation of that id. It is the only session registered through the `metadata.json` fallback, and the only audio recorded before its consultation row existed. The fallback's check, that the consultation exists in the same tenant, cannot tell these apart. It stays in the same tenant and nothing else is affected. The owner chose to leave the part in place, so the fallback's check is also unchanged. The final dry run shows nothing pending, so no further run attaches anything today.

**Unverified.** Nobody has listened to any of it, so whether the speech matches the transcript lines is not checked. That includes the 5 raw-primary sessions of OD-5, which went ahead on the owner's go without the check by ear. OD-6 (other environments) is still open: only `hope-v2-dev` was run.

**Side effects.** Each `GET /recording` writes an audit row, so these checks appear under the owner's console account, including on BCMCH consultations. The working tenant in the browser pane is left on ArcaAI UAT.

**Template fix after the push.** The plain config map names in the template do not exist, because the generator adds a hash. The dry run used the live names, and the template now has placeholders for them. Committed locally, not pushed.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Ticket opened: read-only findings from `hope-v2-dev`, plan and open decisions recorded. Awaiting approval |
| 2026-11-05 | Plan approved by the owner as written; implementation started |
| 2026-11-05 | Implementation and local gates finished; uncommitted, awaiting the go to commit and deploy |
| 2026-11-05 | Pushed and promoted on the owner's go; dry run on dev: 315 sessions across 193 consultations pending. Awaiting the go for step 3 |
| 2026-11-05 | Sample `01a1a58e-…` backfilled on the owner's go: 200, plays and seeks across its two parts in the console. Awaiting the go for step 4 |
| 2026-11-05 | Applied to all tenants on the owner's go: 315 sessions, 193 consultations, 0 failures, final dry run 0 pending. One session wrongly attached to a re-seeded consultation, recorded for decision. Status Review |
| 2026-11-05 | Owner decision: leave that session attached |
