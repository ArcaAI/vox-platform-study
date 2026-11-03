# TASK-1140 — ArcaAI UAT tenant seed data

| Field | Value |
|---|---|
| Status | Review |
| Type | feature (seed data) |
| Tier | Major (tenancy, secrets, workflow vocabulary) |
| Branch | `dev-2.3`, merged from `wave/uat-seed` in `ac8efe8b0` |
| Opened | 2026-11-03 |

## Summary
- Goal: the ArcaAI UAT tenant built by hand in TASK-1118 becomes repo seed data, so a reset brings it back.
- Status: merged to `dev-2.3` on 2026-11-03 and proved on the local test database. Not pushed or applied to any cluster.
- Next: owner decides the push, then whether and when to reset the dev cluster.
- Number is provisional: `docs/archive` could not be read.
- Nothing is applied to the cluster. The seed lands through the next `hope-reset`, which wipes every tenant.

## Requirement Analysis

Acceptance criteria:
- AC-1 Given `RUN_SEED=all`, when the seed runs, then tenant `arcaai-uat` exists with id `01a19875-be86-7b6d-a38a-0bba2d846d90`, plan ENTERPRISE, its buckets and its 19 departments.
- AC-2 Given the seed, then `alaasv3_consultation` is PUBLISHED and is the tenant's default, with the live definition and checksum.
- AC-3 Given the seed, then 33 prompt templates are APPROVED at v1 with the content the live agents run, and 22 document templates are PUBLISHED at v1 with the live shapes.
- AC-4 Given the seed, then 35 `uat-*` agents are PUBLISHED and active at v1, on the live models and fallback.
- AC-5 Given the seed, then 11 `uat-*-consultation` workflows are PUBLISHED and active at v1 with no `n_presummary`, with engine output from the real compiler, and 12 assignments (11 DEPARTMENT, 1 TENANT default).
- AC-6 Given `NODE_ENV` development or test, then `uat.admin` (TENANT_ADMIN), one clinician per ALaaS department, and the ALaaS service account exist, and both a login and a token exchange work.
- AC-7 Given `RUN_SEED=safe`, then no UAT row is written.
- AC-8 Given the seed runs twice, then the second run changes nothing and creates no duplicates.
- AC-9 Given the seed, then phase 26 still gives the tenant its reference set, and the runtime resolves its department workflow.

Out of scope: clinical records (ALaaS sends history at open), the 11 runtime-provisioned `auto_*` users, applying anything to the cluster, changing prompt or template content, and any model load.

Assumptions:
- As-built: the seed reproduces what the cluster runs today, including `lms-gemma-4-e2b-it-qat`, which F-21 found not clinically safe.
- Every lineage collapses to v1 holding what runs today. History stays on the cluster and in TASK-1118 results.
- Live ids are kept for head rows, so a reset restores the ids ALaaS and the graphs refer to.

## Approval record
2026-11-03, owner, by answers in the session:
- OD-1 Scope: config and identities, no clinical records.
- OD-2 Tenant id: keep the live id, against the `50000000` convention.
- OD-3 Cluster: repo only for now.
- OD-4 Parallel lanes with tiers per stage.

## Implementation Plan

Snapshot: `scripts/export-uat-tenant.mjs` (GET only) then `scripts/snapshot-to-seed.py` write the three `30-arcaai-uat-*.generated.ts` modules.

| Lane | Agent | Owns |
|---|---|---|
| A | `hope-lane` | `30a-arcaai-uat-tenant.ts`, its test |
| B | `hope-lane` | `30b-arcaai-uat-content.ts`, its test |
| C | `hope-lane-deep` | `30c-arcaai-uat-agents-and-workflows.ts`, `30c-…generated.ts`, `scripts/regen-workflow-seeds.ts`, its test |
| Orchestrator | | foundation, merges, test DB, stage ③, parity check against the export |

Test-impact map: `seed-mode.test.ts` (updated in the foundation), `seed-pipeline-completeness.test.ts` (new imports are called), `task-930-workflow-seeds.test.ts` (unchanged targets), e2e that count tenants (checked at stage ③).

## Implementation Summary
New seed phases, all excluded from `RUN_SEED=safe`:

| Phase | Writes |
|---|---|
| `30a-arcaai-uat-tenant` | Tenant, frontend config, 2 buckets, 19 departments; `uat.admin`, 11 clinicians, service account `alaasv3-arcaai-uat` |
| `30b-arcaai-uat-content` | 33 prompt templates, 22 document templates, `alaasv3_consultation` as tenant default |
| `30c-arcaai-uat-agents-and-workflows` | 35 agents, 11 workflows with compiler output from `regen-workflow-seeds.ts`, 12 assignments |

Every row is create-only, so a re-seed never reverts an admin edit. Buckets are the exception: the shared `seedTenantBucket` upserts, so its rows get a new `updatedAt`.

Other files: `seed-mode.ts` and its test; `05a-tenant-bucket.ts` takes an optional tenant list; `index.ts` wiring; `prompt-seed-id-uniqueness.test.ts` enrols the new writer. No migration, no API change, no runtime code change.

Lane tiers: A and B `hope-lane` (Sonnet, medium); C `hope-lane-deep` (Opus, high), because it carries compiler parity and phase order; security review `hope-reviewer`.

### Evidence (2026-11-03, local test database)

| Check | Result |
|---|---|
| RED, then GREEN | A 7 failed then 10 passed; B 5 failed then 10 passed; C module missing then 35 passed |
| Seeded rows against live export | 32 checks pass. A 33rd reported a missing assignment because the script read `selectorTags`; the seeded row's `selectorKey` is `phase:pre-summary`, matching live |
| Differences from live | Lineages are v1; `realtime-transcription-en` is a newer reference-set clone; the `UAT probe` prompt is left out |
| Second seed run | Every UAT row identical, except bucket `updatedAt` |
| `RUN_SEED=safe` | Tenants `__SYSTEM__,__GLOBAL__,ARCAAI`; 0 UAT rows in any of 11 checks |
| Runtime on the local gateway | 31 of 31: logins, token exchange (20 scopes), refusals, tenant isolation, a draft of each graph through the live validator, 22 opens each in the right department with the seeded clinician and no duplicate user |
| `@arcaai/database` tests | `Test Files 144 passed`, `Tests 2720 passed` |
| Stage 3, turbo build, lint, typecheck, test on changed packages and dependents, excluding `@arcaai/ui` | `Tasks: 23 successful, 23 total` on the final code |
| Full API e2e | `1656 passed`, `5 failed`, `108 skipped`, `24 did not run` |
| Those 5 files alone, on a reset database | `32 passed`, `2 failed`, `3 skipped`, `4 did not run` |

The 2 remaining e2e failures need services that were not started: `agentic-policy` test C gets a 503 from guardrail, and `task-933` needs harness for the governing run. The same two failed before this ticket. `task-727`, `task-950` and `task-959` pass alone.

### Not run
- No workflow was executed and no model was called (owner rule on model loads; harness and text services not started). Routing is proved by assignment rows matching live and by opens landing in the right department, not by a real run.
- Nothing was applied to the dev cluster.
- `packages/ui` tests, out of scope per `01-development-workflow.md`.

### Security review
No blocking finding. Fixed: a username held by another user is now refused instead of gaining a role here; `uat-export/` is git-ignored.

Open for the owner:
- `hope-reset` runs `RUN_SEED=all`, so it would put `uat.admin` on the documented demo password and a service account with a repo-committed secret on the dev cluster. The same is true of ArcaAI's seeded accounts. Rotate both after a reset.
- The seed reproduces `lms-gemma-4-e2b-it-qat`, which F-21 found not clinically safe, and the unsigned-off Surgery headings noted in TASK-1118.
- A reset changes the service account: the seed's client id differs from the live one and the secret is the seed's fixture, so ALaaS `.env` must change.

## Change History
| Date | Change |
|---|---|
| 2026-11-03 | Ticket opened; foundation committed |
| 2026-11-03 | Lanes A, B, C merged into `wave/uat-seed`; guard enrolment, username refusal and staff ids fixed; evidence recorded |
| 2026-11-03 | Merged to `dev-2.3` (`ac8efe8b0`, owner approved). After the merge: `@arcaai/database` `Test Files 144 passed`, `Tests 2721 passed`; typecheck clean; lint 0 errors, 3 existing warnings; regen leaves git clean |
