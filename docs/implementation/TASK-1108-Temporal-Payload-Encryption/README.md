# TASK-1108 — Temporal payload encryption codec (Vault transit)

**Status:** Review (app merged on dev-2.3, not pushed; deployment branch ready, not merged)
**Type:** feature (security / PHI at rest)
**Branch:** `dev-2.3`
**Date:** 2026-10-30
**Origin:** TASK-1107 round-2 security review — clinical text stays in Temporal workflow history

## Summary
- Temporal history stores every activity input/result in clear (`pydantic_data_converter`, no codec). The live
  TASK-1107 run showed transcript/note phrases in the inputs/results of five harness activities.
- Plan: a `PayloadCodec` on the harness Temporal client AND worker that encrypts every payload with AES-256-GCM
  under a data key wrapped by a new Vault transit key; legacy plaintext payloads still decode.
- Owner decisions 2026-10-30: OD-1 new `hope-temporal` key; OD-2/3 envelope with cached DEK (15 min / 10k);
  OD-4 codec server IN this ticket (lane L4); OD-5 mandatory when deployed. Next step: plan approval.

## Requirement Analysis
Every payload the harness writes to Temporal (workflow inputs, activity inputs/results, signals, queries, child
workflow inputs, failures' details) is encrypted before it leaves the process, and decrypted only inside the harness
API and worker processes. Temporal server, its database and the UI hold ciphertext only.

## Current State Evaluation (verified 2026-10-30)
| Fact | Where |
|---|---|
| Only Temporal client: harness, `Client.connect(..., data_converter=pydantic_data_converter)` | `apps/harness/src/harness/temporal/client.py:61-64` |
| Worker is built from the client (inherits its converter) | `apps/harness/src/harness/temporal/worker.py:356` |
| No TypeScript Temporal client (gateway → harness over HTTP) | no `@temporalio/*` in any `package.json` |
| `temporalio[opentelemetry]>=1.31.0` | `apps/harness/pyproject.toml:38` |
| Harness has no Vault client / credentials | no `hvac` / `VAULT_ADDR` in `apps/harness` |
| Dev Vault: transit at `transit/`, keys `hope-phi`, `hope-globalsetting`, `hope-checkpoint`; policy `hope-app` | `infrastructure/docker/configs/vault/dev-init.sh:25-197`, `policies/hope-app.hcl` |
| Envelope pattern already evaluated (Transit data key + local AES-256-GCM) | `packages/database/scripts/benchmark-auditlog-envelope-encryption.ts` |
| Claim-check blobs (MinIO) are a separate store; not in scope | `temporal/claim_check.py` |

## Design
1. **Codec** `harness.temporal.payload_codec.VaultTransitEnvelopeCodec(PayloadCodec)`:
   - `encode`: serialize-then-encrypt each `Payload` (whole proto bytes) with AES-256-GCM (random 96-bit nonce,
     AAD = codec version + key id); metadata `encoding=binary/encrypted`, `encryption-key-id=<wrapped DEK id>`,
     `encryption-version=1`.
   - `decode`: decrypt payloads marked `binary/encrypted`; pass every other payload through unchanged (histories
     written before rollout keep replaying).
   - Data key: `transit/datakey/wrapped/<key>` → plaintext DEK + wrapped DEK; DEK cached in memory for a bounded
     time / payload count (settings below), rotated on expiry; unwrapping on decode via `transit/decrypt/<key>`,
     cached by wrapped-key id (LRU, bounded). Plaintext DEKs never logged, never persisted.
   - Failure: Vault unreachable / decrypt error ⇒ raise (the workflow task or activity fails and Temporal retries);
     never fall back to plaintext on encode.
2. **Wiring**: `dataclasses.replace(pydantic_data_converter, payload_codec=codec)` in `client.py`; the worker uses
   the same client, so both sides share it. Scripts that open their own client (`scripts/task687_live_proof.py`)
   use the factory.
3. **Vault access for the harness**: a small async transit client (httpx; AppRole login with token renewal), env
   bootstrap only (`VAULT_ADDR`, AppRole role/secret id — the 09 bootstrap floor); the key name and cache bounds are
   `global-kv`/settings-registry tuning, not env.
4. **Temporal UI codec server (OD-4, in scope)**: Temporal's Codec Server protocol (`POST /decode`, `POST /encode`,
   JSON `{payloads:[…]}`) served by the harness API under `/api/v1/codec/*`, using the same codec. The UI calls it
   FROM THE BROWSER, so it is a PHI-decrypting endpoint exposed to users and needs its own controls:
   - **AuthN**: the Temporal UI forwards its OIDC access token (`TEMPORAL_CODEC_PASS_ACCESS_TOKEN=true`); the codec
     server verifies it (issuer, audience, expiry, signature via JWKS). No token ⇒ 401. Without UI auth (local dev)
     the codec server is DISABLED unless an explicit dev-only flag is set.
   - **AuthZ**: platform-admin only (role claim mapped in settings); everyone else 403. Tenant scoping is not
     possible per payload at the codec layer, so the role must be platform-wide (documented as an AUTH-NOTE-style
     exception).
   - **CORS**: allow-list exactly the Temporal UI origin(s) (settings), credentials allowed, no wildcard.
   - **Audit**: every decode writes an audit event (who, workflow id, payload count — never content) through the
     gateway's internal audit route; rate-limited.
   - **Encode** is allowed only for the same principals (the UI encodes signal/query input).
5. **Not covered**: search attributes and memo are not passed through a payload codec — keep them PHI-free
   (audit them in this ticket); workflow ids are consultation ids (not PHI).

## Owner decisions needed
| Id | Question | Recommendation |
|---|---|---|
| OD-1 | Transit key: new dedicated `hope-temporal` key, or reuse `hope-phi`? | **New `hope-temporal`**: the harness AppRole gets only datakey/decrypt on that key; rotation and blast radius stay separate from DB PHI columns. |
| OD-2 | Envelope (cached data key, local AES-GCM) vs one transit call per payload? | **Envelope.** A workflow run writes hundreds of payloads; per-payload transit calls add a Vault round trip to every activity hop and make Vault a throughput bottleneck. |
| OD-3 | DEK cache bounds | 15 minutes or 10,000 payloads per DEK, whichever first; unwrap cache 1,000 entries. |
| OD-4 | Temporal UI codec server now or later? | **Later** (follow-up ticket): ciphertext in the UI is the safe default; a codec server needs its own authN/authZ. |
| OD-5 | Rollout: encryption mandatory in deployed environments (fail start-up without Vault) and optional in local dev? | **Mandatory in deployed envs** (same shape as the claim-check `memory` guard); local dev on by default against dev Vault, with an explicit dev-only opt-out. |

## Implementation Plan — lanes
| Lane | Agent / tier | Owns | Work |
|---|---|---|---|
| **L1 — codec + wiring** | `hope-lane-deep`, opus | `apps/harness/src/harness/temporal/{payload_codec.py,client.py,worker.py}`, `harness/core/config.py` (settings block), new `harness/services/vault_transit.py`, tests | Codec, transit client, converter wiring, start-up guard (OD-5), replay of pre-codec histories. |
| **L2 — Vault + dev wiring** | `hope-lane`, sonnet | `infrastructure/docker/configs/vault/{dev-init.sh,test-init.sh,policies/*}`, `scripts/dev-service.sh` (harness + worker env), `scripts/refresh-vault-creds.sh` if needed, settings descriptor for the key name / cache bounds, `.env.sample` via `pnpm env:sync` | `hope-temporal` key, harness AppRole + policy (datakey + decrypt on that key only), dev/test bootstrap, docs. |
| **L3 — cluster** | `hope-lane`, sonnet, in `hope-v2-deployment` (after L1/L2 merge) | Vault policy/AppRole for harness API + worker, Vault Agent injection or secret refs, overlay env | No live-cluster edits; Git only. Also fix the TASK-1107 finding that the harness API pod lacks claim-check credentials. |
| **L4 — codec server** | `hope-lane-deep`, opus (after L1 merges; reuses its codec) | `apps/harness/src/harness/api/endpoints/codec.py` + router registration, OIDC/JWKS verifier module, settings descriptors (UI origins, issuer/audience, admin role claim), audit call, tests; Temporal UI env in `infrastructure/docker/docker-compose.dev.yml` (codec endpoint) | Endpoint, authN/authZ/CORS/audit, disabled-by-default in dev without UI auth. |
| **Review** | `hope-reviewer`, opus | — | Crypto + key handling, failure semantics, replay safety, no plaintext DEK/payload in logs. |

## TDD test list (red first)
- Round trip: encode → decode returns identical payloads for every payload type the harness uses (pydantic models,
  dicts, bytes, failures).
- Ciphertext: encoded bytes contain no plaintext (assert a known clinical phrase is absent).
- Tamper: a flipped bit / wrong AAD / wrong key id fails decode (GCM auth).
- Legacy: a plaintext payload (no `binary/encrypted`) decodes unchanged; a recorded pre-codec history replays.
- Vault down: encode raises (no plaintext fallback); decode raises; start-up guard refuses a deployed env without Vault.
- DEK rotation: a new wrapped DEK after the time/count bound; old payloads still decode.
- Codec server: no token 401; valid token without admin role 403; wrong origin refused by CORS; admin decodes and an audit event (no content) is written; disabled ⇒ 404.
- Integration (harness test env, live dev Vault optional): one `HarnessDocWorkflow` run; the history fetched from
  Temporal contains no transcript or note phrase.

## Verification criteria
- `pnpm harness:test`, replay-compat tests, `pnpm harness:lint`, `pnpm harness:typecheck` on new modules.
- Live dev re-run of the TASK-1107 trace: note COMPLETED; the history JSON (Temporal UI API) has zero hits for
  transcript/note phrases (the TASK-1107 check found hits in 5 activity types).
- Latency: per-run added time measured (encode/decode count × cost), reported.

## Implementation Summary
Merged into `dev-2.3` (not pushed): L1 `a42e82f94` (codec `temporal/payload_codec.py`, transit client
`services/vault_transit.py`, one converter factory `client.py:build_data_converter`, deployed-env start-up guard;
`cryptography>=48.0.1` declared), L2 `9361cf4fd` (`hope-temporal` transit key; `hope-harness` policy + AppRole —
datakey/wrapped + decrypt on that key, token renew/lookup self; dev/test credential minting; single-deployment
bootstrap; Vault runbook section), env surface regenerated `478c724fa`, `HARNESS_VAULT_WRAPPED_SECRET_ID` blanked in
dev/test `040633534`, L4 `5517b176c` (codec server `/api/v1/codec/{encode,decode}`: OIDC via PyJWT 2.13.0,
platform-admin role rule, exact CORS + namespace allow-lists, body/payload limits, per-principal token bucket, audit
log event without content, disabled by default), env surface `cb1b54bb3`, security-review fixes `090f3de72`
(failure messages + stack traces encoded via `DefaultFailureConverterWithEncodedAttributes`; encryption may be off
only in `development`/`test` — allow-list).

**L3 (deployment repo, NOT merged/pushed):** `hope-v2-deployment` branch `task-1108-temporal-encryption` @ `f2545d6`
(worktree `~/Desktop/igglo/ARCAAI/hope-v2-deployment-task-1108`). The `vault-bootstrap` sidecar provisions transit
key `hope-temporal`, policy + AppRole `hope-harness` (same TTLs as `hope-app`: secret_id 720h, num_uses 0, token
1h/24h), writes Secret `hope-harness-vault-approle`, re-mints hourly with a login canary; both harness pods read
`VAULT_ADDR` + the AppRole keys from it; the harness API pod gets the claim-check MinIO keys. Gates: all overlays
render; config-refs 251 OK; envfrom-coverage, secret-keys (617), probes OK; patch-hygiene 0; kubeconform (dev) 176
valid / 0 invalid. The sidecar shell is not executed by any gate.

**Order of rollout:** merge the deployment branch → check the sidecar log (`HARNESS SURFACE READY`) and Secret
`hope-harness-vault-approle` → only then push/promote dev-2.3 (otherwise harness + worker refuse to start).

Contract: `HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION` (on|off; off only in development/test), `VAULT_ADDR`,
`HARNESS_VAULT_ROLE_ID`, `HARNESS_VAULT_SECRET_ID`, `HARNESS_VAULT_WRAPPED_SECRET_ID` (prod), `VAULT_CACERT`; tuning
`HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION_{KEY_NAME,TRANSIT_MOUNT,DEK_TTL_SECONDS,DEK_MAX_PAYLOADS,UNWRAP_CACHE_SIZE,VAULT_TIMEOUT_S}`.
DEK minting = `datakey/wrapped` then `decrypt` (Vault returns no plaintext from the wrapped endpoint).

### Evidence (2026-10-30)
- `pnpm harness:test` 4944 passed; replay tests 79 passed incl. a pre-codec history replayed with the codec on;
  `harness:lint` clean; `scripts/__tests__/env-sync.test.ts` 55/55.
- Benchmark (1000 payloads, warm DEK, encode+decode): 1 KiB 8.7 ms, 4 KiB 12.9 ms, 32 KiB 60.4 ms.
- Search-attribute audit: only `HarnessTenantId` (tenant UUID); no memo; headers carry OTel context only.
- Live dev run (General Medicine finalize, COMPLETED): 107 history events, 34 payloads `binary/encrypted`, 0
  plaintext hits for transcript/note phrases (TASK-1107 found hits in 5 activity types). The 7 remaining
  `json/plain` payloads are the `HarnessTenantId` search attribute and `workflow.patched` markers/version tags.

### Open follow-ups (security review)
| Sev | Item |
|---|---|
| MEDIUM | Vault traffic is plain http in-cluster (`VAULT_ADDR=http://hope-vault:8200`); the decrypt response carries the plaintext DEK. Platform-wide posture (same for `hope-app`). |
| LOW–MED | AAD binds codec version + key id only, not namespace/workflow: with Temporal write access a payload can be moved between workflows. |
| LOW | No strict mode rejecting plaintext payloads after rollout; unknown key ids hit Vault without a negative cache; JWKS fetch failure has no backoff; `typ`/`azp` not checked; dev unauthenticated mode's origin check is header-based. |
| LOW | Codec access is a structured log event, not a WORM `AuditLog` row (no gateway internal audit route yet). |

## Change History
- 2026-10-30 — L1, L2, L4 merged on dev-2.3; security review fixes; L3 on a deployment-repo branch.
- 2026-10-30 — Owner decisions OD-1…OD-5 recorded; codec server (L4) added to scope.
- 2026-10-30 — Created from the TASK-1107 round-2 security review; plan pending approval.
