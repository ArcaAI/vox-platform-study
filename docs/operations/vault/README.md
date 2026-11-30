# Vault — the application-side contract

Purpose: how the HOPE application code uses Vault (KV layout, secret pickup, Temporal payload key, CI OIDC). Last verified:
2026-11-30 against hope-v2@dev-2.3 and `hope-v2-deployment` → `deployment/k8s/base/vault.yaml`. Vault itself was not read live.

The cluster side (what runs, how it bootstraps, unseal, AppRole minting, rotation, rebuild) is owned by the **deployment repo**
(`hope-v2-deployment`) and is not duplicated here:

| Task | Document (deployment repo) |
|---|---|
| Fresh namespace: pre-sync Secrets, bootstrap, KV seeding, init-bundle backup, root-token decision, day-to-day management | `docs/vault-fresh-cluster-bootstrap.md` |
| Rebuild, wipe or change the seal of an existing Vault | `docs/vault-seal-migration.md` |
| The manifest and the `vault-bootstrap` sidecar | `deployment/k8s/base/vault.yaml` |
| Day-1 human steps after the DB seed (first logins, endpoint corrections) | [`../day-one-deployment.md`](../day-one-deployment.md) in this repo |

In one paragraph: one `hope-vault` StatefulSet per namespace (file storage, Shamir 5/3 unsealed in-pod by a `vault-bootstrap`
sidecar, `hashicorp/vault:1.18.3`), with `secret/` (kv-v2), `transit/` and `auth/approle/` mounted. Apps authenticate with
AppRole `hope-app` (api, checkpoint-worker, model-publisher, db-migrate, db-seed) or `hope-harness` (harness, harness-worker)
using a raw `role_id`/`secret_id` that the pod receives as plain env vars (`VAULT_ROLE_ID`, `VAULT_SECRET_ID`;
harness: `HARNESS_VAULT_ROLE_ID`, `HARNESS_VAULT_SECRET_ID`) with `SECRETS_PROVIDER=vault`. There is no Vault Agent injector,
no Kubernetes auth method and no database secrets engine in the cluster; the Python services `stt`, `text`, `nlp`, `guardrail`
and `tts` have no Vault client and read service tokens from `hope-secrets`. Always apply Kubernetes Secrets with
`kubectl apply --server-side` (client-side apply copies the values into the `last-applied-configuration` annotation).

## 1. KV layout and secret pickup

- Platform secrets are kv-v2 entries at `secret/data/hope/<NAME>`, value in field `value` (CLI:
  `vault kv put -mount=secret hope/<NAME> value=-`). The platform storage credential is `secret/hope/platform/storage/minio`
  (JSON `{"accessKeyId","secretAccessKey"}` in field `value`).
- The registered names are the `vault-kv` descriptors in
  `packages/applications/src/services/settings-registry/descriptors/platform-secrets.descriptors.ts`, run through
  `toEnvVarName()`. `scripts/vault-seed-secrets.sh --dry-run --only <NAME>` confirms a name is registered before you write it;
  an unregistered name is never read.
- **Cache and pickup:** the API caches secrets for 300 s (`SECRETS_TTL_SEC`) and re-warms about every 150 s. An admin settings
  write publishes the Redis channel `arca:secrets:invalidate` (`SecretsInvalidationSubscriber`, wired by
  `SecretsModule.forRoot()`), which drops the entry on every node at once; a raw `vault kv put` waits for the next re-warm.
  KV changes need no API restart. Values mirrored in `hope-secrets` (read by the Python services at start) must be changed in
  both places and the consumers restarted.
- `JWT_SECRET_KEY` has its own page: [`../jwt-secret-rotation.md`](../jwt-secret-rotation.md). `API_KEY_PEPPER` must never be
  swapped outright: every issued API key dies at once and there is no staged rotation.
- Tenant BYO provider keys are not in Vault KV: they are encrypted with transit `hope-globalsetting` and stored in Postgres.
- Initial KV values: `scripts/generate-prod-secrets.sh` writes a gitignored mode-600 file; it generates
  `INTERNAL_ACCESS_TOKEN` and does not generate `API_GATEWAY_KEY`, which must be the raw value of an active API key or service
  account minted after the DB seed. Seeding: `scripts/vault-seed-secrets.sh --allow-non-dev --env-file ...` (idempotent; unset
  values are skipped, not written empty).
- Dynamic DB credentials exist only in dev/test: the gateway can lease `database/creds/hope-app-role`
  (`VaultLeaseRenewer`, `apps/api/src/vault-prisma.module.ts`). The cluster uses a static `DATABASE_URL` from `hope-secrets`.

## 2. Temporal payload encryption key

The harness API and Temporal worker envelope-encrypt every Temporal payload, so history held by the Temporal server and UI is
ciphertext.

| Piece | Name |
|---|---|
| Transit key | `transit/keys/hope-temporal`, created by the `vault-bootstrap` sidecar (non-exportable; do not enable deletion) |
| Policy | `hope-harness`: `update` on `transit/datakey/wrapped/hope-temporal` and `transit/decrypt/hope-temporal`, plus token `renew-self` / `lookup-self`. The live copy is the ConfigMap `hope-vault-policies` in the deployment repo's `vault.yaml`; the copy here is `infrastructure/docker/configs/vault/policies/hope-harness.hcl`. The two must stay identical |
| AppRole | `hope-harness`, `secret_id_ttl=720h`, **`secret_id_num_uses=0`** (must stay 0) |
| Process env | `VAULT_ADDR`, `HARNESS_VAULT_ROLE_ID`, `HARNESS_VAULT_SECRET_ID`; `HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION=on` (default) or `off` (dev/test only) |

Local dev: `infrastructure/docker/configs/vault/dev-init.sh` creates the key, policy and role and
`scripts/refresh-vault-creds.sh` writes the credentials to `.env.dev`; test: `test-init.sh` plus
`scripts/ensure-test-vault-creds.sh` / `scripts/test-setup.sh` write `.env.test`.

**Rotation:** `vault write -f transit/keys/hope-temporal/rotate`. New data keys are wrapped under the new version; old versions
stay decryptable, so existing histories keep replaying. Do NOT raise `min_decryption_version` above the oldest version still
referenced by a live or retained workflow history: older payloads then fail to decode and those workflows cannot replay.

## 3. GitLab CI to Vault (OIDC), opt-in

No long-lived `VAULT_TOKEN` in GitLab project settings: a job presents a short-lived, job-scoped GitLab ID token, and Vault's
JWT auth method (`auth/jwt-gitlab`, roles `hope-ci`, `hope-ci-deploy-<env>`) decides what it may read from the token's claims
(`.gitlab/ci/vault.yml`, `.gitlab/ci/vault-login.sh`, policies `infrastructure/docker/configs/vault/policies/hope-ci*.hcl`).
`VAULT_ADDR` is empty by default in CI, so no job calls Vault until an operator provisions this. The `vault-bootstrap` sidecar
does NOT create the auth method; it is a manual one-time step whose commands are in the header of `.gitlab/ci/vault.yml`.
Whether the dev Vault has it enabled is not verified. Two syntax traps:

- `bound_claims` is a map field: `bound_claims='{"project_path":"..."}'` on the command line is rejected; write the role config
  as JSON on stdin.
- Vault's glob matcher supports `*` only, no brace alternation: `"ref": "{staging,dev,v*}"` matches nothing. Use a JSON array;
  `bound_claims` matches if any element matches.

## 4. Gotchas

- Both ends of a shared secret must move together. A secret presented by one service and verified by another (for example
  `GUARDRAIL_SERVICE_TOKEN`) is an outage on that hop if only one side rotates.
- Never rotate a secret by editing a `.env` file. Committed env files carry placeholders only, and a value that must change
  without a restart is by definition not an env var (`.claude/rules/09-infrastructure-devops.md`, Configuration Tiers).
- `scripts/chaos/vault-drill.sh` still defaults to `VAULT_NAMESPACE=vault-system` (a retired HA design); it has not been adapted
  to `hope-vault` and must not be run as-is against the live Vault.
- The `vault-bootstrap` sidecar's hourly secret_id rotation reads `root_token` from Secret `hope-vault-init`. Revoking the root
  token stops rotation (the decision is recorded in `hope-v2-deployment` → `docs/vault-fresh-cluster-bootstrap.md`).

## Related

- [`../jwt-secret-rotation.md`](../jwt-secret-rotation.md) - `JWT_SECRET_KEY`'s rotation contract
- [`../../../infrastructure/single-deployment/vault/README.md`](../../../infrastructure/single-deployment/vault/README.md) - retired HA design, kept as a design record
- [`../../../.claude/rules/09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md) - cluster topology and configuration tiers
