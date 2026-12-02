#!/bin/bash
# E-11 (orchestrator, lab only): platform-default storage publicEndpoint -> http://admin.hope.invalid (or back with
# `revert`), as the bootstrap SUPER_ADMIN, the full row PUT back unchanged except publicEndpoint. Prints no secret.
# usage: storage-pub.sh set|revert|show
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; PORT=18871; B=http://127.0.0.1:$PORT/api/v1; MODE=${1:-show}
. /root/lab-secrets/values.env; export SU="$BOOTSTRAP_SUPER_ADMIN_USERNAME" SP="$BOOTSTRAP_SUPER_ADMIN_PASSWORD"
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-e11s.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$B" "$MODE" <<'PY'
import json,os,sys,urllib.request,urllib.error
b,mode=sys.argv[1:3]; BEFORE="/root/e11/storage-platform-before.json"
FIELDS=["provider","topology","endpoint","publicEndpoint","region","forcePathStyle","accountName","endpointSuffix","containerPrefix","credentialsRef"]
def call(method,path,body=None,tok=None,hdr=None):
    h={"Content-Type":"application/json"}; h.update(hdr or {})
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=method)
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e: sys.stderr.write("%s %s -> HTTP %s %s\n"%(method,path,e.code,e.read().decode()[:400])); sys.exit(1)
tok=call("POST","/auth/login",{"username":os.environ["SU"],"password":os.environ["SP"]})["token"]
cur=call("GET","/admin/tenants/storage/config/platform",tok=tok)
row=cur.get("data",cur) if isinstance(cur,dict) else cur
ver=row.get("_version", row.get("version"))
show=lambda r:{k:r.get(k) for k in FIELDS if k!="credentialsRef"}|{"credentialsRef_set":bool(r.get("credentialsRef")),"version":r.get("_version",r.get("version"))}
print("current:",json.dumps(show(row)))
if mode=="show": sys.exit(0)
if mode=="set":
    if not os.path.exists(BEFORE): json.dump({k:row.get(k) for k in FIELDS},open(BEFORE,"w"))
    body={k:row.get(k) for k in FIELDS if row.get(k) is not None}; body["publicEndpoint"]="http://admin.hope.invalid"
elif mode=="revert":
    before=json.load(open(BEFORE)); body={k:v for k,v in before.items() if v is not None}; body["publicEndpoint"]=before.get("publicEndpoint")
body["expectedVersion"]=int(ver)
res=call("PUT","/admin/tenants/storage/config/platform",body,tok,{"If-Match":'"%s"'%ver})
res=res.get("data",res); print("after:  ",json.dumps(show(res)))
eff=call("GET","/admin/tenants/storage/config/effective",tok=tok,hdr={"X-Tenant-Id":"50000000-0000-0000-0000-000000000001"})
eff=eff.get("data",eff); print("ArcaAI effective:",json.dumps({k:eff.get(k) for k in ("source","topology","provider","endpoint","publicEndpoint") if k in eff} or list(eff.keys())[:12]))
PY
