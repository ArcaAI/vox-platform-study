# TASK-1140 — ArcaAI UAT tenant seed data

| Field | Value |
|---|---|
| Status | In Progress |
| Type | feature (seed data) |
| Tier | Major (tenancy, secrets, workflow vocabulary) |
| Branch | `wave/uat-seed`, based on `dev-2.3` |
| Opened | 2026-11-03 |

## Summary
- Goal: the ArcaAI UAT tenant built by hand in TASK-1118 becomes repo seed data, so a reset brings it back.
- Status: foundation committed; lanes A, B and C building.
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
(filled at close)

## Change History
| Date | Change |
|---|---|
| 2026-11-03 | Ticket opened; foundation committed |
