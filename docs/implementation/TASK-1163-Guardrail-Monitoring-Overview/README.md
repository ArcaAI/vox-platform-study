# TASK-1163: Guardrail monitoring overview

| Field | Value |
|---|---|
| Status | In Progress |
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

## Change History

- 2026-11-06: Ticket and plan written. No code changed. `docs/archive/` could not be read, so the number TASK-1163 needs confirming against it.
- 2026-11-06: Aligned with TASK-1161 after peer review.
- 2026-11-06: Plan approved by the owner. Build started in a worktree.
