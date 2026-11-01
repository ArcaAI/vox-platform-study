# TASK-1116 — `@Optional()` `Pick<>` constructor params were silently `undefined` in production

**Status:** Review · **Type:** bugfix · **Branch:** `fix/lifecycle-optional-di` (off `dev-2.3`) · **Source:** found 2026-11-01 while verifying TASK-1105 · **Related:** TASK-1105 (same defect on `effectiveSettings`), TASK-1019 (test technique), TASK-1045 (origin), TASK-1104

## Summary
Six `@Optional()` constructor params typed `Pick<SomeClass, …>` had no `@Inject(SomeClass)`. `tsc` emits such a param as `Object`, Nest finds no `Object` provider, and `@Optional()` injects `undefined` with no error.
Effect: since TASK-1045 (2026-10-05, shipped on `dev-2.2`) the lifecycle REST verbs never sent STT control commands (pause / resume / finalize), close never wrote its `SESSION_CLOSED_*` WORM audit row, and a re-finalisation never composed a note plan. Since TASK-1104 (2026-11-01, `dev-2.3` only) the notification producer switch and the retention window ignored tenant settings, and retention sent no live `expired` frame.
Fixed with `@Inject(<class>)` on all six, test-first, plus a sweep showing no other instance in `packages/applications` or `apps/api`. The ticket number is provisional until the owner confirms it.
Next step: owner review; run the audit-gap query below against the dev cluster DB.

## Requirement Analysis
| # | Acceptance criterion |
|---|---|
| AC-1 | Each affected param, compiled with the metadata `tsc` emits, resolves through a real Nest testing module to the provided instance instead of `undefined`. The test fails before the fix. |
| AC-2 | `packages/applications` and `apps/api` hold no other constructor param that emits `Object` without an explicit `@Inject` token and is resolved by Nest. |
| AC-3 | Impact (what was missing, since when, on which branch) is written down. |

## Current State Evaluation

### Mechanism
Nest resolves a constructor param by its `@Inject(token)`, or else by the `design:paramtypes` entry `tsc` emits. A `Pick<>`, `Partial<>`, an interface or a type alias emits `Object`. Without `@Optional()`, Nest refuses to boot ("can't resolve dependencies"), so the mistake shows up at once. With `@Optional()` it injects `undefined`, and the code's "unwired ⇒ …" fallback runs in production. The unit tests build these services BY POSITION and never go through DI, so none of them caught it.

Evidence before the fix (`ts.transpileModule` with `emitDecoratorMetadata`, the same emit as the `tsc` build) for `ConsultationLifecycleService`: params 10 (`audioBridge`) and 15 (`harnessAudit`) carried only `__param(n, Optional())`, and their `design:paramtypes` entry was `Object`. After the fix, `dist/.../consultation-lifecycle.service.js:938-949` carries `__param(10, Inject(StreamingAudioBridgeService))` and `__param(15, Inject(HarnessAuditService))`.

### Affected params (all fixed)
| File | Param | Provider | Since |
|---|---|---|---|
| `packages/applications/src/services/consultation/lifecycle/consultation-lifecycle.service.ts` | `audioBridge` | `StreamingAudioBridgeService` (via `StreamingSessionServiceModule`, already imported) | 192281fcc, 2026-10-05 |
| same | `harnessAudit` | `HarnessAuditService` (via `HarnessAuditServiceModule`, already imported) | 80749f3eb, 2026-10-05 |
| `…/consultation/workflow-dispatch/encounter-refinalize.service.ts` | `composer` | `HarnessInternalService` (same module) | f5dce8002, 2026-10-06 |
| `…/notification/producers/consultation-note.notifier.ts` | `settings` | `TenantSettingsService` (via `EffectiveSettingsModule`) | e6db06186, 2026-11-01 |
| `…/notification/retention/notification-retention.service.ts` | `settings` | `TenantSettingsService` | e6db06186, 2026-11-01 |
| same | `fanout` | `NotificationFanoutPublisher` (same module) | d1788cd2a, 2026-11-01 |

No module imports had to change: every provider was already reachable from the consuming module. There is no DI cycle: `HarnessInternalService` does not depend on `EncounterRefinalizeService`. `NoteGenerationService` reaches the refinaliser lazily through `ModuleRef`.

### Sweep (AC-2)
A TypeScript-checker scan (scratch script, not committed) listed every constructor param of a decorated class that has no `@Inject*` and whose type does not resolve to a class value. Results after the fix:
- `@Optional()` and emitting `Object`: **0** in `packages/applications`, **0** in `apps/api` (the four extra instances above were found by this sweep).
- Non-optional and emitting `Object`: 9 in applications and 2 in api. None is Nest-resolved: they are options objects and primitives of manually constructed classes (`vault-secrets.provider.ts:144`, `vault-rotation-worker.ts:57`, `in-memory-secrets.provider.ts:20`, `microsoftGraph.integration.ts:35-38`, `event-throttle.service.ts:64`, `base.service.ts:31`, `parse-platform-id.pipe.ts:11`, `scheduled-rotation.processor.ts:68`). If one of them ever were Nest-resolved, Nest would refuse to boot, so they cannot fail silently.

Generic class types (`ClsService<IActiveUserContext>`) emit the class and are fine.

## Impact
| Defect | Effect while broken | Branch / window |
|---|---|---|
| `audioBridge` | `POST consultations/:id/pause`, `start` (resume from PAUSED), `stop` and `close` changed the row but wrote NO `stt:control:<session>` command. STT kept transcribing through a REST pause, and a REST stop or close did not finalize the STT session. Clients that drive capture over the STT socket (`stt-ws.gateway.ts:2444-2487` writes its own control commands) were unaffected. A REST-only driver (for example a vox-node `ConsultationHandle`) was affected, and `stop`'s wait for the final transcript most likely ended `pending`. | `dev-2.2` + `dev-2.3`, from 2026-10-05 |
| `harnessAudit` | No `SESSION_CLOSED_COMPLETE` / `SESSION_CLOSED_INCOMPLETE` row was written for ANY close (manual, approve-close or the timeout-sweep auto-close). The lifecycle service is the only writer of these two actions. This is a compliance gap in the WORM trail. The rows cannot be backfilled honestly as "written at close time" (see Follow-ups). | `dev-2.2` + `dev-2.3`, from 2026-10-05 |
| `composer` | Every re-finalisation after a later stop started the harness-doc run WITHOUT a note plan (the "start without a plan" fallback). Plan-time fail-closed refusals (`PLAN_FAIL_CLOSED_CODES`, and section-regen refusals) never fired. **Behaviour change with this fix:** those refusals now fail the re-finalisation as designed. | `dev-2.2` + `dev-2.3`, from 2026-10-06 |
| notifier `settings` | `notifications.consultationNote.enabled` always read its code default; a tenant opt-out was ignored. | `dev-2.3` only, 2026-11-01 (not released) |
| retention `settings` / `fanout` | The inbox retention window always used the code default, and swept rows sent no live `expired` frame. | `dev-2.3` only, 2026-11-01 (not released) |

**Live evidence (dev cluster, Loki, 2026-11-01).** The `ConsultationTimeoutSweepService` logs `Auto-close sweep completed` with a `closed` count. Summed over the last 27 days, `sum(sum_over_time({app="hope-api"} |= "Auto-close sweep completed" | json | unwrap closed [27d]))` gives **279 auto-closes**, all from 2026-10-05 on. Every one of them went through `lifecycle.close(id, { auto: true })` (`timeout-sweep/consultation-timeout-sweep.service.ts:266`), so **none of the 279 has a `SESSION_CLOSED_INCOMPLETE` WORM row**. The sweep's stale-recording `pause` (`:220`) did not reach STT either. Manual closes and REST pause/stop calls cannot be counted from logs, because the gateway writes no per-request access log. A direct row count was not possible: the dev cluster's Postgres is not reachable from this machine (no kube context for it, the postgres MCP is down, and Grafana has no SQL datasource). Run this query against the cluster DB for the exact number, manual closes included:

```sql
SELECT count(*) FILTER (WHERE h.id IS NULL) AS closes_without_worm_row, count(*) AS closes
FROM core."Consultation" c
LEFT JOIN core."HarnessAuditEvent" h
  ON h."consultationId" = c.id AND h.action IN ('SESSION_CLOSED_COMPLETE','SESSION_CLOSED_INCOMPLETE')
WHERE c.status IN ('CLOSED_COMPLETE','CLOSED_INCOMPLETE') AND c."updatedAt" >= '2026-10-05';
```

## Implementation Plan
1. RED: a DI test that rebuilds the emitted `design:paramtypes` and compiles a real Nest testing module (TASK-1019 / TASK-1105 technique).
2. GREEN: `@Inject(<class>)` on each param.
3. Sweep the two packages; fix or list every instance.

## Implementation Summary
- Tests (new):
  - `packages/applications/src/services/consultation/lifecycle/__tests__/consultation-lifecycle.di.task1116.test.ts` — through Nest DI, a pause control command reaches `StreamingAudioBridgeService.writeControlCommand`, and a close appends `SESSION_CLOSED_COMPLETE` through `HarnessAuditService.append`.
  - `packages/applications/src/services/__tests__/optional-pick-injection.di.task1116.test.ts` — the other four params are the provided instance, not `undefined`. It is generic: it stubs every token Nest asks for, so a new required dependency does not break it.
- Source: `@Inject(<class>)` added to the six params listed above. No module, schema or API change.

### Evidence (2026-11-01)
- RED before the fix: lifecycle test `2 failed` (`Number of calls: 0` on both mocks); generic test `4 failed` (`expected undefined to be { stub: true }`).
- GREEN after the fix: `Tests 6 passed (6)`.
- `vitest related --run` on the 4 changed sources: `Test Files 932 passed (932)`, `Tests 12121 passed (12121)`.
- `pnpm --filter @arcaai/applications typecheck`: exit 0. `eslint` on the changed sources: 0 errors.
- `pnpm --filter @arcaai/applications build`: exit 0; `dist` carries the new `__param(n, Inject(...))` lines.

## Follow-ups (owner decisions)
- **WORM gap since 2026-10-05.** Run the query above. If rows are missing, decide whether to record a late, clearly labelled compensating audit entry per affected close. The WORM table is append-only, so a row back-dated to the close time is not an option.
- **Guard against recurrence.** A lint rule or boot audit could flag an `@Optional()` param whose emitted type is `Object` and that carries no `@Inject` token. This was hit three times (TASK-1045, TASK-1104, TASK-1105).

## Change History
| Date | Change |
|---|---|
| 2026-11-01 | Ticket opened, fix + tests + sweep + impact assessment. |
| 2026-11-01 | Merged into `dev-2.3` (6f5cabf39). Post-merge gates: typecheck, lint and build exit 0; `vitest related` 932 files / 12,121 tests passed. Live impact from Loki: 279 auto-closes without a WORM row since 2026-10-05. The e2e is NOT yet run against a gateway that carries the fix; it is covered by the coordinator's combined dev-2.3 e2e round. No spec asserts on the WORM row, so after that run check the test DB: every `CLOSED_*` consultation the specs created should have a `SESSION_CLOSED_*` row in `core."HarnessAuditEvent"`. |
- 2026-11-01 — Orchestrator-verified on dev-2.3 @ f9aa6ce53 (pushed): the combined e2e on a gateway restarted from this tree passed 1,647 (3 environment failures: task-933, plus agentic-policy C and workflow-run live audio, both 503 with no harness/text worker). WORM check, read-only on the test DB, limited to consultations created this run: 0 of 11 CLOSED_* consultations lacked a SESSION_CLOSED_* row. The 27 missing rows outside that window came from earlier runs on the pre-fix code, which independently confirms the defect.
