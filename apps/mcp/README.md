# @arcaai/mcp

Purpose: MCP server an agent uses to call the HOPE gateway. It speaks MCP on stdio, or Streamable HTTP.

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Port & entry point

| | |
|---|---|
| Port | `8870` (`MCP_PORT`, only with `MCP_TRANSPORT=http`; default transport is stdio). |
| Entry | `src/index.ts` (`pnpm mcp:dev` / `pnpm mcp:start` after `pnpm mcp:build`) |
| Dependencies | `apps/api` only (`HOPE_API_BASE_URL`, default gateway `:8868`); no DB or Vault access |

## API surface

The tool list is the gateway's own route catalog (`apps/api/route-manifest.json`), filtered by two choices:

| Choice | Values | What the agent can attempt |
| --- | --- | --- |
| Actor | `platform-admin` | Platform-only routes (`manage:all`) and tenant routes |
| Actor | `tenant-admin` | Tenant routes only. A session that is still bound to the SYSTEM tenant is refused |
| Credential | `service-account` | Routes that declare `svc:*` scopes, including `/api/v1/admin`. This is the machine path to administration |
| Credential | `api-key` | Routes that accept an API key. The admin plane refuses API keys, so a key never sees those actions |

The gateway stays the authority. A listed action can still return 403 when the account's abilities, tenant allow-list, or the key's bound user do not allow it.

Four tools cover the catalog (`src/catalog/actions.ts`, generated from the route manifest; the default deny list below hides some at runtime):

- `hope_whoami` — tier, credential, tenant, scopes, read-only flag, and how many actions are callable
- `hope_list_actions` — page through the actions this session may call
- `hope_read` — call one GET action by id (`readOnlyHint: true`)
- `hope_write` — call one POST / PUT / PATCH / DELETE action by id (`destructiveHint: true`, `idempotentHint: false`). Not registered in read-only mode

SSE and WebSocket streams are not in the catalog. A JSON tool result cannot carry those sockets.

## Run (dev / test / lint)

Service account, platform admin, stdio (the usual Cursor / Claude desktop shape):

```bash
HOPE_API_BASE_URL=http://127.0.0.1:8868 \
HOPE_AUTH_MODE=service-account \
HOPE_ACTOR_TIER=platform-admin \
HOPE_SVC_CLIENT_ID=hope_svc_... \
HOPE_SVC_CLIENT_SECRET=... \
pnpm mcp:dev
```

Tenant admin on one customer tenant. A platform account must name the tenant; it is bound when the secret is exchanged, not per call:

```bash
HOPE_AUTH_MODE=service-account \
HOPE_ACTOR_TIER=tenant-admin \
HOPE_SVC_CLIENT_ID=hope_svc_... \
HOPE_SVC_CLIENT_SECRET=... \
HOPE_WORKING_TENANT_ID=<tenant-uuid> \
pnpm mcp:dev
```

API key. `HOPE_API_KEY_SCOPES` must be the scopes printed when the key was issued. The key is opaque, so the server cannot read them back. The gateway still checks the real key and the user it is bound to.

```bash
HOPE_AUTH_MODE=api-key \
HOPE_ACTOR_TIER=tenant-admin \
HOPE_API_KEY=... \
HOPE_API_KEY_SCOPES=consultation:session:write,stt:transcription:write \
pnpm mcp:dev
```

Set `MCP_TRANSPORT=http` to listen on `http://127.0.0.1:8870/mcp` (`MCP_HOST`, `MCP_PORT`). `GET /health` returns `{"status":"ok"}` without auth.

## Configuration (bootstrap env only)

| Variable | Default | Effect |
| --- | --- | --- |
| `MCP_HTTP_TOKEN` | none | Required when `MCP_TRANSPORT=http` (at least 32 characters). Every `/mcp` request must send `Authorization: Bearer <token>`; anything else gets 401 before the body is read. Compared in constant time |
| `MCP_ALLOWED_HOSTS` | `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` (plus `MCP_HOST:<port>` when it is not a wildcard) | Comma list of accepted `Host` headers (DNS-rebinding protection). Set it when listening on `0.0.0.0` behind a name |
| `MCP_ALLOWED_ORIGINS` | `http://127.0.0.1:<port>`, `http://localhost:<port>`, `http://[::1]:<port>` | Comma list of accepted `Origin` headers, checked when a client sends one |
| `HOPE_MCP_READONLY` | `false` | `true` hides every non-GET action and does not register `hope_write` |
| `HOPE_MCP_ALLOW_ACTIONS` | empty | Action ids taken off the default deny list |
| `HOPE_MCP_DENY_ACTIONS` | empty | Extra action ids to hide. An explicit deny wins over an allow |
| `HOPE_MCP_TIMEOUT_MS` | `30000` | Timeout for each gateway fetch and the token exchange. A cancelled MCP request also aborts its fetch |

These are env vars, not DB config: the process has no DB or Vault access, so env is its only tier (ticket OD-3).

- `HOPE_API_BASE_URL` must be `https://` unless the host is loopback (`localhost`, `127.0.0.0/8`, `::1`; `*.localhost` does not count).
- Request bodies over 1 MiB get 413. Gateway responses are read up to 1 MiB; past that the read stops and the result carries `truncated: true`.
- Path params fill exactly one segment: `.`, `..`, empty values, and values containing `/` or `\` (raw or percent-encoded at any depth) are refused, as are malformed percent-escapes and values still changing after 10 decodes. The resolved URL path must equal the filled template.
- A response field whose name, lower-cased with separators removed, contains `secret`, `token`, `password`, `passwd`, `apikey`, `privatekey`, `signingkey`, `credential`, `authorization` or `rawkey` has its string, object or array value replaced with `"[redacted]"` (so `rawKey`, `secrets`, `credentials`, `x-api-key` are covered). Names ending in `type`, `count`, `scopes`, `prefix`, `expiresAt` or `expiresIn` are kept, as are booleans, numbers and nulls. A non-JSON body or a body cut at the cap is redacted by a tokenizer that blanks a secret field's whole value, then `name=value` pairs. Presigned URL signature params are stripped. PHI is not redacted (a later ticket).
- Default deny list (`DEFAULT_DENY_ACTIONS` in `src/runtime.ts`, every id pinned to the catalog by a test): API-key issuance and rotation, webhook creation and secret rotation, workflow webhook secret issuance, admin password reset, storage access keys, and presigned object URLs. `RESERVED_DENY_ACTIONS` (service-account issuance and rotation, setting reveal) is not in today's catalog and is always denied.
- Service-account tokens are refreshed single-flight. A 401 is retried once, only for a service account, after a forced refresh; an API key is never retried. If the first exchange returns a tenant other than `HOPE_WORKING_TENANT_ID`, a refresh returns a different tenant, or a tenant admin is bound to SYSTEM, the call fails and the session refuses every later call until restart.
- Each gateway call writes one stderr JSON line `{"event":"hope_mcp_call","actionId","method","status","requestId","durationMs"}` with no bodies, params or credentials. The tool result carries the same `requestId`, also sent as `X-Request-Id`.
- `HOPE_API_KEY_SCOPES` is trusted as declared. The gateway has no key-introspection route yet (ticket OD-5).

The two credential classes cannot be set together. The gateway rejects a request that presents both, and this process refuses to start if both `HOPE_API_KEY` and `HOPE_SVC_CLIENT_SECRET` are present.

`HOPE_ACTOR_TIER` must match how the credential was issued. A platform service account is the one with `superAdmin` (home tenant SYSTEM). A tenant-bound service account, or an API key of a tenant admin, uses `tenant-admin`. The token response does not include the `superAdmin` flag, so the tier is configuration, and the gateway still enforces it.

## Catalog

`src/catalog/actions.ts` is generated. After the API route manifest changes:

```bash
pnpm mcp:catalog
pnpm mcp:catalog:check
```

## Tests

Vitest in `src/__tests__/` (catalog, client, config, http, runtime, scope, server).

```bash
pnpm mcp:test
pnpm mcp:build
pnpm mcp:lint
pnpm mcp:typecheck
```
