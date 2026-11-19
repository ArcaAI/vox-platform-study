# Vault — how HOPE uses it today (live model first), plus the retired HA design

## Summary

- **Live model** (§1): one `hope-vault` StatefulSet per namespace, file storage, Shamir 5/3 unsealed in-pod by a `vault-bootstrap` sidecar; apps log in with AppRole credentials read from a Kubernetes Secret as env vars. No Vault Agent, no Kubernetes auth, no database secrets engine.
- The step-by-step bootstrap, seeding and management runbook is NOT here: it is the deployment repo's `docs/vault-fresh-cluster-bootstrap.md` (verified 2026-11-19 against deployment repo 99a847d and this repo's `dev-2.3`, not yet run end to end on a new cluster). Use it for anything operational.
- Everything from §3 onward is a **target / retired design** (wrapped single-use secret_ids, Vault Agent injection, 3-node Raft, VM seal vault) kept as mechanism reference, clearly labelled. Do not run its commands against `hope-vault`.
- Last verified: 2026-11-19 against deployment repo 99a847d + live dev snapshot (hope-vault-0 2/2 Running, `hashicorp/vault:1.18.3`). `vault status`, AppRole role settings and secret contents were not read live (Not verified: Secret reads denied in the snapshot).

## 1. The live model (what runs in every environment from the base manifests)

| Piece | Live value | Source |
|---|---|---|
| Workload | StatefulSet `hope-vault`, 1 replica, `hashicorp/vault:1.18.3`, plain HTTP `:8200` (`http://hope-vault:8200`), `storage "file"` on PVC `hope-vault-data` (10Gi RWO) | deployment repo `deployment/k8s/base/vault.yaml` |
| Seal | Shamir, 5 shares / threshold 3, unsealed in-pod by the `vault-bootstrap` sidecar; shares live in Secret `hope-vault-unseal` | same |
| Init + provisioning | Automatic (about a minute after first start): init, unseal, mounts `secret/` (kv-v2), `transit/`, `auth/approle/`; transit keys `hope-globalsetting`, `hope-phi`, `hope-checkpoint`, `hope-checkpoint-sign` (ed25519), `hope-temporal`; policies and AppRoles `hope-app`, `hope-harness` | same, `vault-bootstrap` script |
| Cluster-written Secrets | `hope-vault-init` (init bundle + `root_token`), `hope-vault-unseal`, `hope-vault-approle`, `hope-harness-vault-approle` | same |
| App auth | **AppRole** `hope-app` (api, checkpoint-worker, model-publisher, db-migrate, db-seed) and `hope-harness` (harness, harness-worker). `token_ttl=1h`, `token_max_ttl=24h`, **`secret_id_ttl=720h`, `secret_id_num_uses=0`**. The raw `role_id`/`secret_id` are published in Secret `hope-vault-approle` / `hope-harness-vault-approle` and injected by the pod spec as plain env vars (`VAULT_ROLE_ID`, `VAULT_SECRET_ID`; harness: `HARNESS_VAULT_ROLE_ID`, `HARNESS_VAULT_SECRET_ID`) with `SECRETS_PROVIDER=vault`, `VAULT_ADDR=http://hope-vault:8200`; the process logs in itself | `deployment/k8s/base/api.yaml` (env block) |
| secret_id rotation | Hourly, by the `vault-bootstrap` sidecar: a published secret_id with less than 10 days left is re-minted, canaried and republished; consumers are restarted only if the old id is already dead. **It reads `root_token` from `hope-vault-init`, so revoking the root token stops rotation** (decision in the runbook §4.6). The harness role must keep `num_uses=0` | runbook §0, §3A, §4.6 |
| Not deployed | Vault Agent injector / sidecar, Kubernetes auth method, CSI driver, database secrets engine (dynamic DB credentials, `database/creds/hope-app-role`: **dev-only**, not deployed in the cluster). `scripts/bootstrap-cluster.sh` runs no Vault commands. The Python services `stt`, `text`, `nlp`, `guardrail`, `tts` have no Vault client; they read service tokens from `hope-secrets` via `envFrom` | runbook §0 |
| Access | No Ingress or tunnel route by design: `kubectl -n $NS port-forward pod/hope-vault-0 8200:8200` | runbook §5.1 |
| Dev vs EKS | Dev/k3s uses the sidecar path above. EKS overlays delete the sidecar and use raft + awskms auto-unseal with manual init, and nothing rotates secret_ids there | runbook §3B |

### 1.1 KV layout and secret pickup (accurate for the live model)

- Platform secrets are kv-v2 entries at `secret/data/hope/<NAME>`, value in field `value` (CLI: `vault kv put -mount=secret hope/<NAME> value=-`). The platform storage credential is `secret/hope/platform/storage/minio` (JSON `{"accessKeyId","secretAccessKey"}` in field `value`).
- The registered names are the `vault-kv` descriptors in `packages/applications/src/services/settings-registry/descriptors/platform-secrets.descriptors.ts` run through `toEnvVarName()`. `scripts/vault-seed-secrets.sh --dry-run --only <NAME>` confirms a name is registered before you write it; an unregistered name is never read.
- **Cache and pickup:** the API caches secrets for 300 s (`SECRETS_TTL_SEC`) and re-warms about every 150 s. An admin settings write publishes the Redis channel `arca:secrets:invalidate` (`SecretsInvalidationSubscriber`, wired by `SecretsModule.forRoot()`), which drops the entry on every node at once; a raw `vault kv put` waits for the next re-warm. KV changes need no API restart. Values that are mirrored in `hope-secrets` (read by the Python services at start) must be changed in both places and the consumers restarted.
- `JWT_SECRET_KEY` has its own page: [`../jwt-secret-rotation.md`](../jwt-secret-rotation.md). `API_KEY_PEPPER` must never be swapped outright (every issued API key dies at once; no staged rotation exists yet in the live runbook, see the runbook §4.2).
- Tenant BYO provider keys are not in Vault KV: they are encrypted with transit `hope-globalsetting` and stored in Postgres.
- Generating the initial KV values: `scripts/generate-prod-secrets.sh` (writes a gitignored mode-600 file; it generates `INTERNAL_ACCESS_TOKEN` and does not generate `API_GATEWAY_KEY`, which must be a real ApiKey row's raw value minted after the DB seed). Seeding: `scripts/vault-seed-secrets.sh --allow-non-dev --env-file ...` (idempotent; unset values are skipped, not written empty).
- Dynamic DB credentials: in dev/test the gateway can lease `database/creds/hope-app-role` (`VaultLeaseRenewer`, `apps/api/src/vault-prisma.module.ts`: renew at 50% of `default_ttl`, force-rotate near `max_ttl`). **This is not deployed in the cluster**; the cluster uses a static `DATABASE_URL` from `hope-secrets`.

### 1.2 Operating it

Go to the deployment repo, not this page:

| Task | Document |
|---|---|
| Fresh namespace: pre-sync Secrets, bootstrap, seeding KV, back up the init bundle, verification, root-token decision, day-to-day management | deployment repo `docs/vault-fresh-cluster-bootstrap.md` |
| Rebuild/wipe/seal changes on an existing namespace | deployment repo `docs/vault-seal-migration.md` |
| Day-1 human steps after the DB seed (first logins, endpoints) | [`../day-one-deployment.md`](../day-one-deployment.md) |

Always apply Kubernetes Secrets with `kubectl apply --server-side` (client-side apply stores the values in the `last-applied-configuration` annotation).

### 1.3 Temporal payload encryption key (TASK-1108)

The harness API and Temporal worker envelope-encrypt every Temporal payload so history held by the Temporal server and UI is ciphertext.

| Piece | Name |
|---|---|
| Transit key | `transit/keys/hope-temporal` — created by the `vault-bootstrap` sidecar (`aes256-gcm96`, non-exportable; do not enable deletion) |
| Policy | `hope-harness` — `update` on `transit/datakey/wrapped/hope-temporal` and `transit/decrypt/hope-temporal`, plus token `renew-self` / `lookup-self`. Nothing else. The live copy is the ConfigMap `hope-vault-policies` in `deployment/k8s/base/vault.yaml`; the repo copy is `infrastructure/docker/configs/vault/policies/hope-harness.hcl`. The two must stay identical |
| AppRole | `hope-harness`, `secret_id_ttl=720h`, **`secret_id_num_uses=0`** (must stay 0), credentials in Secret `hope-harness-vault-approle` |
| Process env | `VAULT_ADDR`, `HARNESS_VAULT_ROLE_ID`, `HARNESS_VAULT_SECRET_ID` (bootstrap floor); `HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION=on` (default) or `off` (dev/test only) |

Local dev: `infrastructure/docker/configs/vault/dev-init.sh` creates the key/policy/role and `scripts/refresh-vault-creds.sh` writes the creds to `.env.dev`; test: `test-init.sh` + `scripts/ensure-test-vault-creds.sh` / `scripts/test-setup.sh` write `.env.test`.

**Rotation:** `vault write -f transit/keys/hope-temporal/rotate`. New data keys are wrapped under the new version; old versions stay decryptable, so existing histories keep replaying. Do NOT raise `min_decryption_version` above the oldest version still referenced by a live or retained workflow history: older payloads then fail to decode and those workflows cannot replay.

### 1.4 GitLab CI to Vault (OIDC) — opt-in, not part of the cluster bootstrap

No long-lived `VAULT_TOKEN` in GitLab project settings: a job presents a short-lived, job-scoped GitLab ID token, and Vault's JWT auth method (`auth/jwt-gitlab`, roles `hope-ci`, `hope-ci-deploy-<env>`) decides what it may read from the token's own claims (`.gitlab/ci/vault.yml`, `.gitlab/ci/vault-login.sh`, policies in `infrastructure/docker/configs/vault/policies/hope-ci*.hcl`). `VAULT_ADDR` is empty by default in CI, so no job calls Vault until an operator provisions this. The `vault-bootstrap` sidecar does NOT create this auth method; it is a manual one-time operator step (setup commands are in the header of `.gitlab/ci/vault.yml`). Whether the dev Vault has it enabled is Not verified. Two syntax traps hit while validating against Vault 1.18:

- `bound_claims` is a map field: `bound_claims='{"project_path":"..."}'` on the command line is rejected (`expected a map, got 'string'`); write the role config as JSON on stdin instead.
- Vault's glob matcher supports `*` only, no brace alternation: `"ref": "{staging,dev,v*}"` matches nothing literally. Use a JSON array; `bound_claims` matches if any element matches.

### 1.5 Gotchas

- Both ends of a shared secret must move together. A secret presented by one service and verified by another (for example `GUARDRAIL_SERVICE_TOKEN`) is an outage on that hop if only one side rotates.
- Never rotate a secret by editing a `.env` file. Committed env files carry placeholders only, and a value that must change without a restart is by definition not an env var (`.claude/rules/09-infrastructure-devops.md`, Configuration Tiers).
- `scripts/chaos/vault-drill.sh` still defaults to `VAULT_NAMESPACE=vault-system` (the retired HA design); it has not been adapted to `hope-vault` and must not be run as-is against the live Vault.
- There is no `deployment/vault-agent/` directory in this repo or the deployment repo; any document that cites it describes a path that does not exist.

---

## 2. Layout of this directory

| Path | What it holds |
|---|---|
| `README.md` | This file |
| `vm-cluster-seal-unseal.md` | Seal/unseal and disaster-recovery procedure for the retired VM cluster (design 2 below) — historical |

---

> # TARGET / RETIRED DESIGN — everything below is NOT the live model
>
> The sections below describe designs that are not what runs today: a 3-node Raft HA Vault with a
> separate Transit seal Vault, **wrapped single-use secret_ids** (`secret_id_num_uses=1`, 10 minute
> TTL) delivered to pods, and **Vault Agent injection**. They are kept because parts are genuine,
> portable Vault knowledge, and as the target a future hardened production design could return to.
> None of it has been re-verified against `hope-vault`. The live cluster uses a raw secret_id
> (`secret_id_ttl=720h`, `num_uses=0`) in a Kubernetes Secret and no injector (§1).

## 3. History of the designs

Two designs preceded the current one: (1) a 3-node Raft HA cluster on Kubernetes (Helm chart `vault-system`, pods `vault-0..2`, plus a separate Transit seal instance), designed and `kind`-tested but **never deployed**; then (2) that HA shape hand-run on Proxmox VMs 430-432 with a seal VM 434, live as of 2026-08-07 until VM 434 sealed itself on 2026-08-28 and took the whole estate down for two days with its Shamir shares unrecoverable (TASK-833, 2026-08-30). Both were decommissioned in favour of the single in-cluster instance in §1. The retired deployment artifacts are in `infrastructure/single-deployment/vault/` (design record).

### Architecture as designed (retired)

| Piece | What | Where |
|---|---|---|
| HA Vault | 3-node Raft (integrated storage), pods `vault-0..2` | ns `vault-system` |
| Seal Vault | single node providing Transit auto-unseal for the HA cluster | pod `vault-seal-0` |
| App auth (target) | AppRole `hope-app`, **wrapped single-use secret_id** (`secret_id_num_uses=1`, 10m TTL) delivered by the agent-injector to API pods | ns `hope` |
| Workload auth (target) | Kubernetes auth (`auth/kubernetes`), one role + policy per service | `infrastructure/docker/configs/vault/policies/k8s/hope-*.hcl` |
| CI auth | GitLab OIDC -> JWT auth (`auth/jwt-gitlab`) — this one still applies, §1.4 | `.gitlab/ci/vault.yml` |

Auto-unseal chain, conceptually how any Transit-sealed Vault works: an HA node boots, asks the seal Vault's Transit engine to decrypt its root key, and unseals; if the seal Vault is down or sealed, every HA node stays sealed.

### Kubernetes secret delivery by Vault Agent sidecar (target design; failure modes still valid as Vault Agent facts)

In the target design pods get platform secrets from a Vault Agent sidecar that renders one file per secret into a memory-backed volume, not from Kubernetes `Secret` objects (a `Secret` is base64 in etcd, readable by anything with `get secrets` in the namespace). **The live cluster does the opposite** for AppRole credentials (§1) and the former reference contract folder `deployment/vault-agent/` no longer exists. Three failure modes that all present as "the secret is empty", preserved because they are Vault Agent facts:

1. **File ownership** — the injector defaults to uid 100 / mode 0640; application containers often run as a different uid. Set `vault.hashicorp.com/agent-run-as-user` to match.
2. **Trailing newline** — an untrimmed template appends `\n`, so a token compare fails with a 401 that looks like a wrong secret. Use `{{- with secret ... -}}{{ .Data.data.value }}{{- end -}}`.
3. **`agent-pre-populate-only: "true"`** — renders once and exits, so a rotated secret never reaches a running pod. Keep the sidecar running.

A Vault Agent-rendered rotation also meant Python services needed `reload_secrets()` or a rollout to drop a value already built into their settings object.

### Failover, emergency unseal, audit, alerting, chaos drills, cutover — condensed

These sections of the retired design (leader step-down, quorum-loss recovery via Raft snapshot, root-token minting from offline recovery keys, audit-log shipping + rotation sidecars, Prometheus alert names, the chaos suite, a staging-soak/cutover checklist) described a 3-node Raft cluster's operational surface. None of it applies mechanically to a single-instance Vault with no Raft peers and no separate seal node. Do not run any command from an earlier version of this page against `hope-vault`; follow the deployment repo's `docs/vault-seal-migration.md`.

## Related

- Deployment repo `docs/vault-fresh-cluster-bootstrap.md` — the live bootstrap/management runbook; `docs/vault-seal-migration.md` — rebuild/seal procedure
- [`vm-cluster-seal-unseal.md`](./vm-cluster-seal-unseal.md) — the second retired design (VM cluster)
- [`../jwt-secret-rotation.md`](../jwt-secret-rotation.md) — `JWT_SECRET_KEY`'s rotation contract
- [`../../../infrastructure/single-deployment/vault/README.md`](../../../infrastructure/single-deployment/vault/README.md) — retired design's artifacts, kept as a design record (TASK-833)
- [`../../../.claude/rules/09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md) — cluster topology and configuration tiers (parts of its Vault section predate the live model described in §1)
