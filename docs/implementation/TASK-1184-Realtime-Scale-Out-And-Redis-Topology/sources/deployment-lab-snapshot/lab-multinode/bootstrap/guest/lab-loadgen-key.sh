#!/bin/bash
# TASK-1184 W7: the load driver's credential. An SDK ApiKey on the seeded ArcaAI customer tenant
# (50000000-0000-0000-0000-000000000001, placeholder data only) with scopes stt:transcription:write/read,
# created by the lab bootstrap SUPER_ADMIN. Written to root-only /root/lab-secrets/loadgen.env as
# HOPE_API_KEY=...; relay it to lab-load with bootstrap/pve/relay.sh. Never printed. Runs on lab-srv-1.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18869; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-lk.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" > $S/loadgen.env <<'PY'
import json,sys,urllib.request,urllib.error
u,p,b=sys.argv[1:4]
def call(path, body, tok=None):
    h={"Content-Type":"application/json"}
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode(),headers=h,method="POST")
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        sys.stderr.write("%s -> HTTP %s %s\n" % (path, e.code, e.read().decode()[:600])); sys.exit(1)
tok=call("/auth/login",{"username":u,"password":p})["token"]
res=call("/admin/api-keys",{"keyName":"lab-loadgen","keyType":"SDK","tenantId":"50000000-0000-0000-0000-000000000001","scopes":["stt:transcription:write","stt:transcription:read"],"description":"TASK-1184 lab load driver (lab-load)"},tok)
sys.stderr.write("created ApiKey id=%s type=%s tenant=%s scopes=%s expires=%s\n"%(res["apiKey"].get("id"),res["apiKey"].get("keyType"),res["apiKey"].get("tenantId"),res["apiKey"].get("scopes"),res["apiKey"].get("expiresAt")))
sys.stdout.write("HOPE_API_KEY=%s\n" % res["rawKey"])
PY
echo "loadgen.env written ($(wc -c < $S/loadgen.env) bytes)"
