# BUG-057 re-verification on the cluster, 2026-11-05

Verdict: NOT RUN for both paths. The defect could not be exercised. This is not a pass and not a fail of the fix.

- Build: `ddcbf4dce` (`dev-ddcbf4dc`). Tenant: ArcaAI UAT (`arcaai-uat`, `01a19875-be86-7b6d-a38a-0bba2d846d90`), department GEN.
- Auth: ALaaS service-account path of `scripts/verify-sa.mjs` (`X-Service-Account-Token`). Tenant-admin token used only for read-only GETs of workflow definitions, assignments and departments. No super admin, no writes to config.
- Script: `reverify57.script.txt` (copy of the scratchpad script). Synthetic data from `testdata/GEN.json`. External refs prefixed `zz-reverify-`.

## Steps and UTC timestamps
Path A (parent has a saved note), run 2026-11-05T11:48:17Z to 11:48:52Z:
1. 11:48:17 open visit 1 `01a1ab89-cfc8-7cfb-83b4-4559cf6405bf` (201), start, TRANSCRIPT context, stop (200).
2. 11:48:19 `summary/async` enqueued; 11:48:49 `summary/latest` 200, 2215 chars, 363 words. Visit 1 status `PENDING_REVIEW` (note saved, not signed).
3. 11:48:50 open visit 2 `01a1ab8a-4f0d-7dea-b61d-eaa4e6f426c2` with `parentConsultationId` = visit 1, visitType `revisit` (201; parent echoed back).
4. 11:48:50 `POST summary/pre-summary/async` (201), job `01a1ab8a-5123-75a1-bf55-aa1030769c78`.

Path B (parent has NO note), run 2026-11-05T11:49:4xZ: visit 1 `01a1ab8b-2b6a-7513-8d0a-80e9f61f5348` (stopped, no summary requested), visit 2 `01a1ab8b-31c1-72a3-983f-024a2b3b90aa` (revisit naming it), pre-summary job `01a1ab8b-3364-792d-aeed-5191f274ce9f`.

## Observed (both paths, identical)
Job status `FAILED` within about 40 ms at step "Gathering case notes":
> no ACTIVE agent.presummarization node with a bound prompt template is configured in this tenant's governing consultation workflow. Add an enabled agent.presummarization node with a prompt template to the published consultation workflow, or unassign the workflow to use the platform default.

`GET consultations/<visit2>/summary/pre-summary/latest` is 404 "No pre-summary has been generated yet". The failure is raised before `generatePreSummary` reads any case note or the parent chain, so neither the parent-note path (AC-1) nor `previous_visit_no_note` (OD-2) was reached.

## Cause of the block (tenant configuration, read-only checked)
- Visit 2 is governed by `uat-gen-consultation` (`governingEngine.engine = tenant-workflow`). All `uat-*-consultation` workflows are PUBLISHED at v2 and have no pre-summary node (nodes: trigger, scribe, transcript, ner, visit, summary_new, summary_revisit, finalize, review). TASK-1118 owner decision F-44 (2026-11-02, script `08c`) removed it on purpose.
- The tenant default assignment is also `uat-gen-consultation`, and a department must be supplied (open without `department_code` is 400 `CONTEXT_SCHEMA_VIOLATION`), so no department on this tenant reaches a workflow with the node. The two cloned lineages `general-medicine-consultation` and `platform-default-summarization` have no active version and no assignment.
- Not changed, per instructions. Options for the owner: run `08c --rollback` (reactivates v1 with `n_presummary`), or re-run on a tenant whose workflow has the node (the TASK-1112 PASS ran on dev-505fa361 against such a workflow). The ALaaS `/agents/<slug>/runs` pre-summary route does not read the linked parent, so it cannot prove this fix.

## Left in the tenant
Two patients (`PAT-zz-reverify-1793879297782-A`, `PAT-zz-reverify-<B tag>-B`), four consultations (listed above), 1 saved note on visit 1 of path A. A cloned clinician `UAT-DR-GEN` already existed. No config was changed.
