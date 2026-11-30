#!/bin/bash
# TASK-1184 W7 (OD-W7-11a): LM Studio's preload plan comes from each model's SYSTEM catalogue serving profile
# (`_metadata.serving.gpuSplit`). The seeded dev layout pins gemma + granite to GPU 1 and disables GPU 0
# (dev: 2 cards on one node). A lab GPU node has ONE card (index 0), so that layout disables it and the models
# load on CPU (measured 2026-11-21: 2 MiB VRAM, 12.4 GiB RSS). This sets priority [0], no disabled GPUs, on
# the SYSTEM rows through PATCH /api/v1/admin/ai-models/:id (If-Match), then restarts LM Studio.
# Configuration (DB tier), not code. Revert: the same call with priority [1], disabledGpus [0]. Note: the DTO refuses an empty disabledGpus list, so it is omitted.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18870; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-lm.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
IDS=$(kubectl -n $N exec hope-postgres-0 -- psql -U postgres -d hope -XAtc "select id||' '||slug from core.\"AiModel\" where \"tenantId\"='00000000-0000-0000-0000-000000000000' and slug in ('lms-gemma-4-e2b-it-qat','granite-guardian-4.1-8b') and \"resourceStatus\"='ENABLED'")
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" "$IDS" <<'PY'
import json,sys,urllib.request,urllib.error
u,p,b,ids=sys.argv[1:5]
def req(m,path,body=None,tok=None,hdr=None):
    h={"Content-Type":"application/json"}; h.update(hdr or {})
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r); return resp, json.load(resp)
    except urllib.error.HTTPError as e: print(path,"HTTP",e.code,e.read().decode()[:400]); sys.exit(1)
tok=req("POST","/auth/login",{"username":u,"password":p})[1]["token"]
for line in ids.split("\n"):
    mid,slug=line.split(" ",1)
    resp,cur=req("GET",f"/admin/ai-models/{mid}",tok=tok)
    ver=cur.get("version") or cur.get("_version"); etag=resp.headers.get("ETag")
    before=((cur.get("metaData") or cur.get("_metadata") or {}).get("serving") or {}).get("gpuSplit")
    hdr={"If-Match":etag} if etag else {"If-Match":'"%s"' % ver}
    # disabledGpus is omitted (the DTO refuses an empty list): no GPU disabled on a 1-GPU node.
    resp,new=req("PATCH",f"/admin/ai-models/{mid}",{"expectedVersion":ver,"serving":{"gpuSplit":{"strategy":"priorityOrder","priority":[0]}}},tok,hdr)
    after=((new.get("metaData") or new.get("_metadata") or {}).get("serving") or {}).get("gpuSplit")
    print(slug,"gpuSplit before",before,"after",after)
PY
kubectl -n $N rollout restart deploy/hope-lmstudio >/dev/null && echo "hope-lmstudio restarted"
