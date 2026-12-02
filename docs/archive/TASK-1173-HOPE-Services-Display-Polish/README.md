# TASK-1173: HOPE services — display polish

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | bugfix |
| Tier | Standard |
| Base branch | `dev-2.3` |
| Parent | TASK-1170 live check |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

Fixes from the TASK-1170 live check of Providers › HOPE services:
- the BuildInfoReader fallback `0.0.0-unknown.unknown` is shown as a version;
- "Reached through" shows the connection slug instead of its name;
- the STT worker is Healthy whenever its heartbeat is live.

Status: planned (Phases 1–3 below, one gate). Next step: owner approval, then one `hope-lane` (sonnet).

## Owner Decisions

| # | Decision |
|---|---|
| OD-1 | (2026-11-10) The STT worker follows the same rule as the STT service: DEGRADED when its heartbeat is live but a model it serves is not ready. |
| OD-2 | (2026-11-10, OQ-2) The gateway names "Reached through": the connection's name, else the provider-type label (e.g. "HOPE vLLM"), else the slug. No DTO or contract change, no artifact regeneration. |
| OD-3 | (2026-11-10) OQ-1 and OQ-3 taken as recommended: map `0.0.0-unknown.unknown` to null in the gateway, and reuse the STT not-ready set for the worker. |

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 1–3 plan | 2026-11-10 | Tap Huynh (owner), in chat | Approve, with OD-2 instead of the nullable-name contract change. |

## Requirement Analysis

Source: hub item `hope-services-display-polish`. Classification: bugfix, Standard, with one watch item (OQ-2 may touch a response DTO).

### Acceptance criteria
1. Given a service's heartbeat reports version `0.0.0-unknown.unknown`, When Providers › HOPE services loads, Then `version` is `null` and the list cell and detail header show "Not reported".
2. Given a real version (`1.4.0`, `0.0.0-dev-2-3.ab12cd34`), When loaded, Then it is shown unchanged.
3. Given the STT batch worker's newest live version is the fallback, When loaded, Then the worker row also shows "Not reported".
4. Given the connection a service is reached through has a `name`, When loaded, Then "Reached through" (list cell, detail card and button) shows that name, not the slug.
5. Given the connection has no `name` (the seeded `stt`/`vllm` SYSTEM row), When loaded, Then a readable provider label is shown (OQ-2), never the raw slug unless nothing else is known.
6. Given the STT worker has a live heartbeat and at least one model it serves is not ready, When loaded, Then status is DEGRADED with "N of M models it serves are not ready." (OD-1, same rule as STT).
7. Given the worker heartbeat is live and all its models are ready, Then HEALTHY; no live heartbeat, UNREACHABLE; not checked, NOT_CHECKED (unchanged).

### Out of scope
- Changing what Python services emit (the fallback stays; `hope_env.BuildInfoReader` is untouched).
- Seeding or renaming connection rows in existing databases.
- TASK-1171 files.

### Open questions (recommended answer first)
- OQ-1 Where to map the fallback version to null? Recommend the gateway: the fallback `0.0.0-unknown.unknown` is produced by `format_untagged_version("unknown", "")` in `packages/py-env/src/hope_env/build_info.py:64-76` and surfaced by every Python `/health` (stt, text, nlp, guardrail, tts, harness) and the STT worker's Redis heartbeat (`read_build_version`). One mapping where versions enter the snapshot covers HTTP services and the worker, keeps all consumers (SDK, portal) honest, and leaves the console dumb. Match the exact string only (not `*.unknown`), so a real branch with an unknown SHA is still shown.
- OQ-2 "Reached through" fallback when `name` is null? The seed row has no name (`17-ai-provider-connection.ts:580-592`), and the gateway maps `name: via.name ?? via.slug`, which is why the slug shows. Recommend: the gateway returns `name: via.name ?? null` (DTO field becomes nullable, additive for readers, regenerate OpenAPI/portal/vox-node) and the console shows `name ?? providerTypeLabelOf(...)` falling back to the slug. This is a public response-shape change (risk flag); if the owner prefers zero contract change, the alternative is console-only: when `name === slug`, look the label up from the provider catalogue by slug. Needs the owner's pick.
- OQ-3 Treat `NOT_READY` models of the worker with the same set as STT? Recommend yes: reuse the existing `NOT_READY` set and message verbatim (OD-1).

## Current State Evaluation

| Fact | Where |
|---|---|
| Version taken as-is from heartbeat entry or worker snapshot | `packages/applications/src/services/ai-readiness/hope-services.service.ts:99` |
| HTTP service version parsed from uptime heartbeats | `packages/applications/src/services/ai-readiness/inference-readiness.service.ts:491-493` |
| Worker version = newest among live instances | `packages/applications/src/services/ai-readiness/stt-batch.reader.ts:51-59,95-96` |
| `name: via.name ?? via.slug` | `hope-services.service.ts:102` |
| DTO `name!: string` | `packages/applications/src/services/ai-readiness/dto/hope-services.response.ts:16-20` |
| Worker status ignores models: live heartbeat gives HEALTHY | `hope-services.service.ts:117-123`; STT rule in `status()` at 125-135 |
| Worker models = self-hosted ASR models (`'stt-worker'` filter) | `hope-services.service.ts:33` |
| Console list cell prints `reachedThrough.name`; detail card, button and Provider row likewise | `apps/admin-console/src/features/ai-providers/components/platform/hope-services-section.tsx:26-36`; `.../detail/hope-service-detail.tsx:183-194` |
| Console already renders `version ?? Not reported` | `hope-services-section.tsx:104`, `hope-service-detail.tsx:66,131` |
| vllm SYSTEM row has `slug: 'vllm'`, no `name` | `packages/database/src/prisma/db_main/seed/17-ai-provider-connection.ts:580-592`, pinned in `seed/__tests__/task-1021-vllm-seed.test.ts:308` |

## Implementation Plan

Gateway-first (applications package), then console.
1. In `hope-services.service.ts` add `UNREPORTED_VERSION = '0.0.0-unknown.unknown'` and `normaliseVersion(v)` returning `null` for it (and empty); apply at line 99 for both branches (covers AC1-3 in one place).
2. `workerStatus(snapshot, models)`: after the healthy check, apply the same not-ready count as `status()` (extract the shared piece into a small private helper; do not duplicate) so DEGRADED applies (AC6-7). Keep `NOT_CHECKED`/`UNREACHABLE` paths.
3. Name fallback per OQ-2 (recommended: nullable `name` in `HopeServiceConnectionResponse`, gateway passes `via.name ?? null`).
4. Console: use the name (or label fallback) in `ReachedCell`, the "Open ..." button and the Provider row; no change for version (already null-aware).
5. If the DTO changed: regenerate OpenAPI, portal and vox-node admin schema (`packages/vox-node/src/resources/admin/schemas.ts`), and update `apps/admin-console/src/features/ai-providers/api/hope-services.ts` types.

### Test list (one RED test per AC)
- Gateway (vitest, `hope-services.service.task1173.test.ts`, new): AC1 (service heartbeat fallback to null), AC2 (real versions kept), AC3 (worker), AC5 (null name per OQ-2 decision), AC6 (worker DEGRADED with a not-ready model), AC7 (HEALTHY/UNREACHABLE/NOT_CHECKED retained).
- Console (vitest RTL): AC4/AC5 in the list cell and detail card; AC1 renders "Not reported" for `version: null` (extend existing).

### Test-impact map
| Existing test | Impact |
|---|---|
| `ai-readiness/__tests__/hope-services.service.task1168.test.ts` (line 172 expects `name: 'vLLM'`; worker-HEALTHY expectations; fixtures with versions) | Update only if the worker fixture now has not-ready models or the DTO name changes; verify by grep for `stt-worker`/`HEALTHY`. |
| `ai-readiness/__tests__/hope-services.service.task1170.test.ts` (versions, worker heartbeat) | Check for `0.0.0-unknown` fixtures and worker status expectations; update with a stated reason. |
| `ai-readiness/__tests__/inference-readiness.versions.task1170.test.ts`, `stt-batch.reader.task1170.test.ts` | Untouched (mapping is in the hope-services layer); run. |
| `admin-console/.../platform/__tests__/hope-services-group.task1168/1170.test.tsx`, `detail/__tests__/hope-service-detail.task1168.test.tsx` | Update if `name` becomes nullable or label fallback changes copy. |
| Contract/OpenAPI snapshots, `packages/vox-node` admin tests | Only if the DTO changes (OQ-2 recommended path). |

### Files to edit
- `packages/applications/src/services/ai-readiness/hope-services.service.ts`
- `packages/applications/src/services/ai-readiness/__tests__/hope-services.service.task1173.test.ts` (new)
- `packages/applications/src/services/ai-readiness/__tests__/hope-services.service.task1168.test.ts` and `...task1170.test.ts` (only if impacted)
- If OQ-2 recommended: `packages/applications/src/services/ai-readiness/dto/hope-services.response.ts`, `packages/vox-node/src/resources/admin/schemas.ts`, generated OpenAPI/portal artifacts, `apps/admin-console/src/features/ai-providers/api/hope-services.ts`
- `apps/admin-console/src/features/ai-providers/components/platform/hope-services-section.tsx`
- `apps/admin-console/src/features/ai-providers/components/detail/hope-service-detail.tsx`
- Console tests: `.../platform/__tests__/hope-services-group.task1173.test.tsx` (new), `.../detail/__tests__/hope-service-detail.task1173.test.tsx` (new)
- `docs/implementation/TASK-1173-HOPE-Services-Display-Polish/README.md`
No Python, STT or `apps/api` source change; no overlap with TASK-1171 paths (it touches STT dispatch callers in `packages/applications`/`apps/api`, not `ai-readiness/`).

### Gates
- ①/②: `vitest` of the new/changed files; `vitest related` over the changed files in `packages/applications` and `apps/admin-console`; typecheck + lint of both packages.
- ③ (orchestrator, once): turbo `build lint typecheck test` filtered to changed packages. If the DTO changes: the five generated artifacts and checks (`api:openapi`, `api:openapi:check`, portal, vox-node admin). Console quality gate (`13-nextjs-apps.md`): runtime check of Providers › HOPE services, both themes, axe.
- `packages/ui` suite is not run (owner scope exclusion).

## Implementation Summary

Merged into `dev-2.3` as `dc4883226` (lane commit ffc881e99). Provider labels live in the new `ai-readiness/hope-services.labels.ts`.

### Gate ③ evidence (once, after TASK-1171 … TASK-1175 all merged into `dev-2.3`)

- `pnpm turbo run build lint typecheck test --filter='...[578a19e64]' --filter='!@arcaai/ui' --concurrency=2 --continue`: 26/27.
  - The one failure was `@arcaai/api#typecheck`, in the TASK-1171 B-TS agent-controller test that lane could not run: an untyped mock. Fixed in `ae9c613c6`. Re-check: `pnpm --filter @arcaai/api typecheck` exits 0, and the test passes 2/2.
- `pnpm stt:test`: 4918 passed, 55 skipped.
- No API route or DTO changed, so no artifacts to regenerate and no e2e (TASK-1171 plan §stage ③).
- Live check on a reduced `stack:dev` (api, stt, stt-worker, nlp, guardrail, admin; no LM Studio model loaded):
  - TASK-1173: HOPE services show version `null` for the local fallback, "Reached through" reads `HOPE vLLM`, and the STT worker is DEGRADED by the STT rule.
  - TASK-1175: platform admin with Global as working tenant, `GET admin/ai-models/opt-outs` → 200 `[]` (was 400).
- Cleanup: dev DB re-seeded, stack and dev infra stopped.
- Rule slips noted:
  - The TASK-1173 lane ran the existing task1168 and task1170 HOPE services tests besides its own (all passed).
  - The TASK-1171 B-PY and S lanes ran only their own files.


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Closed by the owner (Tap Huynh). |
| 2026-11-10 | Merged, gated once, live check; databases reset. Status Review. |
| 2026-11-10 | Plan approved by the owner; lanes started. |
| 2026-11-10 | Ticket opened, number confirmed by the owner. OD-1 recorded. |
| 2026-11-10 | Phases 1–3 plan written; awaiting owner approval. |
