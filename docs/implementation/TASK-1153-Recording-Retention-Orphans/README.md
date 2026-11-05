# TASK-1153 — Recording retention, and session audio with no consultation

| | |
|---|---|
| **Status** | In Progress (code committed on `dev-2.3`; stage 3 gates, deploy and every live step still to come; nothing deleted, nothing written to the cluster) |
| **Type / tier** | feature + data cleanup / **Major** |
| **Risk flags** | PHI, tenancy, config cascade, public API, irreversible deletion on a live environment |
| **Branch** | `dev-2.3` |
| **Rules** | 00, 01, 04, 05, 09 (+ 13 for the console) |
| **Follows** | TASK-1152 OD-2 |
| **Ticket number** | TASK-1153, confirmed by the owner on 2026-11-05. Check again before the first commit, since parallel sessions claim numbers |

## Summary

- 1,426 session folders have no consultation (about 12.8 GB; `hope-silo`'s disk has 83 GB free, so this is not a capacity problem). No bucket checked has a lifecycle rule, and nothing expires session audio. None of the folders are in the BCMCH pilot bucket.
- Most are test traffic: 759 of the 1,352 pre-reset folders hold a WAV that is byte-identical to another session's. The other 593 cannot be classified from storage alone, and 531 of those are in `hope-recordings-arcaai`.
- Recommendation: build retention as a platform default with a tenant override (owner requirement), default "keep"; delete `global`, `demo-hospital`, `workflow-test` and the replayed part of `arcaai` once; decide the rest of `arcaai` by 2026-11-20.
- The pre-reset database survives only in the backups. By the retention settings, the last one should expire around 2026-11-24, after which the unclassified folders can never be traced.
- Owner, 2026-11-05: all dev data is test data, so go ahead on best practices. Decisions are recorded below, and the owner runs the live delete.

## Requirement Analysis

**Problem.** TASK-1152 made sessions with a consultation playable and left the rest untouched. Those recordings have no owning record, and nothing in the platform ever expires session audio.

**Owner requirement (2026-11-05).** A platform admin configures a global default audio retention. A tenant admin may override it for their own tenant.

### Acceptance criteria

| AC | Given | When | Then |
|---|---|---|---|
| AC-1 | a platform admin | they set the default retention | it applies to every tenant with no value of its own |
| AC-2 | a tenant admin | they set their tenant's retention | it wins for that tenant only, and another tenant's value is neither readable nor changed |
| AC-3 | a tenant admin | they try to change the platform default | refused |
| AC-4 | no value at any tier | the sweep runs | nothing is deleted |
| AC-5 | the setting cannot be read for a tenant | the sweep reaches it | that tenant is skipped and reported, never treated as "no opinion" |
| AC-6 | a consultation's recording past its window | the sweep runs | every object of those sessions goes, one new manifest version records it, and the transcript stays |
| AC-7 | a recording that expired | it is requested | 410 `RECORDING_EXPIRED`, distinct from 404 `RECORDING_NOT_READY`, and the console says so |
| AC-8 | a consultation with a session still running, or not yet past the window | the sweep runs | it is untouched |
| AC-9 | a standalone session past its window | the sweep runs | its folder goes, and its job row stays |
| AC-10 | any run of the one-off cleanup without `--apply` | it finishes | nothing changed, and it writes a manifest of ids, sizes and reasons |
| AC-11 | an applied cleanup | a key's size or ETag differs from the signed manifest, or the session gained a job, `AudioRecording`, `Media` row or consultation | that session is skipped and reported |
| AC-12 | any deletion | it finishes | audit rows carry actor, ticket, manifest hash and counts, and the follow-up listing shows those keys gone |

### Out of scope

- Opening or listening to any audio.
- Retention of transcripts, notes or other clinical data in the database (compliance finding F-10, see below).
- `hope-audio` (11 objects, 3.4 MiB), attachments, and removing the 10 stale bucket shells (see follow-ups).
- A patient-scoped erasure route. There is no patient table to hang one on (F-10).

### Assumptions

- Dates in tables are from the object path, not `LastModified`. The Silo migration reset `LastModified` to 2026-09-30 or later on older objects.
- Identical raw WAV ETags mean the same bytes were streamed twice, so that session is replayed test audio. The reverse does not hold: a replay with different timing would look unique.
- `metadata.json` holds no PHI: its fields are ids, sample rate, duration and counts. It was read for aggregates only, and no value left the pod.

## Current State Evaluation

All figures are from read-only checks of `hope-v2-dev` on 2026-11-05. No audio or `transcript.json` was opened. Listings ran through the S3 API in the gateway pod, joined to the database there, and printed aggregates only. `mc` commands used a temporary config directory in `hope-silo-0`.

### Counts per bucket

Size is raw + processed + chunk files, in MB. Hours come from `metadata.json`.

| Bucket | Class | Folders | Path dates | MB | Hours | Replayed raw WAV |
|---|---|---:|---|---:|---:|---:|
| `hope-recordings-arcaai` | **D** Consultation id gone | 852 | 2026-09-03 to 2026-10-18 | 9,304 | 21.1 | 438 |
| | **E** Standalone, before the reset | 119 | 2026-09-03 to 2026-10-16 | 559 | 1.5 | 2 |
| | **C** Standalone, job row today | 17 | 2026-10-19 to 2026-10-31 | 40 | 0.1 | 0 |
| | **F** Chunks only, no WAV or metadata | 5 | 2026-09-23 to 2026-09-28 | 4 | 0 | 0 |
| `hope-recordings-global` | **D** | 153 | 2026-09-28 | 711 | 2.2 | 133 |
| | **E** | 187 | 2026-09-28 | 967 | 3.1 | 186 |
| | **F** | 24 | 2026-09-28 | 10 | 0 | 0 |
| `hope-recordings-arcaai-uat` | **C** | 57 | 2026-11-04 | 1,214 | 2.7 | 49 |
| `hope-recordings-demo-hospital` (no tenant) | **D** | 6 | 2026-10-01 | 16 | under 0.1 | 0 |
| | **E** | 4 | 2026-10-01 to 2026-10-08 | 11 | under 0.1 | 0 |
| `hope-recordings-workflow-test` (no tenant) | **D** | 2 | 2026-09-23, 2026-10-08 | 9 | under 0.1 | 0 |
| **Total** | | **1,426** | | **12,845** | **30.7** | **808** |

This reconciles with the TASK-1152 dry run: `arcaai` D + E + C = 988, `global` D + E = 340, `arcaai-uat` C = 57, total 1,385. The dry run did not count class F, because its index needs a WAV or `metadata.json`, and it did not scan the two no-tenant buckets. So the true total is 1,385 + 29 + 12 = 1,426.

**Also not in the TASK-1152 figures:** `hope-recordings-arcaai` holds 28 batch job folders (86 objects, 422 MB, 2026-09 to 2026-10) whose job id no longer exists, and 1 attachment folder (3 MB) for a consultation that no longer exists. These are outside `streams/`, and belong in the same decision (OD-4).

Every folder with a WAV also has a `transcript.json` (about 9 MB across all of these). That is PHI text, so deleting "the audio" must mean the whole folder.

### Leftover or standalone

| Class | What it is | How it was established |
|---|---|---|
| **D** | Pre-reset leftover | No job row, and `metadata.json` names a consultation that no longer exists |
| **E** | Pre-reset standalone session | No job row, `consultation_id` null |
| **C** | Current standalone session, **not a leftover** | Job row with null `consultationId`, created after the reset |
| **F** | Crashed before finalize | Chunks only |

- **The reset was at 2026-10-18 08:10:39 UTC** (oldest `Tenant.createdAt`). Every D, E and F folder predates it. For the 11 D folders dated 2026-10-18 this is inferred: that day has 26 sessions, and hours 03 and 06 UTC hold exactly 11 of them.
- Distinct consultation ids in class D: `arcaai` 612, `global` 153, `demo-hospital` 5, `workflow-test` 2.
- Every `metadata.json` in `arcaai` and `global` carries the tenant id of today's tenant, so bucket ownership did not change across the reset.
- **The 82 jobs with a null `consultationId` are not workflow runs as far as the data shows.** None matches a `WorkflowRun.sessionId`. 74 have a folder (`arcaai` 17, UAT 57); the other 8 `arcaai` jobs have none. Their `_metadata` has only an `owner` key, so what started them is not recorded.

### What the sessions look like

| Evidence | Reading |
|---|---|
| `global`: all 340 sessions with metadata started within two hours, 2026-09-28 16:00–18:00 UTC, and 319 of their WAVs are replayed. The 24 chunk-only folders have the same date | Load or replay test on the playground tenant |
| `arcaai`: 313 sessions on 2026-10-05 at about 80 an hour, and 95 on 2026-10-13. 438 of 852 replayed | Largely test traffic. The peak is close to the load work in TASK-1045 and TASK-1047, but the link is by date only |
| `arcaai-uat`: 57 sessions within one hour on 2026-11-04, 49 replayed | Probably TASK-1118, which uses synthetic patients. Not proven |
| `arcaai`, unique WAV: 414 in D and 117 in E, across 2026-09-03 to 2026-10-18 | **Unknown.** May include testers' live trials, and could hold real speech, so treat all of it as PHI |
| Length | Across `arcaai` D and E, 318 are under 30 s, 639 are 30 s to 5 min, and 14 are longer | Short sessions, which fits testing but does not prove it |

Who created the unique sessions was in the old database. Current `Consultation` rows start at the reset.

### Retention and lifecycle today

| Question | Answer |
|---|---|
| Lifecycle rule on these buckets? | **None.** `mc ilm rule ls` answers "lifecycle configuration does not exist" on all seven buckets checked (`arcaai`, `arcaai-uat`, `bcmch-pilot`, `global`, `system`, `demo-hospital`, `workflow-test`), and on `hope-audio`, `hope-audio-chunks`, `hope-backups` and `hope-tenant-checkpoints`. The 10 empty buckets were not asked |
| Versioning, object lock, quota? | Un-versioned, no lock, no quota. Plain on purpose: `minio-bootstrap.yaml:367` (deployment repo) says a versioned PHI bucket would turn erasure into retention |
| Does code set lifecycle? | `setLifecycle` exists (`s3-blob.provider.ts:342`) with no caller outside tests, and throws on Azure (`azure-blob.provider.ts:220`) |
| Does anything expire audio? | No. `docs/architecture/consultation-session-workflow/assessment/03-compliance-posture.md` F-10 already says no retention exists for clinical data, `AudioRecording` included. `TenantStoragePurgeService` handles deleted tenants only, 45 days after deletion, through `TenantBucket` rows |
| Are the no-tenant buckets reachable by that purge? | **No.** `demo-hospital` and `workflow-test` have no `TenantBucket` row, so they will stay forever unless someone acts |
| Is space a reason to act? | No. Everything here is about 13 GB of 492 GB, with 83 GB free. This is a privacy decision, not a capacity one |

### Where else this data may exist

| Place | State |
|---|---|
| Object backup | No object-store backup job in the pod list, and no versioning, so **a delete is final** |
| Old `hope-minio` volume | Gone: no such PVC in the namespace |
| External LAN MinIO `10.10.1.102` | Rule 09 says it is retired but still healthy. **Not checked** from here. Audio from before TASK-847 could still be on it (OD-9) |
| PostgreSQL backups | `hope-backups` should hold the pre-reset database, including its encrypted transcripts (see below). pgBackRest backs up PostgreSQL only, so no audio |
| `hope-tenant-checkpoints` | 3 objects, 38 MiB. Contents not inspected. Too small to hold these recordings |

### The pre-reset database is still in backups, for now

`hope-postgres-backup` lists full backups `20261004F`, `20261011F`, `20261018F`, `20261025F` and `20261101F`. `20261018-023002F` ran at 02:30 UTC, about 5.7 hours before the reset, so it should hold the old `Consultation` and `TranscriptionJob` rows.

Retention is 30 days by time (`base/postgres.yaml:266`), so a full goes once the next full is 30 days old. That puts `20261018F` expiring around **2026-11-24**. This date is calculated, and a restore has not been tried. The ids, tenants, statuses and timestamps are plain columns; encrypted columns may not decrypt if Vault was re-initialised at the reset.

Restoring it into a scratch database is the only way to learn who created the unique sessions. It needs a cluster write, so it needs a go (OD-3).

### How a tenant-overridable setting already works

The registry already does exactly what the owner asked for. `workflowRuns.resultRetentionDays` (`workflow-runs.descriptors.ts:83`) has `maxScope: 'tenant'` and `globalOnly: false`, in the `Data retention` category. `TenantSettingsService` walks tenant, then SYSTEM, then the descriptor default, and the console's settings screen offers both scopes (`governance.ts:117`). So this needs no new table, and no tenant copy of a SYSTEM row.

`TenantFrontendConfig.captureMode` is not the pattern to copy. It is a second home for a tenant value, which `stt-runtime.descriptors.ts:665` explains as a special case.

## Options

### What happens to the leftovers

| Option | For | Against |
|---|---|---|
| **A. Keep everything** | No risk of losing anything | Possible patient audio with no owner, no consent record and no way to answer a request about it, indefinitely |
| **B. Archive** | Reversible | There is no separate store: same disk, or a second PHI copy to secure and later delete. Nobody can use it without a consultation to attach it to. Delays the decision |
| **C. Delete all now** | Simplest, ends the exposure | Final, and loses the only chance to learn what the 531 unique sessions were |
| **D. Delete what is proven or ownerless; decide the rest with evidence** (recommended) | Removes most of it quickly, and keeps the irreversible step for what is understood | Two passes, and a deadline on the owner |

### How retention is enforced

| Option | For | Against |
|---|---|---|
| **S3 lifecycle rules** | No code to run | Cannot see consultation state, so a reopened consultation loses audio and rows dangle. Measures `LastModified`, which the migration reset. Would need pushing to every bucket on every setting change. No per-object evidence. Fails on Azure |
| **Daily sweep in the gateway** (recommended) | Same shape as `WorkflowRunResultRetentionService` and `TenantStoragePurgeService`: Redis lock, idempotent, per-tenant windows, sys-events. Can update the manifest | More code |

## Recommendation

### Per bucket

| Bucket | Folders | Recommendation | Why |
|---|---|---|---|
| `workflow-test`, `demo-hospital` | 12 | **Delete** | Their tenants are gone, nothing will ever reach them, and they are small and short. Confirm these were test tenants (OD-2) |
| `global` | 364 | **Delete** | Playground tenant, one two-hour burst, 94% replayed, and 24 crashed. The 21 unique ones are in the same burst |
| `arcaai` replayed | 440 | **Delete** | Proven duplicates of other sessions, with no consultation |
| `arcaai` F | 5 | **Delete** | Chunks only, from sessions that crashed |
| `arcaai` unique D and E | 531 | **Hold, then decide by 2026-11-20** | Unknown content. Default after the check: delete anything not traced to a real patient session. If some are real, the owner decides with that evidence |
| `arcaai` batch and attachment folders | 29 | **Same as unique D and E** | Not yet classified |
| `arcaai` C, `arcaai-uat` C | 74 | **Keep; the new retention governs them** | Current sessions with job rows. TASK-1118 is still in progress and may rely on the UAT ones |
| `bcmch-pilot`, `system` | 0 | Nothing to do | No orphans |

If the held group goes too, this removes about 12.0 GB. The replayed part of `arcaai` was not sized separately, so the first pass's size is known only after the dry run.

### Retention policy

- **New setting:** `recordings.retentionDays`, `maxScope: 'tenant'`, category `Data retention`. Platform admins write the SYSTEM row, and tenant admins write their own.
- **Default "keep":** descriptor default `0`, meaning no expiry, as `audit-retention.service.ts:167` treats values below 1. Deleting nothing is the only safe answer to "no value".
- **Fail closed in the sweep.** The existing purges fall back to the default if a read throws. Here the sweep must skip that tenant and report it, because this path deletes PHI.
- **Age from** the consultation's end for attached recordings, and from the session end for standalone ones (OD-6). Folders with no job use the path date.
- **What expires:** the whole session folder, and any batch job folder. Rows stay: the job, the consultation and the transcript. `AudioRecording` and `Media` are marked expired by a new manifest version, because `rebuildRecordingManifest` refuses to drop a part and that guard should stay for the backfill.
- **Runs only when the setting is positive,** so deploying this changes nothing until an admin sets a value.

The window does not replace the one-off cleanup. Even at 90 days nothing here would expire before December, and class D and E have no consultation to measure from.

## Implementation Plan

### Stage A: one-off cleanup (runs once per bucket, on the owner's go)

Same runner shape as TASK-1152: an app-context entrypoint in the gateway image, run as a one-off Job from `deployment/k8s/out-of-band/`, using `BlobStorageProviderFactory` directly as the tenant purge does.

**Making a deletion safe:**

1. **Dry run writes a manifest:** bucket, key, size, ETag, class, reason for every object. Ids and sizes only. Its SHA-256 goes in this README, and the owner approves that hash.
2. **Apply takes the hash** and touches only keys in that manifest. It never lists and deletes by prefix, and has a bucket allow-list with no default.
3. **Re-check per session, immediately before its delete.** Skip if the session now has a job row, `AudioRecording`, `Media.uri` under its folder, an active STT session, or a `metadata.json` consultation that exists. Skip if a key's size or ETag changed. Skip if any object is newer than the reset.
4. **Smallest first:** `workflow-test`, `demo-hospital`, `global`, then `arcaai`, with the report read between each.
5. **`Media` check before the first run.** Today 630 `Media` rows point into these buckets, and they must all resolve to registered sessions. Expect 0 in a deletion set.

**Evidence, pasted here per bucket:** the manifest hash, deleted and skipped counts by reason, `mc du` before and after, a re-listing that finds 0 of the manifest's keys, and the audit rows.

**What it cannot undo or reach:** a delete is final (no versioning, no object backup). Pre-reset rows stay in PostgreSQL backups until they expire. The LAN MinIO is separate (OD-9).

### Stage B: retention feature

File order:

1. `settings-registry/descriptors/` new descriptor, added to the registry
2. `transcript-record` a method that records expiry in a new manifest version
3. `consultation/recording-retention/` sweep service, module, and `RECORDING_EXPIRED` in `consultation-recording.ts`
4. `apps/api` 410 on the two recording routes, plus the generated artifacts
5. `apps/admin-console` expired state in the player. The setting itself appears on the existing registry screen
6. Sweep ships before anyone sets a value. Owner sets the platform default last

### Test list (each seen RED first)

| AC | Test | Layer |
|---|---|---|
| AC-1, 2, 3 | Descriptor and cascade cases; `tests/cross-tenant/` write and read of another tenant's value | unit / contract |
| AC-3 | `test:e2e` on the settings route as tenant admin | e2e |
| AC-4, 5, 8, 9 | `recording-retention.service.task1153.test.ts` | unit |
| AC-6 | Same file, plus a manifest test: new version, transcript untouched, re-run changes nothing | unit |
| AC-6, 9 | Against the test DB and MinIO: objects gone, rows kept | integration |
| AC-7 | Service and route tests for 410 against 404; console player state | unit / e2e |
| AC-10, 11, 12 | `recording-orphan-cleanup.service.task1153.test.ts`: dry run writes nothing, each skip reason, unknown hash refused, stop and re-run | unit |
| AC-10, 11 | Real MinIO: only manifest keys go, and a neighbouring folder survives | integration |

### Test-impact map

| Tests | Action |
|---|---|
| `consultation-recording` and history controller specs | Add the 410 case. 404 `RECORDING_NOT_READY` stays |
| `transcript-record` suite, `recording-timeline` (gateway and console) | Add cases for an expired part. `rebuildRecordingManifest`'s refusal to drop a part stays pinned |
| `recording-backfill` suite | Add a case: an expired session is not registered again |
| Settings registry snapshot and `env-consumer-inventory` | Regenerate for the new key if they list keys. No env var is planned |
| `route-manifest.json`, `api:openapi:check`, `api:portal:check`, `gen:admin:check` | Regenerate: a new response on an existing route |
| Console recording player tests | Add the expired state |

### Gates

- **Stage ②:** `vitest related` on changed files; `typecheck` and `lint` for `@arcaai/applications`, `@arcaai/api` and the console.
- **Stage ③:** `pnpm turbo run build lint typecheck test --filter=...[<base>]`, `pnpm test:integration`, affected `test:e2e`, the generated-artifact checks, and the console's quality gates in both themes.

### Decisions

The owner said on 2026-11-05 that all data on the dev cluster is test data, asked for best practices, and gave the go on them.

| OD | Question | Decision (best practice) |
|---|---|---|
| OD-0 | Ticket number | TASK-1153 |
| OD-1 | Approach for the leftovers | Delete, through a dry run and an approved plan. Option C is now safe, because everything is test data |
| OD-2 | Were the no-tenant buckets and `global` test traffic? | Yes, by the owner's statement |
| OD-3 | Restore the pre-reset backup to trace the 531 unique sessions? | No. It adds a cluster write and answers a question the owner has already answered |
| OD-4 | Do the 29 batch and attachment folders join the cleanup? | Yes, where their job or consultation is gone |
| OD-5 | Keep any of it as an ASR evaluation set? | No. Build evaluation sets from purpose-made synthetic audio, so nothing depends on leftovers |
| OD-6 | What does the window measure from? | The later of `closedAt` and `lastActivityAt` for attached audio, so reopening restarts the clock. The newest object's time otherwise |
| OD-7 | Default value and floor | Code default `0` (keep), so a new environment deletes nothing until an admin chooses. Tenants may set 0 or 30 to 3,650 days, in either direction from the platform value. The value for real patient data needs legal advice before any production use |
| OD-8 | The session attached to a re-seeded consultation | Already decided in TASK-1152: it stays attached, and retention treats it as any other part |
| OD-9 | The retired LAN MinIO | Still unchecked. Test data by the owner's statement, so it doesn't block this. To be emptied or retired separately |

**The owner's statement and the BCMCH pilot.** TASK-1152 OD-3 treated the BCMCH pilot's 41 sessions as real patient audio. The cleanup does not touch them either way, since that bucket has no orphans. The code keeps its PHI handling regardless, because the same image would run on any later environment.

**Who runs the delete.** Claude built and tested the tool, but does not run the permanent delete on the cluster. The owner runs each apply, from the commands in the rollout below.

### Rollout (each step needs the owner's go)

1. Owner answers the decisions above.
2. Stage A built, deployed, and dry run on all listed buckets. Owner approves the manifest hashes.
3. Apply `workflow-test`, then `demo-hospital`, then `global`, then the replayed part of `arcaai`.
4. If OD-3 is yes: scratch restore, classify, drop the scratch database. By 2026-11-20.
5. Owner decides the rest of `arcaai`. Apply.
6. Stage B built and deployed, with the default at 0.
7. Owner sets the platform default. Tenant admins may then override it.

### Follow-ups, not in this ticket

- 10 stale bucket shells have no `TenantBucket` row: `arcaai-tesing`, `arcaai-testing`, `hospital-leaders`, `test`, `test-emr`, `test-emr-1`, `test1`, `vox-test`, plus `demo-hospital` and `workflow-test` once emptied. Their `hope-attachments-*` pairs were not inspected.
- Chunk files are about half of every folder's bytes. Whether anything reads them after `complete.wav` is written was not checked. If not, they could go much sooner than the WAV, including on registered sessions.
- Clinical data retention in the database (F-10) is still absent, so a recording can expire while its transcript stays forever.

## Implementation Summary

Stage A (the cleanup tool) and Stage B (the retention feature) are built. Nothing has been deployed or run on the cluster.

### What is built

| Part | Where |
|---|---|
| Setting `recordings.retentionDays`: tenant-writable, default 0 (keep), 0 or 30 to 3,650 | `settings-registry/descriptors/recordings.descriptors.ts` |
| Manifest expiry: `expireRecordingParts` writes one version, and `rebuildRecordingManifest` keeps `expiredAt` | `transcript-record/transcript-record.service.ts` |
| 410 `RECORDING_EXPIRED` once every part has expired. A part that expired alone is left out, and the others keep their place | `history/consultation-recording.ts`, both recording routes, the three OpenAPI files |
| Daily sweep at 05:15 UTC, with a Redis lock, per-tenant window and sys-event | `recording-retention/recording-retention.service.ts`, wired in `app.module.ts` |
| One-off cleanup: dry run, hash-approved apply, per-folder re-check, audit event | `recording-retention/recording-orphan-cleanup.service.ts`, `apps/api/src/recording-cleanup.main.ts` |
| Console expired state | `player-context.tsx`, `consultation-player.tsx` |
| Job template | `deployment/k8s/out-of-band/recording-cleanup.yaml` in the deployment repo |

### Found while finishing, and fixed

- **The sweep would have deleted live audio attachments.** `buildAttachmentObjectKey` writes `consultations/{yyyy}/{MM}/{id}/attachments/…`, and audio attachments land in the recordings bucket. The folder grouping only knew `consultations/{id}/attachments/`, so it read the year as a consultation id. That made one folder of a whole year's attachments, which the sweep then expired as "no consultation". The test had used the undated shape only. Both shapes and `feedback/` are now attachments, which the sweep never touches, and a year is never read as an id (such a key is `unknown` and stays).
- **AC-11 had no ETag or per-folder listing check.** `BlobObjectSummary` now carries `etag` (S3 and Azure), the plan hash includes it, and apply lists each folder again just before deleting. Any difference skips it as `changed`.
- **A failed last check would have stopped the run with no report.** A folder that cannot be checked is now skipped as `check_failed`, and the run still reports. Skips are counted by reason in `applied.skippedByReason`.
- **AC-12 had no actor, and the audit job could be lost.** `--apply` now requires `--actor`, which goes in the audit row's data because a Job has no signed-in user (`responsibleUserId` stays null). The event was fired and the process exited straight after, so the job might never reach its queue. It is now awaited through `emitAsync`, using a new `BaseService.sysEventEnvelope` (`broadcastSysEvent` behaves as before).
- AC-10: the report now gives each folder's object count and bytes.

### How this differs from the plan

- The report lists folders, not objects, to keep it readable in a pod log. The hash covers every object: key, size, ETag and time.
- There is no separate active-STT-session check. `--before` set to the reset time covers it, because a folder with any newer object is `too_new`.
- A stopped apply is finished by a new dry run and a newly approved hash, since the old hash no longer matches.
- **The tool works per bucket and has no "replayed only" filter.** OD-1 and OD-3 made that split unnecessary, so rollout steps 3 to 5 become one plan for `arcaai`. It also takes in the unique sessions and the batch and attachment folders from OD-4. The 74 class C folders stay, because they have job rows.

To run one bucket, the args in the Job are `--bucket <name> --before 2026-10-18T08:10:39Z` for the dry run, adding `--apply --expect-hash <planHash> --actor <id>` for the apply.

### Tests

| AC | Test | State |
|---|---|---|
| 1, 2, 3 | `recordings.descriptors.task1153.test.ts`, `tests/cross-tenant/task-1153-recording-retention.test.ts` | Pass |
| 3 | `settings-registry-write.spec.ts` (tenant admin, SYSTEM scope) | Written, **not run** |
| 4, 5, 6, 8, 9 | `recording-retention.service.task1153.test.ts`, `transcript-record.rebuild-manifest.task1152.test.ts` | Pass |
| 6, 9, 10, 11 | `integration/recording-retention.integration.test.ts` | **Not run in the final state:** the test database is empty (0 tenants, 0 users) and seeding it is the orchestrator's job |
| 7 | `consultation-recording.task1143.test.ts`, console player and API tests | Pass. No route e2e, because seeding an expired manifest needs a database write the e2e helpers don't have |
| 10, 11, 12 | `recording-orphan-cleanup.service.task1153.test.ts`, `recording-cleanup.args.task1153.test.ts` | Pass |
| Other | `recording-folders.task1153.test.ts`; backfill case for an expired session; console timeline gap case | Pass |

The gateway `recording-timeline` needed no change or new case, because an expired part keeps its position in the manifest.

Stage 2 evidence on the final tree, in `packages/applications` (retention, backfill, descriptors, storage providers, `src/common`):

```
Test Files  42 passed (42)
     Tests  772 passed (772)
```

Also passing: `recording-cleanup` args 8, cross-tenant 4, console timeline 30. `tsc --noEmit` is clean for `@arcaai/applications` and `@arcaai/api`, and ESLint has no errors on the touched code. An earlier `vitest related` run passed 19,431 tests, before the fixes above.

### Not done

- Stage 3 gates, including `test:integration`, the e2e spec above, the generated-artifact checks, and the console's quality gates in both themes. The orchestrator runs these after merging.
- Deploy, the `Media` check, every dry run and apply, and the per-bucket evidence. The owner runs each apply.
- Setting a platform default. The sweep does nothing until someone does.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Stage A and Stage B built. Fixed the attachment key grouping (the sweep would have deleted live audio attachments), added the ETag and per-folder re-check, skip reasons, the required `--actor` and the awaited audit event. Added the cross-tenant test, the e2e case and the backfill and timeline cases. Integration and e2e not run: see Implementation Summary |
| 2026-11-05 | Owner: all dev cluster data is test data; proceed on best practices. Decisions recorded, status In Progress |
| 2026-11-05 | Ticket opened from TASK-1152 OD-2: read-only inventory of `hope-v2-dev`, options, recommendation and open decisions. Owner added the requirement: platform default with a tenant override |
