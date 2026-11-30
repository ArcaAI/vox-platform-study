#!/usr/bin/env sh
# Isolated TEST Vault dev-mode bootstrap.
#
# Trimmed twin of dev-init.sh, run inside the `vault-init-test` sidecar
# (tests/docker-compose.test.yml) against the standalone `hope-vault-test`
# container. Unlike dev, test only needs kv-v2 + transit + AppRole:
#   - no `database` engine (test uses PG_DYNAMIC_CREDS=false, static creds)
#   - no audit device (.env.test's VAULT_AUDIT_LOG_PATH is a host placeholder
#     file ensure-test-vault-creds.sh touches to stop VaultRotationWorker
#     ENOENT-ing — it was never wired to a real audit log for test)
#   - no KV placeholder seeding or k8s/CI policy-parity files (dev-only;
#     vault-seed-secrets.sh syncs real values from .env.test afterward)
#
# ORDERING DIFFERS FROM dev-init.sh ON PURPOSE: transit keys are created
# BEFORE the AppRole role here, so "can I read auth/approle/role/hope-app/role-id"
# is a true full-readiness signal. In dev-init.sh the role is created first and
# transit keys last, which only "works" because of incidental timing — test
# needs a real gate since ensure-test-vault-creds.sh polls exactly that field.
#
# Idempotent: each `vault ... || true` line tolerates a re-run.
set -eu

export VAULT_ADDR="${VAULT_ADDR:-http://127.0.0.1:8200}"
export VAULT_TOKEN="${VAULT_DEV_ROOT_TOKEN:-root}"

echo "[vault-init-test] waiting for Vault to be ready"
until vault status >/dev/null 2>&1; do sleep 1; done

echo "[vault-init-test] ensuring kv-v2 at path 'secret'"
vault secrets enable -path=secret -version=2 kv-v2 2>/dev/null || true
vault kv enable-versioning secret/ 2>/dev/null || true

echo "[vault-init-test] enabling transit at path 'transit'"
vault secrets enable -path=transit transit 2>/dev/null || true

echo "[vault-init-test] creating transit key 'hope-globalsetting'"
vault write -f transit/keys/hope-globalsetting 2>/dev/null || true
vault write transit/keys/hope-globalsetting/config \
  min_decryption_version=1 \
  deletion_allowed=false \
  exportable=false 2>/dev/null || true

echo "[vault-init-test] creating transit key 'hope-phi'"
vault write -f transit/keys/hope-phi 2>/dev/null || true
vault write transit/keys/hope-phi/config \
  min_decryption_version=1 \
  deletion_allowed=false \
  exportable=false 2>/dev/null || true

# Tenant checkpoints: AES wrap key for each archive's data key, and an Ed25519
# key that signs every archive header so a tampered or foreign file is refused.
echo "[vault-init-test] creating transit key 'hope-checkpoint'"
vault write -f transit/keys/hope-checkpoint 2>/dev/null || true
vault write transit/keys/hope-checkpoint/config \
  min_decryption_version=1 \
  deletion_allowed=false \
  exportable=false 2>/dev/null || true

echo "[vault-init-test] creating transit key 'hope-checkpoint-sign'"
vault write transit/keys/hope-checkpoint-sign type=ed25519 2>/dev/null || true
vault write transit/keys/hope-checkpoint-sign/config \
  deletion_allowed=false 2>/dev/null || true

# Temporal payload encryption (TASK-1108): the harness API + worker wrap a data key
# with this key and encrypt every Temporal payload locally (AES-256-GCM envelope).
# Dedicated key so its rotation and blast radius are independent of DB PHI columns.
# min_decryption_version=1 keeps every history written before a rotation decryptable.
echo "[vault-init-test] creating transit key 'hope-temporal'"
vault write -f transit/keys/hope-temporal type=aes256-gcm96 2>/dev/null || true
vault write transit/keys/hope-temporal/config \
  min_decryption_version=1 \
  deletion_allowed=false \
  exportable=false 2>/dev/null || true

echo "[vault-init-test] enabling AppRole auth"
vault auth enable approle 2>/dev/null || true

echo "[vault-init-test] writing hope-app policy"
vault policy write hope-app /vault/init/policies/hope-app.hcl

echo "[vault-init-test] creating hope-app role"
# Same dev-mode ergonomics as dev-init.sh (see that file for rationale).
# DO NOT copy these settings to any production AppRole role.
vault write auth/approle/role/hope-app \
  token_policies="hope-app" \
  token_ttl=1h \
  token_max_ttl=24h \
  secret_id_ttl=720h \
  secret_id_num_uses=0

echo "[vault-init-test] role_id (committable):"
vault read -field=role_id auth/approle/role/hope-app/role-id

# TASK-1108: dedicated AppRole for the harness API + Temporal worker. Policy grants
# ONLY datakey/decrypt on transit/hope-temporal. Same dev ergonomics as hope-app
# (reusable secret_id); DO NOT copy these settings to a production role.
echo "[vault-init-test] writing hope-harness policy + creating hope-harness role"
vault policy write hope-harness /vault/init/policies/hope-harness.hcl
vault write auth/approle/role/hope-harness \
  token_policies="hope-harness" \
  token_ttl=1h \
  token_max_ttl=24h \
  secret_id_ttl=720h \
  secret_id_num_uses=0

# TASK-1184 W5: dedicated AppRole for the batch-STT Temporal worker (STT_VAULT_ROLE_ID /
# STT_VAULT_SECRET_ID). Same grant as hope-harness: ONLY datakey/decrypt on
# transit/hope-temporal. Dev ergonomics as above; DO NOT copy to a production role.
echo "[vault-init-test] writing hope-stt policy + creating hope-stt role"
vault policy write hope-stt /vault/init/policies/hope-stt.hcl
vault write auth/approle/role/hope-stt \
  token_policies="hope-stt" \
  token_ttl=1h \
  token_max_ttl=24h \
  secret_id_ttl=720h \
  secret_id_num_uses=0

echo "[vault-init-test] OK"
