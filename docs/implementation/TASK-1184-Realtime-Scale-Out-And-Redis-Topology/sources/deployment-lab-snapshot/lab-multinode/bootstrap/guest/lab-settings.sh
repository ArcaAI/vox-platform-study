#!/bin/bash
# TASK-1184 W7: SYSTEM-tier lab settings an overlay cannot express (global-kv rows), written through
# the gateway's descriptor-checked lane PUT /api/v1/admin/settings/registry/:key as the lab's
# bootstrap super admin. Runs on lab-srv-1 as root (via gx.sh) once hope-api is up and seeded.
#   lab-settings.sh s   Profile S: sttStreaming.audioDurabilityLevel=none (until E-3 decides)
#   lab-settings.sh set <key> <json-value>   any SYSTEM registry key, e.g. set stt.streaming.maxConcurrent 300
#                       or set sttStreaming.audioDurabilityLevel '"local"' (E-3). Restart the consuming service
#                       when its descriptor reads the value at startup (stt.streaming.maxConcurrent: hope-stt).
#   lab-settings.sh m   Profile M: sttStreaming.audioDurabilityLevel=replica (WAITAOF 1 1).
#                       Run only once the Valkey replicas are connected (after E-11's Valkey step):
#                       with no replica every wait fails and acks stop (alert SttAudioAckDurabilityUnmet).
# Credentials come from /root/lab-secrets/values.env; nothing secret is printed.
set -euo pipefail
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
KEY=sttStreaming.audioDurabilityLevel
case "${1:-}" in s) VAL='"none"' ;; m) VAL='"replica"' ;; set) KEY=$2; VAL=$3 ;; *) echo "usage: lab-settings.sh s|m|set <key> <json>"; exit 2 ;; esac
. /root/lab-secrets/values.env
PORT=18868; B=http://127.0.0.1:$PORT/api/v1
kubectl -n hope-v2 port-forward svc/hope-api $PORT:8868 >/tmp/pf.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 20); do curl -s -o /dev/null "$B/health" && break; sleep 1; done
TOK=$(python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" <<'PY'
import json,sys,urllib.request
u,p,b=sys.argv[1:4]
r=urllib.request.Request(b+"/auth/login",data=json.dumps({"username":u,"password":p}).encode(),headers={"Content-Type":"application/json"})
print(json.load(urllib.request.urlopen(r))["token"])
PY
)
H=(-H "Authorization: Bearer $TOK" -H "Content-Type: application/json")
ver=$(curl -fsS "${H[@]}" "$B/admin/settings/registry/$KEY?scope=system" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("version") or "")')
body=$(python3 -c 'import json,sys; d={"value":json.loads(sys.argv[1]),"scope":"system"}; v=sys.argv[2]; d.update({"expectedVersion":int(v)} if v else {}); print(json.dumps(d))' "$VAL" "$ver")
code=$(curl -sS -o /tmp/ls.out -w "%{http_code}" -X PUT "${H[@]}" -d "$body" "$B/admin/settings/registry/$KEY"); if [ "$code" -ge 300 ]; then grep -q "No changes to write" /tmp/ls.out && echo "$KEY unchanged" || { echo "PUT $KEY -> HTTP $code: $(head -c 500 /tmp/ls.out)"; exit 1; }; fi
curl -fsS "${H[@]}" "$B/admin/settings/registry/$KEY?scope=system" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["key"], "=", d["value"], "source", d["sourceScope"], "version", d.get("version"))'
