#!/bin/bash
# TASK-1184 W7: lab tenant session cap (caveat #48). ENTERPRISE plan default maxConcurrentSessions = 150; experiments above
# 150 concurrent sessions in ONE tenant need a per-tenant override. Configuration (DB tier) through the admin API, as lab-admin.
# usage: lab-entitlement.sh set <maxConcurrentSessions> | clear | show   (tenant: ArcaAI 50000000-0000-0000-0000-000000000001)
# Runs on lab-srv-1. Revert = `clear` (DELETE the override: back to the plan default).
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18872; B=http://127.0.0.1:$PORT/api/v1
T=${TENANT:-50000000-0000-0000-0000-000000000001}
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-ent.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" "$T" "$@" <<'PY'
import json,sys,urllib.request,urllib.error
u,pw,b,t=sys.argv[1:5]; args=sys.argv[5:]
def req(m,path,body=None,tok=None,hdr=None,ok=(404,)):
    h={"Content-Type":"application/json"}; h.update(hdr or {})
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r); txt=resp.read().decode(); return resp,(json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        if e.code in ok: return None,None
        print(m,path,"HTTP",e.code,e.read().decode()[:400]); sys.exit(1)
tok=req("POST","/auth/login",{"username":u,"password":pw})[1]["token"]
path=f"/admin/entitlements/tenants/{t}/override"
resp,cur=req("GET",path,tok=tok)
etag=resp.headers.get("ETag") if resp else None
ver=(cur or {}).get("version")
if args[0]=="show": print("override",json.dumps({k:v for k,v in (cur or {}).items() if v is not None and k not in ("id","tenantId","createdAt","updatedAt")})); sys.exit(0)
if args[0]=="clear":
    if not cur: print("no override"); sys.exit(0)
    req("DELETE",path,tok=tok,hdr={"If-Match": etag or f'"{ver}"'}); print("override removed (inherits the plan default)"); sys.exit(0)
n=int(args[1])
_,new=req("PUT",path,{"maxConcurrentSessions":n},tok,{"If-Match": etag or (f'"{ver}"' if cur else '"0"')})
print("maxConcurrentSessions override",new.get("maxConcurrentSessions"),"version",new.get("version"))
_,snap=req("GET",f"/admin/entitlements/tenants/{t}",tok=tok)
print("effective",{k:v for k,v in (snap or {}).items() if 'oncurrent' in k} or json.dumps(snap)[:300])
PY
