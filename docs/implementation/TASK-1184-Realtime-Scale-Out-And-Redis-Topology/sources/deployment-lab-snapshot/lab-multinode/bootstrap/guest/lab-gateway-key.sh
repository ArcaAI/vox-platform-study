#!/bin/bash
# TASK-1184 W7: mint API_GATEWAY_KEY (docs/vault-fresh-cluster-bootstrap.md §4.4 step 1) on the lab: a
# SERVICE_ACCOUNT ApiKey with scope internal:stt:worker on the SYSTEM tenant (as the dev seed does), created as the lab bootstrap SUPER_ADMIN through
# POST /api/v1/admin/api-keys, written into hope-secrets AND Vault KV, then STT restarted. The raw key
# goes from the API response to root-only files and stdin only; it is never printed. Runs on lab-srv-1.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18868; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-gk.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null; rm -f /tmp/gk.*' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" > /tmp/gk.key <<'PY'
import json,sys,urllib.request,urllib.error
u,p,b=sys.argv[1:4]
def call(path, body, tok=None):
    h={"Content-Type":"application/json"}
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode(),headers=h,method="POST")
    try:
        return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        sys.stderr.write("%s -> HTTP %s %s\n" % (path, e.code, e.read().decode()[:600])); sys.exit(1)
tok=call("/auth/login",{"username":u,"password":p})["token"]
res=call("/admin/api-keys",{"keyName":"lab-stt-gateway","keyType":"SERVICE_ACCOUNT","scopes":["internal:stt:worker"],"tenantId":"00000000-0000-0000-0000-000000000000","description":"TASK-1184 lab: API_GATEWAY_KEY for hope-stt"},tok)
sys.stderr.write("created ApiKey id=%s type=%s scopes=%s\n"%(res["apiKey"].get("id"),res["apiKey"].get("keyType"),res["apiKey"].get("scopes")))
sys.stdout.write(res["rawKey"])
PY
[ -s /tmp/gk.key ] || { echo "no key returned"; exit 1; }
python3 -c 'import json,sys; print(json.dumps({"stringData":{"API_GATEWAY_KEY":open(sys.argv[1]).read()}}))' /tmp/gk.key > /tmp/gk.patch
kubectl -n $N patch secret hope-secrets --type merge --patch-file /tmp/gk.patch >/dev/null && echo "hope-secrets API_GATEWAY_KEY set ($(wc -c </tmp/gk.key) bytes)"
cp /tmp/gk.key $S/gk.tmp && bash /root/lab-vault-seed.sh gatewaykey $S/gk.tmp
kubectl -n $N rollout restart deploy/hope-stt >/dev/null && echo "hope-stt restarted"
