#!/bin/bash
# TASK-1184 W7 E-11 close-out: undo lab-e11-clinician.sh (planned at creation, owner "Lab test clinician"; orchestrator
# "remove it now", 2026-11-26). As the lab bootstrap SUPER_ADMIN on tenant ArcaAI: revoke the AI_DOCUMENTATION grant for
# the synthetic patient e11-lab-patient-001 (PATCH :id/revoke, If-Match), disable then soft-delete user e11-lab-clinician
# (POST /admin/users/bulk-actions), check its login now fails, then delete the credential files on lab-srv-1 (and
# lab-load: run `rm -f /root/lab-secrets/e11-clinician.env` there). Nothing secret is printed. Runs on lab-srv-1.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18871; B=http://127.0.0.1:$PORT/api/v1
TENANT=50000000-0000-0000-0000-000000000001; UID_=01a21663-44e3-7601-b78f-7aa22b582877; GRANT=01a21663-4544-7bac-bdee-adaf732334dc
. $S/values.env; . $S/e11-clinician.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-e11r.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
export SU="$BOOTSTRAP_SUPER_ADMIN_USERNAME" SP="$BOOTSTRAP_SUPER_ADMIN_PASSWORD" CU="$HOPE_CLINICIAN_USERNAME" CP="$HOPE_CLINICIAN_PASSWORD" CK="$HOPE_CLINICIAN_TENANT_KEY"
python3 - "$B" "$TENANT" "$UID_" "$GRANT" <<'PY'
import json,os,sys,urllib.request,urllib.error
b,tenant,uid,grant=sys.argv[1:5]
def call(method,path,body=None,tok=None,hdr=None,tenant_hdr=True,allow=()):
    h={"Content-Type":"application/json"}
    if tok: h["Authorization"]="Bearer "+tok
    if tenant_hdr: h["X-Tenant-Id"]=tenant
    h.update(hdr or {})
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=method)
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        if e.code in allow: return {"_http":e.code}
        sys.stderr.write("%s %s -> HTTP %s %s\n"%(method,path,e.code,e.read().decode()[:400])); sys.exit(1)
su=call("POST","/auth/login",{"username":os.environ["SU"],"password":os.environ["SP"]},tenant_hdr=False)["token"]
ex=call("GET","/admin/consent-grants?externalPatientId=e11-lab-patient-001",None,su)
items=ex.get("items") or ex.get("data") or (ex if isinstance(ex,list) else [])
g=[x for x in items if x.get("id")==grant]
if not g: print("grant: not found"); 
elif g[0].get("revokedAt"): print("grant: already revoked", g[0]["revokedAt"])
else:
    v=g[0].get("version") or g[0].get("_version")
    r=call("PATCH","/admin/consent-grants/%s/revoke"%grant,{"reason":"TASK-1184 E-11 lab test finished","expectedVersion":v},su,{"If-Match":'"%s"'%v})
    print("grant revoked:", r.get("id"), "revokedAt", r.get("revokedAt"))
for act in ("disable","delete"):
    r=call("POST","/admin/users/bulk-actions",{"action":act,"ids":[uid]},su)
    print("user", act, json.dumps(r.get("results", r))[:200])
t=call("POST","/auth/login",{"username":os.environ["CU"],"password":os.environ["CP"],"tenantKey":os.environ["CK"]},tenant_hdr=False,allow=(400,401,403,404))
print("clinician login after:", "HTTP %s (refused, as expected)"%t["_http"] if "_http" in t else "STILL WORKS")
PY
rm -f $S/e11-clinician.env; echo "lab-srv-1 e11-clinician.env removed: $([ -e $S/e11-clinician.env ] && echo no || echo yes)"
