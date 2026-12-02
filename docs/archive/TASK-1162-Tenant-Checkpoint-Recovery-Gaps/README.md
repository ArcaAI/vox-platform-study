# TASK-1162: Close the tenant checkpoint recovery gaps

| Field | Value |
|---|---|
| Status | Review (deployed to `hope-v2-dev` as `dev-8019b6ec`, cluster e2e passed with finding E-1 open) |
| Type | feature |
| Tier | Major. Risk flags: tenancy and authz, PHI, DB schema, public API, config tier, infra docs |
| Base branch | `dev-2.3` |
| Related | TASK-1032 (tenant checkpoints), TASK-847 (pgBackRest), TASK-890 (reference set), TASK-1057 (action confirmations) |
| Ticket number | TASK-1162. `docs/archive/` could not be listed; re-check before the first commit |

## Decisions Recorded

Owner: Tap Huynh, 2026-11-06. Plan approved ("Now go").

| # | Decision | Source |
|---|---|---|
| OD-1 | No machine trigger. A platform admin starts a pre-deploy run from the console, and the schedule covers the rest | OQ-1, recommendation stood |
| OD-2 | Scheduled checkpoints include media | OQ-2, owner answer |
| OD-3 | Audit history is restorable, insert-only, only into a tenant with no audit rows | OQ-3, recommendation stood |
| OD-4 | Platform sets the default and cadence; a tenant may opt out, resolved tenant then SYSTEM | OQ-4, recommendation stood |
| OD-5 | Recovery works from the bucket and from upload, sharing one verify path | OQ-5, recommendation stood |
| OD-6 | `hope-reset` refuses without recent checkpoints on shared dev and UAT, with an explicit override | OQ-6, recommendation stood |
| OD-7 | The scheduler is on by default and runs weekly | Owner answer, replaces the off-by-default draft of AC-6 |
| OD-8 | The schedule stays on for the next deploy, before bucket capacity is measured | Owner answer, 2026-11-06, accepting the risk below |

The owner changed only OQ-2 and the cadence, then approved. OD-1 and OD-3 to OD-6 are the drafted
recommendations, not separately confirmed; any of them can still be overruled.

## Requirement Analysis

### Problem

A platform admin can protect the whole platform with pgBackRest and one tenant at a time with a
manual checkpoint. That leaves six gaps:

1. Restoring a checkpoint after a full wipe has no test or recorded run.
2. There is no way to checkpoint all tenants at once.
3. Nothing creates checkpoints on a schedule.
4. `hope-reset` drops the checkpoint rows, so archives still in the bucket can no longer be listed,
   downloaded or restored. They must be downloaded first, or they are stranded.
5. A tenant created at runtime cannot be restored after a wipe. The `Tenant` row is not restored,
   tenant creation cannot set an id, and verification refuses a different id (`WRONG_TENANT`).
6. `LOGS` models, including `AuditLog`, are captured but can never be restored.

Production should still not wipe on deploy. Schema changes migrate in place, and pgBackRest remains
the rollback for all tenants. This ticket makes wipes in dev and UAT recoverable, and gives
production a better per-tenant safety net.

### Acceptance criteria

**Wipe proof**

- AC-1. Given a seeded tenant with a READY checkpoint, when its rows are wiped, the seed writes rows
  of its own, and the archive is restored with all three categories, then content, members and
  clinical rows return byte-identical, seed rows absent from the checkpoint are retired, and another
  tenant is untouched. Credentials do not return, by the TASK-1032 security design: members must
  reset their password, API keys, service accounts and storage keys stay gone, provider and webhook
  secrets need re-entry, and `SUPER_ADMIN` assignments are not revived. Each is reported.

**Checkpoint all tenants**

- AC-2. Given a platform admin, when they start a bulk checkpoint, then one checkpoint is queued
  for every tenant except SYSTEM, including Global.
- AC-3. Given a tenant that is busy or locked, when the bulk run reaches it, then it is recorded as
  skipped with the reason and the other tenants continue. A failed tenant does not stop the run.
- AC-4. Given a running bulk run, when the worker restarts, then the run resumes from durable state
  without creating a second checkpoint for a finished tenant.
- AC-5. Given a tenant admin, API key or service account, when they call the bulk route, then it is
  refused, and no tenant can see another tenant's status through it.

**Schedule and retention**

- AC-6. Given a default install, when a week has passed since the last scheduled run, then a bulk
  run starts with media included. A tenant that opted out is skipped, and scheduling can be turned
  off platform-wide.
- AC-7. Given less than the interval has passed, when the scheduler ticks, then nothing starts, and
  only one run is active at a time across restarts and replicas.
- AC-8. Given a tenant with `maxRetained` scheduled checkpoints, when retention runs, then only
  scheduled checkpoints are evicted by that count. MANUAL and SAFETY checkpoints are unaffected.

**Adopt archives after a wipe**

- AC-9. Given an archive in `hope-tenant-checkpoints` with no checkpoint row, when a platform admin
  runs adopt for that tenant, then it passes the same gates as an upload and becomes READY without
  a download and re-upload.
- AC-10. Given an adopted archive that fails verification, when verification ends, then the object
  is NOT deleted, and the reason is shown. A wrong Vault must never destroy a good archive.
- AC-11. Given an archive already held by a row, when adopt runs again, then no duplicate is made.

**Recover a runtime tenant**

- AC-12. Given a valid archive whose tenant does not exist, when a platform admin recovers it with
  break-glass confirmation, then the tenant returns with its original id and key and the restore
  can run.
- AC-13. Given an archive with a bad signature or from another deployment, when recovery runs, then
  no tenant row is created.
- AC-14. Given an id or key already in use, when recovery runs, then it is refused and the existing
  tenant is unchanged.
- AC-15. Given a recovered tenant, when recovery ends, then its media restores into buckets it owns,
  and the result lists what was not restored, including entitlements.

**Audit history (only if OQ-3 says yes)**

- AC-16. Given a restore with `LOGS`, when it runs, then `AuditLog` rows missing from the tenant are
  inserted unchanged and existing rows are never changed. `HarnessAuditEvent` returns whole only into
  a tenant with no chain; a live chain is kept and reported as `AUDIT_CHAIN_HELD`, because mixing
  them would fork it. No other `LOGS` model is written: billing, telemetry and guardrail verdicts
  stay capture-only. "Only into a tenant with no audit rows" could never hold, since requesting the
  restore itself writes an audit row.

**All new actions**

- AC-17. Given any bulk, adopt or recovery action, when it runs, then a forced audit row records the
  actor and outcome and contains no PHI, passphrase or password.

**Runbook**

- AC-18. Given an operator planning a reset, when they open the deployment runbook, then it gives
  the steps, what is lost, and the rule that Vault must not be rebuilt.

### Out of scope

| Item | Why |
|---|---|
| Restoring into another deployment | Needs a key exchange design and its own ticket. `FOREIGN_DEPLOYMENT` stays |
| Second pgBackRest repository, repository encryption | Owner decisions in `hope-v2-deployment` `docs/database-backup-restore.md` §9 |
| Vault Transit key recovery | Infra work. Separate ticket recommended, and it is the highest-risk item |
| Scheduled cluster restore drills | Operations work once this ticket provides the path |
| SYSTEM-tier backup | Checkpoints refuse SYSTEM by design. pgBackRest covers it |
| Qdrant and dedicated-bucket media | Vectors are rebuilt for restored knowledge documents. Dedicated buckets stay `notCaptured` |
| Reference set `refresh-locked` | Separate gap in `TenantReferenceSetService` |
| A wipe path for production | Production migrates in place |

### Assumptions

- Vault is kept across a wipe, so `hope-phi`, `hope-checkpoint` and `hope-checkpoint-sign` still work.
- `hope-reset` leaves `hope-tenant-checkpoints` intact. It drops only `core` and the ledger, but a
  full namespace rebuild may not. Confirm on the cluster before relying on adopt.
- One export runs at a time, so a bulk run takes as long as all exports added together.

### Open questions

| # | Question | Recommendation |
|---|---|---|
| OQ-1 | Should CI or Argo be able to start a pre-deploy checkpoint? Checkpoint routes accept human sessions only because the archive holds PHI | No. A platform admin starts it from the console before a deploy, and the schedule covers the rest |
| OQ-2 | Should scheduled checkpoints include media? It multiplies storage and run time | Off by default, as a setting. Measure bucket capacity first |
| OQ-3 | Should audit history be restorable? | Yes, insert-only and only into a tenant with no audit rows. Otherwise a wipe erases the clinical audit trail |
| OQ-4 | Who controls the schedule? Rule 2 says tenant then platform default, and platform-only needs an owner decision | Platform sets the default and the time. A tenant may opt out, resolved tenant then SYSTEM |
| OQ-5 | Should recovery use a new upload route, or also read archives from the bucket? | Both, sharing one verify path. Adopt is the normal case, upload is for archives held offline |
| OQ-6 | Should `hope-reset` refuse to run while tenants have no recent checkpoint? | Yes for shared dev and UAT, with an explicit override. This is a deployment repo change |

## Current State Evaluation

| Area | Today | Evidence |
|---|---|---|
| Routes | Per tenant, human sessions only, SYSTEM refused | `apps/api/src/modules/tenant-checkpoint/tenant-checkpoint.controller.ts:37-40` |
| Kinds | `MANUAL`, `SAFETY` | `packages/database/src/prisma/db_main/enums.prisma:1081` |
| Job state | The checkpoint row is durable state; Redis is not | `packages/database/src/prisma/db_main/tenant-checkpoint.prisma:1-3` |
| Throughput | One export at a time, one worker replica | `queue-concurrency.ts:211`, deployment `base/checkpoint-worker.yaml` |
| Retention | `maxRetained` counts every kind together, so a daily schedule would evict manual checkpoints after 10 days. The newest is always kept | `export/sweeper.ts:145-155` |
| Verify | Gates: format, deployment, signature, tenant, then duplicates | `archive/verify.ts` |
| Refused upload | The object is deleted, which is right for uploads and wrong for adopt | `export/verify-runner.ts`, catch block |
| Tenant identity | Full row saved as `tenant.json`, never restored | `export/export-runner.ts:191,217`, `registry/registry.ts:456` |
| Tenant creation | No `id` field. It also provisions system buckets, plan history and a default department | `tenant/dto/createTenant.request.ts`, `tenant/tenant.service.ts:131-215` |
| Logs | `LOGS` is `CAPTURE_ONLY`, and not in `RESTORABLE_CATEGORIES` | `registry/registry.ts:68`, `contracts.ts` |
| Entitlements | `TenantEntitlement` excluded | `registry/registry.ts:461` |
| Runbook | The worker manifest points to a tenant checkpoints runbook section, but `docs/deployment-runbook.md` does not mention checkpoints | Deployment repo |

Paths without a prefix are under `packages/applications/src/services/tenant-checkpoint/` or
`packages/applications/src/services/`.

### Design risk, settled by the spike

Recovery cannot reuse tenant creation. Fresh `TenantBucket` rows hold `(tenantId, slug)`, so the
checkpoint's buckets are skipped and their `Media` rows go with them, proved by the test `loses
clinical media when a fresh bucket holds the slug`. Recovery therefore creates only the `Tenant` row
from `tenant.json`, and the restore brings the buckets. The media step runs before the reconcile, so
it reads bucket names from the archive and creates a missing physical bucket.

A bulk run needs no table of its own. Its durable state is the `TenantCheckpoint` rows sharing a
`bulkRunId`, and the single-consumer export queue already runs exports one at a time.

## Implementation Plan

### Steps

| Step | Work | ACs |
|---|---|---|
| 1 | Wipe proof integration test, with its own config because the root integration config truncates every table. Fix what it finds | AC-1 |
| 2 | Spike: recreate a tenant with its original id and prove the bucket path. Record the result here | AC-15 |
| 3 | Schema: add `SCHEDULED` kind and a durable bulk run table, by migration | AC-4, AC-8 |
| 4 | Domain trio and repositories for the bulk run | AC-4 |
| 5 | Bulk service, platform-admin routes, worker driver | AC-2 to AC-5, AC-17 |
| 6 | Schedule settings, cron in the worker, retention split by kind | AC-6 to AC-8 |
| 7 | Adopt: list the tenant's bucket prefix, create rows, verify without deleting on refusal | AC-9 to AC-11 |
| 8 | Recovery: verify first, then create the tenant with its id and key, then hand over to restore | AC-12 to AC-15 |
| 9 | Audit restore, if OQ-3 is yes | AC-16 |
| 10 | Admin console: bulk run screen, adopt and recover actions. Skeletons, both themes, axe | AC-2, AC-9, AC-12 |
| 11 | Deployment repo: runbook section, and the `hope-reset` guard if OQ-6 is yes | AC-18 |

Order follows the layer chain. Steps 1 and 2 come first because their results can change the design
of steps 7 and 8. Run a new worker live before calling it done, because unit fakes did not catch the
missing worker tenant context in TASK-1032.

### Test list

| AC | Test | Layer |
|---|---|---|
| AC-1 | `restore/__tests__/integration/wipe-restore.integration.test.ts` (new) | Integration |
| AC-2, AC-3 | bulk service test: SYSTEM excluded, Global included, busy skipped, failure isolated | Unit |
| AC-4 | bulk runner test: restart resumes, no duplicate | Unit, then live worker |
| AC-5 | `apps/api/tests/e2e/tenant-checkpoints-platform.spec.ts` (new): no token, API key, tenant admin | E2E |
| AC-17 | `bulk/__tests__/checkpoint-bulk.test.ts`, `recovery/__tests__/checkpoint-recovery.test.ts` | Unit |
| AC-6, AC-7 | scheduler test: weekly by default, media on, single run under the lock | Unit |
| AC-8 | `export/__tests__/sweeper.test.ts`: manual and safety survive scheduled eviction | Unit |
| AC-9, AC-11 | adopt service test: READY, repeat makes no duplicate | Unit |
| AC-10 | `export/__tests__/verify-runner.test.ts`: refused adopt keeps the object, refused upload still deletes | Unit |
| AC-12, AC-14 | recovery service test: id and key kept, conflicts refused | Unit |
| AC-13 | recovery test: bad signature and foreign deployment create no tenant | Unit |
| AC-15 | recovery integration test: media lands in owned buckets, result lists gaps | Integration |
| AC-16 | reconciler integration test: insert-only, refused when rows exist, hash chain verifies | Integration |
| Console | `checkpoints-screen.test.tsx` plus new bulk and recover tests | Unit, runtime check |

### Test-impact map

| Existing test | Change |
|---|---|
| `export/__tests__/sweeper.test.ts` | Update: retention now splits by kind |
| `export/__tests__/verify-runner.test.ts` | Extend: refusal behaviour depends on source |
| `export/__tests__/processor.test.ts` | Extend: new job kinds |
| `export/__tests__/export-runner.test.ts` | Extend: `SCHEDULED` kind |
| `registry/__tests__/registry.completeness.test.ts` | Update: any new model must be registered, including the bulk run table as `EXCLUDED` |
| `registry/__tests__/registry.trigger-parity.test.ts`, `registry.restore-safety.test.ts` | Update only if OQ-3 changes `LOGS` policy |
| `restore/__tests__/sql.test.ts`, `reconcile.integration.test.ts` | Extend if OQ-3 is yes |
| `__tests__/tenant-checkpoint.service.test.ts`, `tenant-checkpoint.controller.test.ts` | Extend: new methods and routes |
| `tenant/__tests__/tenant.service.*` | Extend for the recovery create path. Normal create stays id-less |
| `apps/api/tests/e2e/tenant-checkpoints.spec.ts` | Unchanged: `WRONG_TENANT`, SYSTEM refusal and human-only behaviour must keep passing |
| `checkpoints-screen.test.tsx` | Update for the new actions and the `SCHEDULED` label |

### Stage ③ gates

- `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`
- DB schema: migration per `02-database-prisma.md`, empty drift diff, `gen:*:check`
- API: affected `test:e2e` specs and the generated artifacts in `05-nestjs-api.md`
- Integration: `pnpm test:integration`, plus the restore suite's own config
- UI: `13-nextjs-apps.md` gates, both themes and axe
- Live: run the checkpoint worker against the test stack

### Multi-agent lanes

Not planned yet. Steps 5 to 8 share the service and worker, so they should run in sequence. Only the
console and the deployment repo could run in parallel once the API contract is frozen.

## Implementation Summary

A platform admin can checkpoint every tenant, a weekly schedule does so with media, and a wipe is
recoverable per tenant: adopt the stranded archives, recover a missing tenant, restore. Audit history
is restorable. `hope-reset` refuses to run without recent checkpoints.

| Layer | Change |
|---|---|
| Database | Migration `20261106100000_task_1162_checkpoint_recovery`: kind `SCHEDULED`, category `LOGS`, `TenantCheckpoint.bulkRunId`. Expand only |
| Domain | `TenantCheckpointRepository` cross-tenant reads, `TenantRepository.findActiveTenants`, factory passes `id` and `metaData` |
| Services | `bulk/` (run, scheduler), `recovery/` (list, adopt, recover), retention pools, audit restore, media from archive buckets, 5 settings |
| API | `TenantCheckpointPlatformController`, 7 routes under `admin/tenant-checkpoints`, platform admin and human session only; 5 artifacts regenerated |
| Console | New `/tenant-checkpoints` screen; `Scheduled` label; Audit history in the restore dialog |
| Deployment repo | `hope-reset` guard, runbook section 6b |

Settings: `tenantCheckpoint.schedule.enabled`, `.intervalDays` (7), `.hourUtc` (1), `.includesMedia`,
`.includeTenant`. Defaults apply with no database row, so a deploy needs no data migration.

### Gate evidence

| Gate | Result |
|---|---|
| Stage 3 turbo, build lint typecheck test, changed packages and dependents | 33 of 36 first run; see below |
| After fixes: build lint typecheck for domains, applications, api, admin-console | `Tasks: 26 successful, 26 total` |
| Checkpoint and settings tests | applications 1062 passed; api 63 passed; console 117 passed |
| Restore integration, real Postgres | 38 passed; wipe suite also passed on a migrated, seeded database with triggers |
| E2E: tenant checkpoints and route authz matrix | 56 passed |
| `gen:check`, `api:openapi:check`, `api:portal:check`, `gen:admin:check` | no drift |
| Migration | drift diff empty; compat OK, one warning: the index is not built concurrently, on a small table |
| `hope-reset` guard, 6 paths on real Postgres | refuse, override, wrong-namespace override, protected, stale, empty database all correct |
| axe, WCAG 2.2 AA: page and run dialog in light and dark; recover and result dialogs in light | 0 violations |

First stage 3 run: 5 failures were this ticket's (descriptor defaults test, 4 Prettier errors), all
fixed. The other 23 did not reproduce: 2 applications and 21 console test failures pass when rerun
alone. `settings-registry-screen` was also run on the pre-merge commit and passes there too. They
look like load flakes from a 23-minute parallel run. `@arcaai/ui` is excluded by owner directive.

Not run: `pnpm test:integration` root suite, which truncates tables; recover and result dialogs in
dark; the full console suite after the final console fix (feature and navigation tests were rerun).

### Live drill, 2026-11-06

Real API and checkpoint worker, test Vault, MinIO and Redis, database built by `prisma migrate deploy`
with triggers active. The wipe ran the same statements as `hope-reset`: drop `core`, drop the ledger,
replay migrations, reseed.

| Step | Result |
|---|---|
| All-tenants run, including tenants created at runtime | 5 of 5 `READY`; a second run refused 409 |
| Wipe | 0 checkpoint rows, 4 seeded tenants |
| List archives | 5 found; runtime tenants `tenantExists: false`; after adopt, a runtime tenant stays listed `READY` until recovered |
| Adopt all, then one again | 5 `READY`, no duplicate |
| Restore a missing tenant | 404 |
| Recover: no credentials, wrong key, valid, repeat | 428, 400, 201, 409 |
| Restore all four categories | `COMPLETED_WITH_WARNINGS`, only `USER_REQUIRES_PASSWORD_RESET` |
| Rows after restore | Department, Consultation, User, role assignment, 8 agents, 2 buckets, 57 audit rows |
| Media: bucket deleted, tenant removed, recover, restore | `COMPLETED`, no warnings; bucket re-created, original bytes read back |

Not proved live: PHI decrypting after a restore (ciphertext returns byte-identical, and Vault is
unchanged), a run started from the console button (the dialog opened; runs were started through the
API), the recovery upload through the console, and any of this on the k8s cluster.

Accepted risk (OD-8): bucket capacity is unmeasured, and the first all-tenants run with media starts
unattended at the next 01:00 UTC after deploy. Check that run and the bucket's size the next morning.

### Cluster e2e, 2026-11-06

Build `dev-8019b6ec` (pipeline 1609, promote `869e839`), Argo Synced and Healthy, 179 resources OK. Scripts and raw results: `e2e-2026-11-06/`. Run against `api-dev.taphuynh.dev` on a new tenant, "Checkpoint E2E 2026-11-06" (`01a1b10e-06e4-7b23-9b30-48de572ecb58`, key `ckpt-e2e-1106`), which is still on the cluster.

| Step | Result | Evidence |
|---|---|---|
| Tenant data | 5 users, 8 departments, 12 agents, 22 prompt templates, 4 document templates, 2 workflows, 3 schemas, 1 service account, 1 API key | `results/01-tenant-basics.json`, `03a-baseline.json` |
| ALaaS consultations | Local broker on the tenant's service account, real voiced audio: new visit and a two-encounter revisit, all ended `note.final` | `results/02b-alaas-consultations.json` |
| Create | 103 tables, READY in 5 s, 4,547,217 bytes, with media and passphrase | `results/03b-checkpoint-created.json` |
| Verify backed up | Opened offline with `pnpm checkpoint:open`. All 11 record types: 0 live ids missing. 510 transcript segments, 3 encounters, 6 recordings. Password, API key hash and secret verifier columns empty | `results/03d-archive-contents.json` |
| Download | Presigned URL, HTTP 200, size equals the row | `results/03c-download.json` |
| Upload | Same file while the original exists: `DUPLICATE`. One flipped byte: `SIGNATURE_INVALID`. After deleting the original: READY | `results/03e-*.json`, `03f-*.json`, `03g-*.json` |
| Restore guards | No password or name 428, wrong name 400, tenant admin asking for clinical 403 | `results/03i-restore-guards.json` |
| Restore | From the uploaded file, all three categories: COMPLETED in 38 s, safety checkpoint READY, lock released, no warnings. Department edit undone, stray prompt template retired, stray user's memberships retired | `results/03j-restore.json`, `03k-compare.json` |
| After restore | Doctor login 200, service token 200, new voiced consultation ended `note.final` with a 537-word note | `results/04-post-restore.json`, `05-alaas-after-restore.json` |

Findings:

| # | Severity | Finding |
|---|---|---|
| E-1 | Medium, decided 2026-11-06: warning only, deployed and proven on the cluster | A user deleted after the checkpoint stays deleted, and the restore said nothing. `User` is global and "existing means untouched". `USER_DELETED_MEMBERSHIP_RESTORED` only fires when a membership row changes, and deleting a user changed none. The restore reported COMPLETED, no warnings, with the user gone and login 401 |
| E-2 | Medium | A new tenant defaults to `STARTER`, whose limits its own reference set exceeds: prompt templates 19 of 10, workflows 1 of 1, departments 8 of 8. It cannot add content until a platform admin sets an override, which this run did for the test tenant |
| E-3 | Low | Four Trivy image scans failed pipeline 1609 because the database download used the whole 5 minute timeout. A retry passed. It can recur on any push |
| E-4 | Low | A short `reason` returns 400 before the break-glass check, unlike the order the controller's AUTH-NOTE states. No security effect |

Owner decision on E-1, 2026-11-06: keep the behaviour and add a warning. A restore now reports `USER_DELETED_NOT_RESTORED` with the user ids when a user live in the checkpoint is deleted now. It skips users already deleted at checkpoint time and users `USER_DELETED_MEMBERSHIP_RESTORED` already names. The restore history showed only a count, so it now opens the warning text and user ids. Old code failed with `expected [] to deep equally contain`; with the fix, `vitest.restore.config.ts` ran 40 of 40 and `vitest related` ran 1,428 files, 18,476 passed and 1 skipped. Deployed as `dev-b81fd039` (pipeline 1613). On the cluster, a user deleted after a checkpoint gave `COMPLETED_WITH_WARNINGS` naming only that user, and `ckpt_nurse`, deleted before it, was not named (`results/06-deleted-user-warning.json`). The console popover shows the text and id (`results/06-console-warning-popover.jpg`). The button overflowed the 240px status column by 34px, so the column is now 320px, deployed as `dev-60171148` (pipeline 1615, passed on retry after finding E-3 hit one scan). Measured live: button right edge 355px, cell right edge 401px.

Not proven by this run:

- Clinical restore over damaged data. The API has no route to delete a consultation, so clinical rows were intact before the restore. They were unchanged afterwards, which shows no harm, not repair. Media restore was not exercised for the same reason.
- Wipe and tenant recovery on the cluster. That drill has only run locally.
- A wrong password on restore (401), skipped so as not to risk locking the platform admin.
- Offline signature check: the report says "present, not verified" because no public key was supplied.
- The API key after restore: its raw value was not kept, so only its record was compared.
- Pod and log checks, because Rancher credentials are rejected. Status comes from Argo, GitLab and the API.
- The first scheduled run and bucket size, due at the next 01:00 UTC.

### Findings while building

- `TenantCheckpointFactory` silently dropped `metaData`. Fixed; without it `adopted` was lost and a
  refused archive would have been deleted.
- The stale-worker sweep also deleted objects, a second route to the same loss. Fixed.
- The reconciler overwrote `result.counts` after audit rows were counted. Fixed, seen RED first.
- The console first kept adopted archives in screen state, so a reload lost the way to Recover tenant.
  `archives` now reports each archive's status from the server until nothing is left to do.
- Recovering removed the archive from the list, which unmounted the row and the dialog inside it, so
  the "what is not restored" result vanished. Only the browser showed this. The dialog now sits above
  the rows.
- `hope-reset` keeps Redis, so a finished job outlives its row, and an adoption job id reused after a
  second wipe was silently ignored by BullMQ, leaving the archive stuck on Verifying. Job ids are now
  unique per attempt, re-adopting re-queues, and the scheduler rescues adoptions PENDING for 10
  minutes. The real stuck row recovered on its own at the next tick.
- `hope-app` already has decrypt on `hope-checkpoint`, and `hope-platform-rw` already lists and reads
  the bucket, so the gateway needs no new policy.

### Process deviation

The first run of the bulk, scheduler and retention tests failed on the working directory, so they
were never seen RED before their code was written. They passed on their first real run. Every later
test was seen RED first.

## Change History

| Date | Change |
|---|---|
| 2026-11-06 | Ticket drafted from a review of backup and restore after deployment. Live cluster state was not checked because Rancher credentials were rejected. |
| 2026-11-06 | Owner approved with OD-2 and OD-7. AC-1 and AC-16 rewritten from what the code and drills showed. |
| 2026-11-06 | Merged, gates run, status Review. |
| 2026-11-06 | Pushed and deployed as `dev-8019b6ec`. Cluster e2e passed create, verify, download, upload and restore. Findings E-1 to E-4 recorded. |
| 2026-11-06 | E-1 decided: warning only. `USER_DELETED_NOT_RESTORED` added, restore history shows warning text. Committed locally, not deployed. |
| 2026-11-06 | E-1 warning deployed as `dev-b81fd039` and proven on the cluster and in the console. Status column widened after the button clipped. |
