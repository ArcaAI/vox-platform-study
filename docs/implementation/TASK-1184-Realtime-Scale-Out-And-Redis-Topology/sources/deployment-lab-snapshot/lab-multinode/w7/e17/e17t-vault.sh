#!/bin/bash
# TASK-1184 E-17 T (OD-W7-50, owner "Yes, option (a)" via orchestrator, and the owner's own "Yes, create it" in the L-LAB session
# 2026-11-25): in LAB Vault only, the hope-stt AppRole for the batch-STT Temporal worker's payload codec. Runs on lab-srv-1.
#  - policy hope-stt = hope-v2 dev-2.3 infrastructure/docker/configs/vault/policies/hope-stt.hcl verbatim (transit datakey/wrapped +
#    decrypt on hope-temporal, token renew/lookup self; nothing else); role params as base/vault.yaml provision_harness_surface.
#  - canary: log in as hope-stt, generate a wrapped data key on hope-temporal; also a NEGATIVE check (kv read must be denied).
#  - k8s Secret hope-stt-vault-approle {STT_VAULT_ROLE_ID, STT_VAULT_SECRET_ID}; copy /root/lab-secrets/stt-vault-approle.env (0600).
# Prints status lines only; no token, role id or secret id ever reaches stdout. Idempotent: refuses if the Secret already exists.
set -euo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2
kubectl -n $NS get secret hope-stt-vault-approle >/dev/null 2>&1 && { echo "Secret hope-stt-vault-approle exists: nothing to do"; exit 0; }
POL='path "transit/datakey/wrapped/hope-temporal" {
  capabilities = ["update"]
}
path "transit/decrypt/hope-temporal" {
  capabilities = ["update"]
}
path "auth/token/renew-self" {
  capabilities = ["update"]
}
path "auth/token/lookup-self" {
  capabilities = ["read"]
}'
OUT=$( { kubectl -n $NS get secret hope-vault-init -o jsonpath='{.data.root_token}' | base64 -d; echo; printf '%s\n' "$POL"; } | kubectl -n $NS exec -i hope-vault-0 -c vault -- sh -c '
  read -r VAULT_TOKEN; export VAULT_TOKEN VAULT_ADDR=http://127.0.0.1:8200; cat > /tmp/hope-stt.hcl
  vault read transit/keys/hope-temporal >/dev/null 2>&1 || { echo "ERR transit key hope-temporal missing"; exit 1; }
  vault policy write hope-stt /tmp/hope-stt.hcl >/dev/null && echo "STATUS policy hope-stt written"; rm -f /tmp/hope-stt.hcl
  vault write auth/approle/role/hope-stt token_policies=hope-stt token_ttl=1h token_max_ttl=24h secret_id_ttl=720h secret_id_num_uses=0 >/dev/null && echo "STATUS approle role hope-stt written"
  RID=$(vault read -field=role_id auth/approle/role/hope-stt/role-id); SID=$(vault write -f -field=secret_id auth/approle/role/hope-stt/secret-id)
  unset VAULT_TOKEN
  T=$(vault write -field=token auth/approle/login role_id="$RID" secret_id="$SID")
  VAULT_TOKEN=$T vault write -f -field=ciphertext transit/datakey/wrapped/hope-temporal bits=256 2>/dev/null | grep -q "^vault:v" && echo "STATUS canary OK: hope-stt generated a wrapped data key on hope-temporal" || { echo "ERR canary failed"; exit 1; }
  VAULT_TOKEN=$T vault write -f transit/datakey/wrapped/hope-vault-autounseal >/dev/null 2>&1 && echo "ERR negative check: other transit key allowed" || echo "STATUS negative check OK: other transit key denied"
  VAULT_TOKEN=$T vault kv list secret/ >/dev/null 2>&1 && echo "ERR negative check: kv allowed" || echo "STATUS negative check OK: kv denied"
  VAULT_TOKEN=$T vault token revoke -self >/dev/null 2>&1 || true
  echo "CRED $RID $SID"')
echo "$OUT" | grep -E '^(STATUS|ERR)'
echo "$OUT" | grep -q '^ERR' && exit 1
read -r _ RID SID <<<"$(echo "$OUT" | grep '^CRED')"; [ -n "$RID" ] && [ -n "$SID" ] || { echo "ERR no credentials"; exit 1; }
kubectl -n $NS create secret generic hope-stt-vault-approle --from-literal=STT_VAULT_ROLE_ID="$RID" --from-literal=STT_VAULT_SECRET_ID="$SID" >/dev/null && echo "STATUS Secret hope-stt-vault-approle created"
kubectl -n $NS label secret hope-stt-vault-approle lab.hope/delta=e17-odw750 >/dev/null
umask 077; printf 'STT_VAULT_ROLE_ID=%s\nSTT_VAULT_SECRET_ID=%s\n' "$RID" "$SID" > /root/lab-secrets/stt-vault-approle.env; echo "STATUS /root/lab-secrets/stt-vault-approle.env written (0600)"
unset RID SID OUT
