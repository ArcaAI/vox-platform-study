#!/bin/bash
# E-11 Vault fingerprint (before/after the window): counts + sha256 of mounts, auth, policies, transit keys, approle
# roles and every KV secret (data hashed in-pod). The root token goes via stdin into the pod; nothing secret is printed.
# usage: vault-fp.sh <pod>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; P=${1:-hope-vault-0}
kubectl -n hope-v2 get secret hope-vault-init -o jsonpath='{.data.root_token}' | base64 -d | kubectl -n hope-v2 exec -i $P -c vault -- sh -c '
read -r VAULT_TOKEN; export VAULT_TOKEN VAULT_ADDR=http://127.0.0.1:8200
h() { sha256sum | cut -c1-16; }
echo "mounts   $(vault secrets list -format=json | grep -o "\"type\": \"[^\"]*\"\|^  \"[^\"]*/\"" | sort | tr -d "\n" | h)  $(vault secrets list | tail -n +3 | wc -l)"
echo "auth     $(vault auth list | tail -n +3 | awk "{print \$1,\$2}" 2>/dev/null | sort | h)  $(vault auth list | tail -n +3 | wc -l)"
pol=$(vault policy list | grep -v "^root$"); echo "policies $(for p in $pol; do vault policy read $p; done | h)  $(echo "$pol" | wc -l)"
for m in $(vault secrets list | awk "\$2==\"transit\"{print \$1}"); do ks=$(vault list -format=json ${m}keys 2>/dev/null | tr -d "[]\" ," ); echo "transit $m $(for k in $ks; do vault read -format=json ${m}keys/$k | grep -E "latest_version|\"type\"|creation_time" ; done | h)  $(echo $ks | wc -w) keys"; done
r=$(vault list -format=json auth/approle/role 2>/dev/null | tr -d "[]\" ,"); echo "approle  $(for x in $r; do echo $x; vault read -format=json auth/approle/role/$x | grep -v "\"lease\|request_id\|warnings"; vault read -field=role_id auth/approle/role/$x/role-id; done | h)  $(echo $r | wc -w) roles"
walk() { for k in $(vault kv list -format=json "$1" 2>/dev/null | tr -d "[]\" ,"); do case $k in */) walk "$1$k";; *) echo "$1$k";; esac; done; }
for m in $(vault secrets list | awk "\$2==\"kv\"{print \$1}"); do keys=$(walk $m); echo "kv $m $(for k in $keys; do echo $k; vault kv get -format=json $k | sed -n "/\"data\": {/,/}/p" | head -200; done | h)  $(echo $keys | wc -w) secrets"; done
'
