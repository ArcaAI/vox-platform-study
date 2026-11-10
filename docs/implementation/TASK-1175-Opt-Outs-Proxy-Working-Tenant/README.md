# TASK-1175: Console proxy drops the working tenant on admin/ai-models/opt-outs

| Field | Value |
|---|---|
| Status | In Progress — owner approved 2026-11-10 |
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

## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Ticket opened after reproduction; root cause recorded. |
