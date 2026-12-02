# TASK-1175: Console proxy drops the working tenant on admin/ai-models/opt-outs

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | bugfix |
| Tier | Trivial |
| Base branch | `dev-2.3` |
| Parent | TASK-1166 (opt-outs route), seen in the TASK-1168 live check |
| Ticket number | Confirmed by the owner 2026-11-10 (TASK-1174 was already taken) |

## Summary

A platform admin with a working tenant gets `GET admin/ai-models/opt-outs` → 400 `OPT_OUT_TENANT_REQUIRED` on Models. It reproduced on a clean dev DB on 2026-11-10.
Root cause: the console proxy (`apps/admin-console/src/server/hope-proxy.ts:37-55`) treats every `admin/ai-models/*` path as platform-wide and never forwards `x-tenant-id`. Only `admin/ai-models/catalogue` is excepted, and the opt-outs route added by TASK-1166 was never added to `TENANT_SCOPED_EXCEPTIONS`.
Fix: add `['admin', 'ai-models', 'opt-outs']` to `TENANT_SCOPED_EXCEPTIONS`, with a proxy test.

## Acceptance

- **AC-1** Given an elevated session with a working tenant, when the console proxies `admin/ai-models/opt-outs` (GET or PUT), then it sends `x-tenant-id` = the working tenant.
- **AC-2** Given the same session, `admin/ai-models` and the other `admin/ai-models/*` platform routes still go without `x-tenant-id`.

## Implementation Summary

Merged into `dev-2.3` as `b86da558c` (lane commit 4bc5b55e4).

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
| 2026-11-10 | Ticket opened after reproduction; root cause recorded. |
