#!/bin/bash
# TASK-1184 W7 (OD-W7-5): stand-in Transit seal Vault for the lab's Profile M Vault (auto-unseal).
# Runs on lab-load (10.10.1.80) as root, outside the k3s cluster. Lab only: Shamir 1 of 1, and the
# unseal key sits in /root/lab-secrets on this VM so a reboot can unseal (a real hospital seal Vault
# is Shamir-unsealed by two named people; data-tier-ha README §7 Q3).
#   seal-vault.sh install   binary (sha256 vs HashiCorp's SHA256SUMS), config, systemd unit, TLS key + CSR
#   seal-vault.sh csr       print the CSR (public) for lab-ca.sh sign
#   seal-vault.sh cert      read the signed cert + CA on stdin (cert first, then CA), start Vault
#   seal-vault.sh setup     init 1/1, unseal, transit key + policy, orphan periodic token -> /root/lab-secrets/seal-token
#   seal-vault.sh unseal    unseal after a reboot
# Never prints a key or token.
set -euo pipefail
umask 077
V=1.18.3; S=/root/lab-secrets; C=/etc/seal-vault; DATA=/var/lib/seal-vault
export VAULT_ADDR=https://10.10.1.80:8200 VAULT_CACERT=$C/ca.crt
mkdir -p "$S" "$C" "$DATA"
case "$1" in
  install)
    command -v unzip >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -q unzip >/dev/null
    t=$(mktemp -d); cd "$t"
    curl -fsSLO "https://releases.hashicorp.com/vault/$V/vault_${V}_linux_amd64.zip"
    curl -fsSLO "https://releases.hashicorp.com/vault/$V/vault_${V}_SHA256SUMS"
    grep "vault_${V}_linux_amd64.zip" "vault_${V}_SHA256SUMS" | sha256sum -c -
    unzip -o -q "vault_${V}_linux_amd64.zip" -d /usr/local/bin; cd /; rm -rf "$t"
    vault version
    [ -f "$C/tls.key" ] || openssl genrsa -out "$C/tls.key" 2048 2>/dev/null
    openssl req -new -key "$C/tls.key" -subj "/CN=lab-load seal vault" -out "$C/tls.csr"
    cat > "$C/seal-vault.hcl" <<HCL
storage "file" { path = "$DATA" }
listener "tcp" {
  address       = "10.10.1.80:8200"
  tls_cert_file = "$C/tls.crt"
  tls_key_file  = "$C/tls.key"
}
api_addr      = "https://10.10.1.80:8200"
disable_mlock = true
ui            = false
HCL
    cat > /etc/systemd/system/seal-vault.service <<UNIT
[Unit]
Description=TASK-1184 lab stand-in Transit seal Vault (lab only)
After=network-online.target
[Service]
ExecStart=/usr/local/bin/vault server -config=$C/seal-vault.hcl
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT
    systemctl daemon-reload; echo "installed" ;;
  csr) cat "$C/tls.csr" ;;
  cert)
    awk -v c="$C" 'BEGIN{f=c"/tls.crt"} /BEGIN CERT/{n++} {print > (n<=1 ? c"/tls.crt" : c"/ca.crt")}'
    chmod 600 "$C"/tls.crt "$C"/ca.crt
    openssl verify -CAfile "$C/ca.crt" "$C/tls.crt"
    systemctl enable --now seal-vault >/dev/null 2>&1; sleep 3; vault status -format=json | python3 -c 'import json,sys; d=json.load(sys.stdin); print("initialized",d["initialized"],"sealed",d["sealed"])' || true ;;
  setup)
    if [ ! -f "$S/seal-init.json" ]; then
      vault operator init -key-shares=1 -key-threshold=1 -format=json > "$S/seal-init.json"
    fi
    key=$(python3 -c 'import json;print(json.load(open("/root/lab-secrets/seal-init.json"))["unseal_keys_b64"][0])')
    vault operator unseal "$key" >/dev/null
    export VAULT_TOKEN=$(python3 -c 'import json;print(json.load(open("/root/lab-secrets/seal-init.json"))["root_token"])')
    vault secrets list -format=json | grep -q '"transit/"' || vault secrets enable transit >/dev/null
    vault read transit/keys/hope-vault-autounseal >/dev/null 2>&1 || vault write -f transit/keys/hope-vault-autounseal >/dev/null
    vault policy write hope-autounseal - >/dev/null <<POL
path "transit/encrypt/hope-vault-autounseal" { capabilities = ["update"] }
path "transit/decrypt/hope-vault-autounseal" { capabilities = ["update"] }
POL
    if [ ! -s "$S/seal-token" ]; then
      vault token create -orphan -period=768h -policy=hope-autounseal -display-name=hope-lab-autounseal -field=token > "$S/seal-token"
    fi
    VAULT_TOKEN=$(cat "$S/seal-token") vault write -field=ciphertext transit/encrypt/hope-vault-autounseal plaintext=$(echo -n roundtrip | base64) > /tmp/ct
    VAULT_TOKEN=$(cat "$S/seal-token") vault write -field=plaintext transit/decrypt/hope-vault-autounseal ciphertext=$(cat /tmp/ct) | base64 -d | grep -q roundtrip && echo "transit round-trip OK"; rm -f /tmp/ct
    vault status | grep -E 'Initialized|Sealed|Version' ;;
  unseal)
    key=$(python3 -c 'import json;print(json.load(open("/root/lab-secrets/seal-init.json"))["unseal_keys_b64"][0])')
    vault operator unseal "$key" >/dev/null; vault status | grep -E 'Sealed' ;;
  *) echo "usage: seal-vault.sh install|csr|cert|setup|unseal"; exit 2 ;;
esac
