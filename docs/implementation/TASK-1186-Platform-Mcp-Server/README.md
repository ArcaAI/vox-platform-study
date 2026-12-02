# TASK-1186 — Platform MCP server

| | |
| --- | --- |
| **Status** | Completed |
| **Type** | feature |
| **App** | `apps/mcp` (`@arcaai/mcp`), stdio or HTTP port 8870 |

## Requirement Analysis

Agents need a Model Context Protocol server, living under `apps/`, that can call HOPE as either a platform admin or a tenant admin, and that authenticates with either a service account or an API key.

The gateway already decides those boundaries:

- `/api/v1/admin/*` refuses API keys. A service account with `svc:*` scopes is the machine path.
- A platform service account has `superAdmin` and home tenant SYSTEM. A tenant-bound account may act only on its own tenant. A platform account's working tenant is bound at token exchange.
- API keys reach the business plane. Scopes are OR-matched, and a bare `*` is a universal API-key grant. Service accounts have no bare `*` grant, and `svc:admin:*` does not expand outside `svc:admin:`.
- Routes whose permission subject is `all` (`manage:all`) are platform-only, except an OR-mode route that also names a tenant subject.

The server must not invent a second authorization model. It advertises the routes the chosen tier and credential may attempt, then proxies the call. The gateway still enforces abilities, tenancy, and optimistic concurrency.

## Current State Evaluation

`@arcaai/vox-node` already wraps the admin plane for service accounts, and `apps/api/route-manifest.json` records method, path, `svc` scopes, API-key scopes, and permissions for every route. There was no MCP process an agent could connect to. `McpAdminController` stores external MCP server registrations; it is not itself an MCP server.

## Implementation Plan

1. Generate a compact action catalog from the route manifest. Drop public routes, API-excluded routes, and `/stream` routes.
2. Classify each action as `platform` or `tenant`, and as service-account, API-key, or both.
3. Filter that catalog by `HOPE_ACTOR_TIER` and the credential's scopes, using the gateway's scope-match rules.
4. Expose three MCP tools: `hope_whoami`, `hope_list_actions`, `hope_invoke`.
5. Authenticate with `POST /api/v1/auth/service-token` (`X-Service-Account-Token`) or `X-API-Key` plus optional `X-Tenant-Id`. Never send both.
6. Serve stdio by default, and stateless Streamable HTTP when `MCP_TRANSPORT=http`.

## Implementation Summary

`apps/mcp` is a Node 22 ESM app. It registers the three tools on `@modelcontextprotocol/sdk` 1.32.2.

The generated catalog holds **716** actions: **75** platform, **641** tenant; **541** service-account only, **59** API-key only, **116** both. A tenant-admin session bound to the SYSTEM tenant fails at startup and tells the operator to set `HOPE_WORKING_TENANT_ID`.

`hope_invoke` fills path parameters, sends `If-Match` when the route requires it, and returns the gateway status in the tool result. A 401 on a service-account call exchanges a new token and retries once. Response bodies are capped at 64,000 characters. Secrets are not written to logs or tool results.

Streams stay out of the catalog. Controllers the gateway marks machine-closed (no `svc:*` scope, or `@ForbidServiceAccount()`) stay out as well.

### Files

| Path | Role |
| --- | --- |
| `apps/mcp/src/index.ts` | Process entry |
| `apps/mcp/src/server.ts` | MCP tools |
| `apps/mcp/src/http.ts` | Streamable HTTP on 8870 |
| `apps/mcp/src/config.ts` | Env: tier, credential, transport |
| `apps/mcp/src/runtime.ts` | Session, list, invoke |
| `apps/mcp/src/hope/client.ts` | Token exchange and gateway fetch |
| `apps/mcp/src/catalog/*` | Manifest → actions, scope match, tier filter |
| `apps/mcp/src/catalog/actions.ts` | Generated catalog |
| `apps/mcp/README.md` | How to run it |
| `turbo.json` | `HOPE_ACTOR_TIER`, `HOPE_AUTH_MODE`, `HOPE_API_KEY_SCOPES`, `HOPE_TENANT_ID`, `HOPE_WORKING_TENANT_ID`, `MCP_HOST`, `MCP_PORT`, `MCP_TRANSPORT` |

Root scripts: `pnpm mcp:dev`, `mcp:start`, `mcp:build`, `mcp:test`, `mcp:lint`, `mcp:typecheck`, `mcp:catalog`, `mcp:catalog:check`.

### Verification

`pnpm --filter @arcaai/mcp test` — 4 files, 24 tests, passed.

`pnpm --filter @arcaai/mcp exec tsc --noEmit` — passed.

`pnpm --filter @arcaai/mcp lint` — passed.

`pnpm --filter @arcaai/mcp build` — passed (`tsc -p tsconfig.build.json`).

`pnpm --filter @arcaai/mcp catalog:check` — catalog matches `route-manifest.json`.

## Change History

| Date | Change |
| --- | --- |
| 2026-11-21 | Added `apps/mcp`. Catalog generated from the route manifest. Service-account and API-key sessions. Platform-admin and tenant-admin action sets. |
