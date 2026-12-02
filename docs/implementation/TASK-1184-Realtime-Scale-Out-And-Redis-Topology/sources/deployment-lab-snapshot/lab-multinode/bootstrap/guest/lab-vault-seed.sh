#!/bin/bash
# TASK-1184 W7: seed the lab Vault's platform KV (docs/vault-fresh-cluster-bootstrap.md §4.2-4.3) without
# the monorepo. Runs on lab-srv-1 as root (via gx.sh). The 23 names come from PLATFORM_SECRET_SETTINGS in
# the DEPLOYED hope-api image (listed 2026-11-21), so this follows the build that runs. Guarantees kept from
# hope-v2 scripts/vault-seed-secrets.sh: values travel on stdin only, output is NAME + status + length,
# an identical value is skipped (no new kv version), an absent value is skipped (never written empty).
#   lab-vault-seed.sh            seed (after minio-bootstrap, BEFORE hope-db-seed: API_KEY_PEPPER)
#   lab-vault-seed.sh gatewaykey <file>   write API_GATEWAY_KEY from a root-only file, then delete the file
set -euo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; umask 077
add() { grep -q "^$1=" $S/values.env || echo "$1=$(openssl rand -hex 32)" >> $S/values.env; }
add API_KEY_PEPPER; add GUARDRAIL_WINDOW_CACHE_KEY; add STORAGE_ACCESS_KEY_PEPPER; add WEBHOOK_SECRET_PEPPER
. $S/values.env
hs() { kubectl -n $N get secret hope-secrets -o jsonpath="{.data.$1}" | base64 -d; }
TOKEN=$(kubectl -n $N get secret hope-vault-init -o jsonpath='{.data.root_token}' | base64 -d)
put() { # put <kv path under hope/> <value>
  local n=$1 v=$2
  [ -n "$v" ] || { echo "SKIP  $n (no value)"; return; }
  local cur; cur=$(printf '%s\n' "$TOKEN" | kubectl -n $N exec -i hope-vault-0 -c vault -- sh -c 'read -r T; VAULT_TOKEN="$T" VAULT_ADDR=http://127.0.0.1:8200 vault kv get -mount=secret -field=value "hope/'"$n"'" 2>/dev/null' || true)
  if [ "$cur" = "$v" ]; then echo "SAME  $n (${#v} bytes)"; return; fi
  printf '%s\n%s' "$TOKEN" "$v" | kubectl -n $N exec -i hope-vault-0 -c vault -- sh -c 'read -r T; VAULT_TOKEN="$T" VAULT_ADDR=http://127.0.0.1:8200 vault kv put -mount=secret "hope/'"$n"'" value=- >/dev/null' && echo "WROTE $n (${#v} bytes)"; }
if [ "${1:-}" = gatewaykey ]; then put API_GATEWAY_KEY "$(cat "$2")"; shred -u "$2"; exit 0; fi
put JWT_SECRET_KEY "$JWT_SECRET_KEY"; put SESSION_SECRET_KEY "$SESSION_SECRET_KEY"; put API_KEY_PEPPER "$API_KEY_PEPPER"
put INTERNAL_ACCESS_TOKEN "$INTERNAL_ACCESS_TOKEN"; put GUARDRAIL_WINDOW_CACHE_KEY "$GUARDRAIL_WINDOW_CACHE_KEY"
put GUARDRAIL_SERVICE_TOKEN "$GUARDRAIL_SERVICE_TOKEN"; put HARNESS_SERVICE_TOKEN "$HARNESS_SERVICE_TOKEN"
put HARNESS_INTERNAL_SERVICE_TOKEN "$HARNESS_INTERNAL_SERVICE_TOKEN"
put REDIS_PASS "$REDIS_PASS"; put REDIS_SENTINEL_PASS "$REDIS_SENTINEL_PASS"
MA=$(hs MINIO_ACCESS_KEY); MS=$(hs MINIO_SECRET_KEY)
case "$MA" in pending-*) echo "minio-bootstrap has not written MINIO_* yet: run it first"; exit 1;; esac
put MINIO_ACCESS_KEY "$MA"; put MINIO_SECRET_KEY "$MS"; put S3_ACCESS_KEY "$MA"; put S3_SECRET_KEY "$MS"
put STORAGE_ACCESS_KEY_PEPPER "$STORAGE_ACCESS_KEY_PEPPER"; put WEBHOOK_SECRET_PEPPER "$WEBHOOK_SECRET_PEPPER"
put platform/storage/minio "$(printf '{"accessKeyId":"%s","secretAccessKey":"%s"}' "$MA" "$MS")"
for n in API_GATEWAY_KEY LM_STUDIO_API_TOKEN MQTT_PASS AZURE_STORAGE_CONNECTION_STRING AZURE_STORAGE_ACCOUNT_KEY HARNESS_CLAIM_CHECK_ACCESS_KEY HARNESS_CLAIM_CHECK_SECRET_KEY; do
  echo "SKIP  $n (not used in the lab CPU phase; API_GATEWAY_KEY is minted after hope-db-seed)"; done
