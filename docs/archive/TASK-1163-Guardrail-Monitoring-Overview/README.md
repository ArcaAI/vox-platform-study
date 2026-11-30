# TASK-1163: Guardrail monitoring overview

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3` at `61d4bcbc1`, not pushed or deployed; AC-7 not built) |
| Approval | 2026-11-06, Tap Huynh: "Approve, build it". OD-1 upgrade the Monitoring tab. OD-2 drift alerts are a later ticket. OD-3 policy-change markers depend on the Phase 2 check |
| Type | feature |
| Tier | Major: new API route, cross-tenant platform view, authz |
| Source | Owner request, 2026-11-06: "allow platform admin to monitor the guardrails activities, a dashboard or overview, across tenants, platform-wide and tenant-specific" |
| Base | `dev-2.3` |

## Requirement Analysis

A platform admin needs one place to see guardrail activity across all tenants, and for one chosen tenant.

**Acceptance criteria**

- AC-1. Given the Monitoring tab with no tenant chosen, then the per-tenant table shows tenant names, evaluations, warn, block, unverified and flag rate, sorted by block count.
- AC-2. Given a tenant chosen from a searchable name picker, or by clicking a table row, then every activity panel narrows to that tenant. No one types a UUID.
- AC-3. Given a chosen tenant, then a posture panel shows each check's effective state, action and data-region action, and whether it is inherited or overridden.
- AC-4. Given a check that is off, then it reads as off and not protecting, on both views.
- AC-5. Given the platform view, then a posture summary shows checks off and tenants with overrides.
- AC-6. Given a window, then totals, each check and each tenant show the change against the previous equal window.
- AC-7. Given a policy change inside the window, then the view shows who, when and which check. See open question 3.
- AC-8. Given the drill-down, then rows show the tenant name.
- AC-9. Given any new read, then it returns no transcript, prompt or withheld content.
- AC-10. Given a tenant admin, or any non-platform admin, then the new read is refused exactly as the existing metrics routes are (OD-36).

**Out of scope:** a tenant-admin view (OD-36 stands), any model or routing change, NLP shadowing, and paging or email alerts (see open question 2).

**Assumptions:** platform admin means the existing super-admin gate in `assertGuardrailPlatformAdmin`. The current scale is 5 tenants, but the design must not read per tenant in a loop.

## Current State Evaluation

Much of this already exists (TASK-1050 W2h), checked live on 2026-11-06 at `/guardrails/control`, Monitoring tab.

| Need | Today | Gap |
|---|---|---|
| Platform-wide totals, trend, per-check, per-category, per-model | Present in `monitoring-tab.tsx` from `GET admin/guardrail/metrics/activity` | No comparison with a previous window |
| Per-tenant breakdown | Present, `monitoring-tab.tsx:170` | Shows raw UUIDs, no flag rate, no click-through |
| Tenant-specific view | `?tenantId=` works | Admin must type a UUID, `monitoring-tab.tsx:494` |
| Effective posture | Only in the Rules tab, one tenant at a time | Not beside activity. Skipped judge lanes look like ordinary rows |
| Health and performance | Present | Model latency was empty in the live read |
| Drift alerts, required by `docs/architecture/guardrail-model-policy.md:60` | None found | Not built |

Storage needs no change: `GuardrailEvaluation` is already content-free apart from `encryptedWithheldContent`, which this work does not read. Guardrail Prometheus metrics deliberately carry no tenant label (`apps/guardrail/src/guardrail/core/metrics.py:80`), so per-tenant data stays on Postgres.

## Implementation Plan

| Layer | Change |
|---|---|
| Applications | `GuardrailMonitoringService.posture()`: one batched read of tenant policy rows, resolved through the existing availability logic. Same `assertGuardrailPlatformAdmin` gate |
| API | `GET admin/guardrail/metrics/posture`, optional `?tenantId=`, plus the five generated artifacts |
| Console | Tenant picker from the existing tenant list; names in both tables; row click narrows; flag-rate column; posture panel; previous-window deltas from a second `activity` call |

No migration. Tenant names and deltas need no contract change.

**Test list:** one test per AC at the lowest layer. AC-1, 2, 4, 6, 8 in console component tests. AC-3, 5 in the service. AC-9 as a response-shape test. AC-10 in API e2e and `tests/cross-tenant/`.

**Test-impact map (to confirm by grep in Phase 2):** monitoring tests in `apps/admin-console/src/features/guardrail-control/components/__tests__/`, `apps/api/src/modules/guardrail-policy/__tests__/`, and any test that asserts the UUID field label.

**Gates:** stage 3 plus API e2e, the generated artifacts, and the UI checks in `13-nextjs-apps.md` (both themes, axe).

## Alignment with TASK-1161 (peer review, 2026-11-06)

- AC-3 and AC-4 read check state through the same availability resolver as TASK-1161 AC-17, with the same "off, not protecting" wording. Whichever lands second reuses the first one's read.
- AC-7 also covers model selection changes from TASK-1161 apply, which go through routing rows. Phase 2 checks both sources.
- Both tickets add API routes and generated artifacts and touch `guardrail-control`. Merge one after the other and regenerate after each.
- Any baseline starts after 2026-11-06 07:09 UTC, when `jailbreak_detection` moved to warn.

**Known display effect:** since `jailbreak_detection` moved to warn, a flagged authored prompt shows as warn in monitoring, but approval shows no injection advisory, because warn reads as `allow` on the prompt screen contract. The overview should label `governed_prompt` activity separately so this is not misread.

## Open Questions

1. **Where does it live?** Recommended: upgrade the Monitoring tab. A separate page would duplicate its data and queries.
2. **Drift alerts now or later?** Recommended: later, as a separate ticket. Deltas ship first, and alert thresholds must be configuration, so real baselines are needed. `jailbreak_detection` moved from block to warn today, which changes the baseline.
3. **Policy-change markers (AC-7).** To check in Phase 2 whether availability edits reach `GuardrailPolicyRevision`. If they do not, this may need a small write-path change, which is why it is flagged.

## Implementation Summary

Built test-first on `agent/task-1163-guardrail-monitoring`. No migration, no write path changed.

| AC | State | Test |
|---|---|---|
| AC-1 per-tenant table | Built | `monitoring-tab.task1163.test.tsx` "names tenants, carries the flag rate, and sorts by block count" |
| AC-2 picker, row click | Built | same file, "narrowing to a tenant (AC-2)" |
| AC-3 posture panel | Built | `guardrail-monitoring.posture.task1163.test.ts` "posture — checks"; console "tenant view: state, action…" |
| AC-4 off wording | Built | console "platform view…", "tenant view…"; `GUARDRAIL_CHECK_OFF_LABEL` in `guardrail-control-logic.ts` |
| AC-5 posture summary | Built | service "posture — platform summary (AC-5)"; console "platform view…" |
| AC-6 previous window | Built | console "change against the previous window (AC-6)"; `guardrail-control-logic.task1163.test.ts` |
| AC-7 policy-change markers | **Not built** | See below |
| AC-8 drill-down names | Built | console "drill-down (AC-8)" |
| AC-9 content-free | Built | service "posture — content-free (AC-9)" |
| AC-10 refusal | Built | service "posture — the gate (AC-10)"; controller test; e2e spec (not run) |

**Posture read.** `GET admin/guardrail/metrics/posture` lives in `GuardrailMonitoringService.posture()`, with the pure work in `guardrail-posture.ts`. State comes from `effectiveGuardrailPolicy`, so there is no second resolution. It makes two queries however many tenants exist: active tenants, and every enabled policy row. The read runs with no tenant in CLS, as `FeatureAvailabilityService` does, because the gate admits the SYSTEM context and the tenant-scope extension would otherwise return the SYSTEM row alone. A tenant with no row counts as following SYSTEM in `checksOff`. The constructor gained two repositories after `evaluationRows`.

**AC-7 finding (code reading; the dev database could not be reached from this session, so the 2026-11-06 SYSTEM edit was not inspected).**

| Change | Reaches `GuardrailPolicyRevision`? | Existing read | Who / when / which check |
|---|---|---|---|
| Policy keys, judge meta | Yes (`guardrail-policy.service.ts`, `commit`) | `GET …/policy-keys/:key/revisions`, one key on one model row at a time | Yes, but no window read across keys |
| Availability, platform plane (`putForTenant`) | No | `GET admin/audit-logs?resourceType=TenantGuardrailPolicy` | Who and when. `data.policies` is the whole row after the write and `previousData` is unset, so which check is not stated |
| Availability, tenant plane | No | The same audit read | All three: `data.changed` lists the paths |
| Routing, including judge-lane selection | No | `GET admin/audit-logs?resourceType=AiRoutingPolicy` | Who, when and `taskKey`, not resolved to a check |

Missing: the platform plane records no changed-check list, and that is the plane the 2026-11-06 edit used. Diffing consecutive audit rows would fail for the first edit in a window. The fix is one write-path line, `changed` on the platform audit event, and it needs an owner decision.

**`governed_prompt`.** `activity` has no per-caller breakdown, so totals and panels cannot separate it without widening the contract. Drill-down rows carry `caller`, so those rows show an "Authored prompt" badge, and a note says a warn there adds no advisory at approval. The Activity section says authored prompt screens count in its totals.

**Known limits.**

- The picker and names cover the first 200 tenants of `GET admin/tenants`; later ones show a short id.
- `activity.perTenant` is capped at 50 by evaluations, so past 50 tenants the block sort sees only those.
- The `skipped` verdict in Per-check results stays raw, because it has reasons other than a check being off.

**Also changed.** The drill-down now resets its cursor when the window or tenant changes, since a row click made a stale keyset cursor easy to hit.

**Files.**

- Applications: `services/guardrail-policy/guardrail-monitoring.service.ts`, `guardrail-posture.ts` (new), `dto/guardrail-metrics.dto.ts`, tests.
- API: `modules/guardrail-policy/guardrail-metrics.controller.ts`, its test, `tests/e2e/task-1163-guardrail-posture-cross-tenant.spec.ts` (new).
- Console: `features/guardrail-control/api/{types,keys,client,hooks}.ts`, `components/monitoring-tab.tsx`, `monitoring-posture.tsx` (new), `monitoring-tenant-picker.tsx` (new), `guardrail-control-logic.ts`, tests.

**Test impact.** `guardrail-control-screen.task1050.test.tsx`: the flag rate now also appears in the per-tenant table, so the KPI is read by its card label, and the stub answers posture and tenants. `guardrail-monitoring.service.task1050.test.ts` and `guardrail-policy.controller.task1050.test.ts`: constructor arity. "Tenant id" had no test or doc reference.

**Gate evidence (stage 2).**

```
RED  service     Tests 17 failed   TypeError: service.posture is not a function
RED  controller  Failed Tests 4    TypeError (no posture handler)
RED  console     Tests 17 failed; logic Tests 14 failed
GREEN guardrail-policy + guardrail-availability + API guardrail modules: Test Files 18 passed, Tests 338 passed
GREEN console related:  Test Files 4 passed, Tests 70 passed
typecheck: @arcaai/applications, @arcaai/api, @arcaai/admin-console clean
lint: applications 0 errors, api 0 errors, admin-console clean at --max-warnings 0
```

`vitest related` from the repo root answered "No affected test files found" for these files, with relative and absolute paths. The directory suites above replace it, and they hold every test that names the changed symbols.

**Not run.**

- The five generated artifacts were not regenerated (lane rule). Run `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`.
- The e2e spec needs a live gateway and the test database.
- The stage 3 UI checks (running app, both themes) were not done. Axe passes in jsdom only.

## Orchestrator verification (2026-11-06)

| Gate | Result |
|---|---|
| Stage 3, `turbo build lint typecheck test` on changed packages and dependents, excluding `@arcaai/ui` | Build, lint, typecheck: pass. Tests failed under 30 parallel tasks, mostly 5 s timeouts |
| Same suites rerun without that load | applications 24,536 passed; API 5,987 passed; console 6,798 passed, 1 failed |
| The 1 console failure, `settings-registry-screen.test.tsx`, alone | 44 of 44 passed. Folder unchanged by this ticket |
| API e2e, full run | 1,732 passed, 6 failed, including 2 in this ticket's spec |
| This ticket's spec after the fix | All passed |
| Generated artifact checks | No drift |
| Running app, worktree console on the test gateway | Posture, picker by keyboard, narrowing to seeded tenant Global: all requests 200, no console errors |
| Themes and axe | Dark and light viewed. Axe covered by component test on both views |

**Bug found by e2e and fixed:** `@IsUUID()` on the metrics queries refused the seeded tenant ids (SYSTEM, Global, ArcaAI), so the picker would have answered 400 for them. This also affected the existing `activity` and `evaluations` routes. The queries now check shape only.

**Other e2e failures, not fixed here:** `agentic-policy`, `task-933-service-account-consultation`, `task-965-lineage-activate`, `tenant-checkpoints`. They still fail when run alone, with a 503 or an upload stuck at `UPLOADING`, and none exercises this ticket's code. Only the gateway was running. They were not run on the base commit, so "not caused by this ticket" comes from reading the diff.

**Not verified:** the populated per-tenant table and monitor-only notice on a running app (test data had no evaluations in the chosen window; both have component tests), and phone width.

**AC-7 is not built.** Availability events hold the whole row with no changed-check list, and routing events hold `taskKey` only, so "which check changed" needs a write-path change, which was out of scope.

**Known limits:** the picker lists 200 tenants, and `perTenant` caps at 50.

## Change History

- 2026-11-06: Ticket and plan written. No code changed. `docs/archive/` could not be read, so the number TASK-1163 needs confirming against it.
- 2026-11-06: Aligned with TASK-1161 after peer review.
- 2026-11-06: Plan approved by the owner. Build started in a worktree.
- 2026-11-06: Built AC-1 to AC-6 and AC-8 to AC-10 test-first. AC-7 left unbuilt, finding recorded above. Generated artifacts, e2e and stage 3 remain.
- 2026-11-06: Review fix. `GuardrailPostureResponse` gained `directions`. A switched-on check whose every direction is off now reads "Monitor only: recorded, not acted on" (`GUARDRAIL_CHECK_MONITOR_ONLY_LABEL`), with a notice naming the direction. "Off, not protecting" still wins for a disabled check.
- 2026-11-06: Verified by the orchestrator. Seeded-tenant validation bug found by e2e and fixed.
- 2026-11-06: Merged to `dev-2.3` locally on the owner's yes, as `61d4bcbc1`. Artifacts regenerated on the merged tree, no drift. After merge: typecheck and lint 22 of 22 tasks; applications 407, API 30, console 78 and vox-node 995 tests passed. Full suites and e2e were not repeated after merge.
