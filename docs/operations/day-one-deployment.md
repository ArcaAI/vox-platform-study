# Day-1 Deployment Runbook — Bootstrap Credentials & Endpoint Correction

## Summary

- Covers the one-time human steps after the FIRST seed of a new cluster: the first logins, the optional
  day-1 machine credential, correcting seeded provider/storage endpoints, and verifying the governed-prompt registry.
- Applies to every environment seeded with `RUN_SEED=safe` (staging, prod, any new cluster). `hope-v2-dev` is seeded `all` and already has demo accounts.
- Last verified: 2026-11-30 against hope-v2@dev-2.3 seed code (`packages/database/src/prisma/db_main/seed/`) and `hope-v2-deployment` → `deployment/k8s/out-of-band/hope-db-seed.yaml`. The live dev cluster was not re-read.
- Start at §2.0 (how the seed runs on a cluster), then §2 -> §3 -> §4 checklist. Vault/secrets bootstrap is NOT here: see `hope-v2-deployment` → `docs/vault-fresh-cluster-bootstrap.md`.

Contents: [1 Why](#1-why-this-exists) · [2 Credentials](#2-bootstrap-credentials-first-login-human-and-tenant) · [3 Endpoints](#3-correcting-the-seeded-endpoints-provider-connections--storage) · [4 Checklist](#4-checklist)
See also: [vault/README.md](vault/README.md) · [deployment/README.md](deployment/README.md) · [versioning.md](versioning.md)

| | |
|---|---|
| **Audience** | Whoever brings up a fresh cluster (a namespace that has never been seeded before). |
| **Companion tickets** | [TASK-763 README](../archive/TASK-763-Day-One-Seed-Data/README.md) §5 (OD-2, OD-4, OD-5) and [TASK-766 README](../archive/TASK-766-Day-One-Seed-Completeness/README.md) §5 (OD-3) |
| **Scope** | Two things a fresh deploy needs a human to do that the seed deliberately cannot do for itself: (1) provision the first two human credentials, (2) correct the seeded provider/storage endpoints that can only ever be right on the laptop that authored them. |

---

## 1. Why this exists

The seed (`packages/database/src/prisma/db_main/seed/**`) is written to be safe to run
unattended against a database nobody has touched yet (`RUN_SEED="safe"` in production, `all` in
dev/test). Two categories of row are deliberately **CREATE-ONLY** — a re-seed never overwrites
them — which means whatever the seed writes on FIRST BOOT is what production runs until an
operator changes it by hand. Two consequences of that:

1. There is no credential in the database until an operator sets one — the seed refuses to invent
   a password, and refuses to plant a `password123`-style secret in a production seed path.
2. A handful of connection endpoints are seeded with the values that are correct on a developer's
   laptop (`localhost:11434`, `localhost:1234`, `localhost:9000`) — because that is the only
   value the seed can honestly assert without guessing at a cluster's internal DNS. On a fresh
   k3s/staging/production deploy they are wrong until corrected.

Neither gap is a bug to "fix" in the seed — see TASK-763 §5 OD-4/OD-5 and TASK-766 §5 OD-3 for
why. This page is the fix: the concrete, one-time operator sequence.

---

## 2. Bootstrap credentials (first login, human and tenant)

### 2.0 How the seed runs on a cluster (read this first)

`pnpm db:seed` in this document is the seed entry point (`package.json` `db:seed` ->
`pnpm --filter @arcaai/database seed`). **On a Kubernetes cluster nobody types it**: the seed is run by the
`hope-db-seed` Job (`hope-v2-deployment` → `deployment/k8s/out-of-band/hope-db-seed.yaml`, procedure in its
`docs/database-fresh-init.md`). `hope-db-migrate` (the Argo PreSync hook) runs with `RUN_SEED=none` and creates
schema only. The Job is non-destructive and exits 0 without writing if the SYSTEM tenant already exists, so
the CREATE-ONLY phases below get exactly one chance: set their values BEFORE the first run.

Environment mapping for the Job (per `hope-v2-deployment` → `deployment/k8s/out-of-band/hope-db-seed.yaml`):

| Variable | How it reaches the seed on a cluster |
|---|---|
| `RUN_SEED` | The Job's `SEED_MODE` placeholder (`safe` for anything except dev; `all` is refused unless `NODE_ENV` is `development`/`test`). |
| `BOOTSTRAP_SUPER_ADMIN_USERNAME` / `_EMAIL` / `_PASSWORD` | Optional keys of Secret `hope-secrets` (`optional: true`). Add them to the hand-made `hope-secrets` BEFORE the first seed. |
| `BOOTSTRAP_TENANT_ADMIN_*`, `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` | **Not wired into the Job** (the manifest reads only the three super-admin keys). To use them on a cluster the Job manifest must be extended, or provision those identities after the seed through the API (§2.2 step 3 / `rotate`). |
| `MINIO_ENDPOINT`, `MINIO_USE_SSL` | Passed by the Job from its own ConfigMap (`hope-db-seed`: `hope-minio:9000`, SSL on), so on a cluster seeded by that Job the platform storage row (§3.2) already points at in-cluster MinIO. Change the ConfigMap if the object store lives elsewhere. |
| `SEED_LMSTUDIO_BASE_URL`, `SEED_VLLM_ASR_BASE_URL` | Not passed by the Job; the seed defaults to the in-cluster Service names (`http://hope-lmstudio:1234/v1`, `http://hope-vllm-asr:8867/v1`). |

> Security: when creating or updating `hope-secrets` use `kubectl apply --server-side -f ...`. A client-side
> `kubectl apply -f` copies the full Secret values into the `last-applied-configuration` annotation.

### 2.1 What gets provisioned and by which variables

Two seed phases are **env-driven** and **CREATE-ONLY** (a re-seed never rewrites the row, so a
rotated password survives). Both are gated the same way: absent → no-op; half-set → hard error;
a well-known weak value (including this repo's own `password123`) is refused *before* the length
check, so the error names the real problem instead of inviting a padded variant.

| Phase | Variables | Provisions |
|---|---|---|
| `92-bootstrap-admin.ts` | `BOOTSTRAP_SUPER_ADMIN_EMAIL` (required), `BOOTSTRAP_SUPER_ADMIN_PASSWORD` (required, ≥ 12 chars), `BOOTSTRAP_SUPER_ADMIN_USERNAME` (optional, defaults to `admin`) | The platform's first SUPER_ADMIN, assigned in the SYSTEM tenant. |
| `93-bootstrap-tenant-admin.ts` | `BOOTSTRAP_TENANT_ADMIN_EMAIL` (required), `BOOTSTRAP_TENANT_ADMIN_PASSWORD` (required, ≥ 12 chars), `BOOTSTRAP_TENANT_ADMIN_USERNAME` (optional, defaults to `tenant-admin`), `BOOTSTRAP_TENANT_ADMIN_TENANT_KEY` (optional, defaults to `ARCAAI`) | The first TENANT_ADMIN for the named customer tenant (by `Tenant.key`, not id — it survives a re-provisioned database). `__SYSTEM__` and `__GLOBAL__` are refused as targets. |
| `94-service-account.ts` | `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` (optional, ≥ 32 chars) | A **working** day-1 secret for the ArcaAI tenant's already-seeded `ARCAAI_ADMIN` service account, so CI/automation can authenticate at `POST /api/v1/auth/service-token` with **no human login at all**. See §2.4 — this is a different shape from the two rows above (single value, no email, no half-configured state) and is documented there in full. |

The first two run in every seeding mode (`safe` and `all`, not `none`) — they are NOT on
`SEED_PHASES_EXCLUDED_FROM_SAFE`, unlike the `*@example.com` demo accounts in `91-user.ts`. That
is deliberate: a `RUN_SEED="safe"` production deploy is exactly the case with no other path to a
first login (see §1). `94-service-account.ts` itself also always runs; only whether it produces a
*working* secret depends on `BOOTSTRAP_SERVICE_ACCOUNT_SECRET`.

**Set these as host environment variables on the machine/job that runs the seed (on a cluster: keys in
`hope-secrets`, §2.0), never in a tracked file.** They are deliberately absent from `turbo.json#globalEnv`, from every
`.env.sample`, and from any `SettingDescriptor` — registering a descriptor makes a key *governed
and writable through the settings plane*, which a bootstrap credential must never become. This page
is the only tracked place that names them; do not add them anywhere else (TASK-766 §5 OD-3).

### 2.2 The first-login flow, end to end

```bash
# One-time, against a fresh (never-seeded) database, from a trusted shell that can reach it
# (on a cluster use the hope-db-seed Job instead, see §2.0).
BOOTSTRAP_SUPER_ADMIN_EMAIL='ops@yourcompany.example' \
BOOTSTRAP_SUPER_ADMIN_PASSWORD='<a real passphrase, >= 12 chars, not a well-known weak value>' \
BOOTSTRAP_TENANT_ADMIN_EMAIL='arcaai-ops@yourcompany.example' \
BOOTSTRAP_TENANT_ADMIN_PASSWORD='<a different real passphrase>' \
RUN_SEED="safe" NODE_ENV=production pnpm db:seed
```

1. The seed logs the username/email it provisioned for both accounts — **never the password**
   (it is never logged, and is not recoverable from the database afterward: only the hash is
   stored).
2. Log in as the SUPER_ADMIN at `POST /api/v1/auth/login` (or the admin console's login screen)
   with the email/password above.
3. As SUPER_ADMIN, issue a service account for machine access if one is needed
   (`POST /api/v1/admin/service-accounts`) — this is the ONLY path to a machine identity for any
   customer tenant OTHER than ArcaAI; there is deliberately no day-1 service account for any other
   customer tenant. For the ArcaAI tenant's own seeded `ARCAAI_ADMIN` service account
   (`94-service-account.ts`, TASK-766 §4.4), setting `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` in the
   SAME seed run as this section gives it a working secret immediately — CI/automation does not
   need to wait for this step at all. See §2.4.
4. Log in as the TENANT_ADMIN the same way to administer the named tenant end to end (users,
   departments, prompt templates, consultations, STT/TTS config, allowed origins — the full list
   is TASK-766 §7 "Can").
5. **Re-running the seed is safe.** A second `pnpm db:seed` with the same variables logs
   `"... already exists — leaving it untouched"` for both phases and changes nothing. Rotate a
   password through the normal admin-console/API flow, never by re-seeding.

### 2.3 What happens if the variables are absent

Nothing — silently, by design. The phase logs that it is skipping and the seed continues. On a
`RUN_SEED="safe"` deploy with no other seeded human credential, this means **the deployment has no
way to log in at all** until someone re-runs the seed with the variables set (§2.2) or writes a
row into Postgres by hand. This is the exact failure mode TASK-763 §2.1 documents as the day-1
headline defect these two phases exist to close — if you hit it, you have skipped this section,
not found a new bug.

### 2.4 Day-1 machine credential for CI/automation (TASK-763 §5 OD-2, RESOLVED 2026-08-20)

TASK-763 originally decided NOT to seed a service-account secret at all — TASK-762's definition of
done forbids a recoverable secret in seed data, and the seed cannot know an operator's intended
secret. TASK-766 closed half the resulting gap by seeding the `ARCAAI_ADMIN` service account's
**authority** (tenant-scoped scopes matching the `TENANT_ADMIN` role, no platform-plane reach) on
every deploy, in every environment — but left its **secret** inert outside dev/test, so a fresh
cluster still had no machine path to administration until a human SUPER_ADMIN logged in and called
`rotate` (§2.2 step 3, pre-2026-08-20).

The 2026-08-20 owner ruling on OD-2 named that residual gap unacceptable: CI/automation needs
machine access from day one, with no human in the loop. The fix keeps both constraints:

- **The secret comes from OUTSIDE the seed.** Set `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` as a host
  environment variable on the machine/job that runs `pnpm db:seed` — same rule as
  `BOOTSTRAP_SUPER_ADMIN_PASSWORD` above: never in a tracked file, never in `turbo.json#globalEnv`,
  never in a `.env.sample`, never a `SettingDescriptor`.
- **What lands in the database is never plaintext.** The seed peppered-HMACs it with
  `API_KEY_PEPPER` (the same construction `ServiceAccountService.exchangeToken` verifies against,
  and the same one the dev/test fixture already used) before it ever reaches the `secretVerifier`
  column. There is no recoverable preimage anywhere in the seed, migration, or fixture tree.
- **Absent, nothing is invented.** No `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` → the account is still
  created with its full tenant-scoped authority, but the verifier is CSPRNG output with no
  preimage — exactly the TASK-766 behaviour, unchanged. The seed log says so and names the
  `rotate` endpoint, same as before.
- **Minimum 32 characters, and the same well-known-value stop-list as the two credentials above**
  (checked before the length rule, so a padded `password123`-style value is still refused).

```bash
# Provision the ArcaAI tenant's day-1 machine credential in the SAME run as §2.2.
BOOTSTRAP_SUPER_ADMIN_EMAIL='ops@yourcompany.example' \
BOOTSTRAP_SUPER_ADMIN_PASSWORD='<a real passphrase>' \
BOOTSTRAP_TENANT_ADMIN_EMAIL='arcaai-ops@yourcompany.example' \
BOOTSTRAP_TENANT_ADMIN_PASSWORD='<a different real passphrase>' \
BOOTSTRAP_SERVICE_ACCOUNT_SECRET='<a high-entropy value, >= 32 chars>' \
RUN_SEED="safe" NODE_ENV=production pnpm db:seed

# CI/automation authenticates immediately — no login, no rotate call:
curl -X POST https://<gateway>/api/v1/auth/service-token \
  -H 'Content-Type: application/json' \
  -d '{"clientId":"hope_svc_a4ca1a11ad3141b0c0de0001","clientSecret":"<the same value>"}'
```

`clientId` is `SEED_SERVICE_ACCOUNT_CLIENT_IDS.ARCAAI_ADMIN` — deterministic, so it does not need
to be read back from the database. The returned token is opaque, short-lived (900s), and carries
exactly the `svc:*` scopes documented in `94-service-account.ts`'s header comment.

**CREATE-ONLY still applies.** This only produces a working secret on the row's FIRST creation.
Setting the variable on a re-seed of an ALREADY-seeded (inert or previously rotated) account
changes nothing — the reconcile branch only ever updates `scopes`, never the credential. To give
an existing inert account a secret after the fact, use `POST .../rotate` as SUPER_ADMIN, same as
before this change.

---

## 3. Correcting the seeded endpoints (provider connections + storage)

Two config-plane tables are seeded **CREATE-ONLY**. Some seeded values are only right on a developer laptop
or are in-cluster Service names that may not exist in your cluster. Check them once after the first seed and
before relying on the affected capability. Both corrections take effect immediately (no redeploy, no restart) —
each write busts the relevant process-wide cache.

### 3.1 Local LLM engine endpoints (TASK-763 §5 OD-4)

`17-ai-provider-connection.ts` seeds SYSTEM-tenant `llm` rows `enabled: true` (so they serve Day-1 with no
other configuration). Seeded `baseUrl` values (seed code at dev-2.3):

| Row (`service`/`provider`) | Seeded `baseUrl` | Check on a cluster |
|---|---|---|
| `llm` / `ollama` | `http://localhost:11434` (literal) | Always wrong in a cluster: no cluster-run Ollama exists (`hope-ollama` was removed). Point it at a reachable engine or disable the row. |
| `llm` / `lm-studio` | `http://hope-lmstudio:1234/v1` (override at seed time with `SEED_LMSTUDIO_BASE_URL`) | Correct if the `hope-lmstudio` Service exists in the namespace (dev: yes). Otherwise disable the row. |
| `llm` / `vllm` | `http://hope-vllm:8000/v1` | Seeded **disabled** (retired generic vLLM, TASK-1188 P1-OD-1; a SYSTEM veto, no tier serves it). Leave it disabled unless you deploy a Service of that name. |
| `llm` / `llama-cpp` | `http://hope-llama-cpp:8080` | Only if that Service exists. Dev has none. |
| `stt` / `vllm` | `http://hope-vllm-asr:8867/v1` (override: `SEED_VLLM_ASR_BASE_URL`) | Correct if the vLLM ASR pool Service exists. |

Dev state per the 2026-11-19 live snapshot: `hope-lmstudio` and `hope-vllm-asr-gpu0` run; there is no
`hope-vllm`, `hope-llama-cpp` or Ollama Service. Whether the seeded rows on dev were later edited is Not
verified (database not read).

**When to do this:** before the first live consultation on a fresh cluster, if a model the tenant
actually runs is served by one of these local engines: the models of the tenant's assigned live /
finalize Agents (`GET /api/v1/admin/agent-assignments`, then each Agent's model + fallback chain),
or the elected `guardrail.validate` selection (`GET /api/v1/admin/routing-policies/effective`).
If every resolved model belongs to a cloud provider with a tenant-supplied key, this section does
not apply.

**How, as SUPER_ADMIN:**

```bash
# 1. Read the current row + version.
GET /api/v1/admin/providers/llm/ollama

# 2a. Point it at a reachable engine (example: an in-cluster Service).
PUT /api/v1/admin/providers/llm/ollama
If-Match: "<version from step 1>"
{ "baseUrl": "http://hope-ollama:11434", "enabled": true, "expectedVersion": <version> }

# 2b. OR disable it outright if no such engine exists in this deployment —
#     `enabled: false` is a VETO, not merely "unused": it removes the row from
#     resolution in BOTH tiers rather than leaving an enabled-but-unreachable
#     endpoint for the resolver to pick and then fail against at request time.
PUT /api/v1/admin/providers/llm/ollama
If-Match: "<version from step 1>"
{ "enabled": false, "expectedVersion": <version> }
```

Repeat for any other row from the table that does not resolve. `PUT` requires `If-Match` (RFC 7232 — missing → `428`, drift →
`412`); use `expectedVersion: 0` only if the row somehow does not exist yet (it does, from the
seed, so this is normally a real version).

### 3.2 Platform-default object storage endpoint (TASK-763 §5 OD-5)

`05c-platform-storage-config.ts` seeds ONE SYSTEM-tenant row (`bucketId = null`, the platform
fallback tier of `bucket row → tenant default → SYSTEM default → env`) from `MINIO_*` env at seed
time (`platformStorageEndpoint()`, default `localhost:9000`). If `MINIO_ENDPOINT` is unset or blank when the
seed runs, the row persists `http://localhost:9000`. The `hope-db-seed` Job passes `hope-minio:9000` with SSL
on (§2.0), so on that path the row is normally already correct; this correction is for a seed run without
those variables, or an object store outside the cluster. Because the row is CREATE-ONLY it will
**never self-correct**; the seed logs "already present — left untouched" on every future re-seed.

**When to do this:** once, whenever `GET .../storage/config/platform` shows an endpoint the API pod cannot
reach (for example `http://localhost:9000`), or the object store is not the in-cluster `hope-minio`.

**How, as SUPER_ADMIN:**

```bash
# 1. Read the current row + version.
GET /api/v1/admin/tenants/storage/config/platform

# 2. Correct it.
PUT /api/v1/admin/tenants/storage/config/platform
If-Match: "<version from step 1>"
{
  "provider": "MINIO",
  "endpoint": "https://<real object-store endpoint>",
  "region": "<real region>",
  "forcePathStyle": true,
  "credentialsRef": "platform/storage/minio",
  "expectedVersion": <version>
}
```

Credentials are never accepted in this body — `credentialsRef` is a Vault kv-v2 path (logical path
`platform/storage/minio`, stored at `secret/hope/platform/storage/minio`, JSON in field `value`); write the
actual `{ "accessKeyId": ..., "secretAccessKey": ... }` JSON there directly in Vault. In a cluster
`scripts/vault-seed-secrets.sh` / the Vault runbook (`hope-v2-deployment` → `docs/vault-fresh-cluster-bootstrap.md`) is
the supported way to write it. Until
that Vault path is populated, the runtime falls back to the legacy `S3_ACCESS_KEY` /
`S3_SECRET_KEY` secrets, which is what keeps a dev box working with zero extra setup — do not
treat that fallback as acceptable on a production cluster.

### 3.3 Governed-prompt registry after a fresh seed or a DB reset (TASK-1072)

A published agent's system prompt is only treated as governed (screened at authoring time) when every
static piece has a `PASS` row in `core."GovernedPromptPiece"` under the tenant's current guardrail
policy version. The seed writes none of those rows — the gateway's registry screens them in the
background. Before TASK-1072 it did so only at `hope-api` boot (or on a SYSTEM policy-version change),
so a reset under a RUNNING gateway (`out-of-band/hope-reset.yaml` + reseed) left every agent
un-governed: hope-text then screened each system prompt as untrusted instruction and Prompt Guard 2
blocked every call (`jailbreak_detection` ≈ 0.99).

**The registry now self-heals; no restart is needed.** A periodic staleness probe
(`governedPrompt.reconcileIntervalMs`, code default 300000 ms, `0` = off) and a debounced probe on any
call-time miss (`governedPrompt.reconcileOnMissDebounceMs`, default 60000 ms) look for a published
agent or approved template version with a piece that has NO verdict under its tenant's current policy
version (a `FAIL` is a verdict and never re-triggers). When one exists, a full backfill runs —
single-flight per replica, under the Redis lock `governed-prompt:reconcile:lock` across replicas,
idempotent upserts.

Verify after a reset (allow up to one probe interval, plus the screening time for ~50 sources):

1. `hope-api` logs `governed-prompt.backfill.triggered` (`reason: stale_detected`, `trigger: periodic`
   or `governance_miss`, `stale: <n>`), then `governed-prompt.backfill.completed` with
   `passed` ≈ the number of published sources and `unavailable: 0`
   (`governed-prompt.backfill.retry_scheduled` means guardrail/NLP was not ready; it retries itself).
2. `select kind, count(*) from core."GovernedPromptPiece" group by 1;` shows `TEMPLATE_BODY` /
   `FRAGMENT` rows, not just the SYSTEM platform/contract rows.
3. A consultation run: hope-text's `text_egress_system_prompt_total{governance="governed"}` increases
   (not `absent` / `mismatch`), and no Prompt Guard block on the system prompt.

To heal at once instead of waiting, restart `hope-api` (the boot pass runs after
`governedPrompt.backfillInitialDelayMs`).

---

## 4. Checklist

- [ ] Vault/secrets bootstrap done first (`hope-v2-deployment` → `docs/vault-fresh-cluster-bootstrap.md`)
- [ ] `BOOTSTRAP_SUPER_ADMIN_EMAIL` / `_PASSWORD` set (cluster: keys in `hope-secrets`, applied server-side); seed run once
- [ ] `BOOTSTRAP_TENANT_ADMIN_EMAIL` / `_PASSWORD` (and `_TENANT_KEY` if not ArcaAI) set; seed run
- [ ] `BOOTSTRAP_SERVICE_ACCOUNT_SECRET` set (≥ 32 chars) if CI/automation needs the ArcaAI
      `ARCAAI_ADMIN` service account's secret from day 1, with no human login (§2.4)
- [ ] First SUPER_ADMIN login verified
- [ ] First TENANT_ADMIN login verified for each customer tenant that needs one
- [ ] If §2.4 was used, the day-1 service-account token exchange verified
      (`POST /api/v1/auth/service-token` with the ArcaAI `clientId` + the same secret)
- [ ] `GET /api/v1/admin/providers/llm/ollama`, `.../llm/lm-studio`, `.../llm/vllm`, `.../llm/llama-cpp` reviewed;
      corrected or disabled if the Service they name does not exist in this cluster
- [ ] `GET /api/v1/admin/tenants/storage/config/platform` reviewed; `endpoint`/`region` corrected
      if it is not the object store this cluster actually uses
- [ ] Vault path `platform/storage/minio` (or whatever `credentialsRef` names) populated with real
      credentials before relying on platform-default storage

## Related

- [TASK-763 README](../archive/TASK-763-Day-One-Seed-Data/README.md) — the seed audit that found these
  gaps (§5 OD-2 — RESOLVED 2026-08-20, see §2.4 above —, OD-4, OD-5)
- [TASK-766 README](../archive/TASK-766-Day-One-Seed-Completeness/README.md) — the tenant-level bootstrap
  (§5 OD-3; §5 OD-2 there is the unrelated tenant-plan/ENTERPRISE decision)
- [`94-service-account.ts`](../../packages/database/src/prisma/db_main/seed/94-service-account.ts) — the implementation (see its
  "OD-2 revisited, 2026-08-20" docblock section) and `__tests__/service-account-seed.test.ts` for
  the pinned tests
- [`09-infrastructure-devops.md`](../../.claude/rules/09-infrastructure-devops.md#configuration-tiers-task-558--where-a-setting-belongs) §Configuration Tiers — why these are seed-time/env
  and never a `SettingDescriptor`
