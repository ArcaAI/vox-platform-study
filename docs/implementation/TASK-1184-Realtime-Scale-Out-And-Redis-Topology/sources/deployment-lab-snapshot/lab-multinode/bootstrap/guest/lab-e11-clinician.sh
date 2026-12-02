#!/bin/bash
# TASK-1184 W7 E-11 (owner "Lab test clinician", L-LAB session 2026-11-26): the identity for the consultation-bound
# playback driver (w7/e4-probe/consult-playback.ts). On the seeded ArcaAI customer tenant (placeholder data only):
#   1. a lab-only test user `e11-lab-clinician`, role DOCTOR, department General Medicine, a generated password;
#   2. ONE AI_DOCUMENTATION consent grant for the SYNTHETIC patient id `e11-lab-patient-001`, recorded by the lab
#      bootstrap SUPER_ADMIN, a person (D-3: consent is never recorded by a machine identity);
#   3. a login check as the new user (the token is not kept).
# Credentials go to root-only /root/lab-secrets/e11-clinician.env (username, password, tenant key); relay it to lab-load with
# bootstrap/pve/relay.sh. Nothing secret is printed. REMOVE after E-11: deactivate the user, revoke the grant
# (ids printed at the end). Runs on lab-srv-1.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18870; B=http://127.0.0.1:$PORT/api/v1
TENANT=50000000-0000-0000-0000-000000000001; ROLE_DOCTOR=00000000-0000-0000-0000-000000000010; DEPT=70000000-0000-0000-0001-000000000001
. $S/values.env
[ -s $S/e11-clinician.env ] || { printf 'HOPE_CLINICIAN_USERNAME=e11-lab-clinician\nHOPE_CLINICIAN_PASSWORD=%s\n' "$(openssl rand -base64 30 | tr -d '\n/+=')Aa1!" > $S/e11-clinician.env; }
grep -q '^HOPE_CLINICIAN_TENANT_KEY=' $S/e11-clinician.env || echo 'HOPE_CLINICIAN_TENANT_KEY=ARCAAI' >> $S/e11-clinician.env
. $S/e11-clinician.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-e11c.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
export SU="$BOOTSTRAP_SUPER_ADMIN_USERNAME" SP="$BOOTSTRAP_SUPER_ADMIN_PASSWORD" CU="$HOPE_CLINICIAN_USERNAME" CP="$HOPE_CLINICIAN_PASSWORD" CK="$HOPE_CLINICIAN_TENANT_KEY"
python3 - "$B" "$TENANT" "$ROLE_DOCTOR" "$DEPT" <<'PY'
import json,os,sys,urllib.request,urllib.error
b,tenant,role,dept=sys.argv[1:5]
def call(method, path, body=None, tok=None, tenant_hdr=True, ok404=False):
    h={"Content-Type":"application/json"}
    if tok: h["Authorization"]="Bearer "+tok
    if tenant_hdr: h["X-Tenant-Id"]=tenant
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=method)
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e:
        txt=e.read().decode()[:600]
        if ok404 and e.code in (404,409): return {"_http":e.code,"_body":txt}
        sys.stderr.write("%s %s -> HTTP %s %s\n" % (method, path, e.code, txt)); sys.exit(1)
su=call("POST","/auth/login",{"username":os.environ["SU"],"password":os.environ["SP"]},tenant_hdr=False)["token"]
u=call("POST","/admin/users",{"username":os.environ["CU"],"password":os.environ["CP"],"email":"e11-lab-clinician@lab.invalid","roleId":role,"departmentId":dept,"isPrimaryDepartment":True},su,ok404=True)
uid=u.get("id") or (u.get("user") or {}).get("id")
print("user:", uid or ("exists/conflict HTTP %s" % u.get("_http")))
ex=call("GET","/admin/consent-grants?externalPatientId=e11-lab-patient-001",None,su)
items=ex.get("items") or ex.get("data") or (ex if isinstance(ex,list) else [])
live=[x for x in items if x.get("purpose")=="AI_DOCUMENTATION" and not x.get("revokedAt")]
g=live[0] if live else call("POST","/admin/consent-grants",{"externalPatientId":"e11-lab-patient-001","purpose":"AI_DOCUMENTATION","grantMethod":"VERBAL_ATTESTED","evidenceRef":"TASK-1184 E-11 lab test, synthetic patient"},su)
print("consent grant:", g.get("id"), g.get("purpose"), g.get("externalPatientId"))
t=call("POST","/auth/login",{"username":os.environ["CU"],"password":os.environ["CP"],"tenantKey":os.environ["CK"]},tenant_hdr=False)
print("clinician login:", "OK" if t.get("token") else "NO TOKEN", "tenant", (t.get("user") or {}).get("tenantId"), "roles", [r.get("name") if isinstance(r,dict) else r for r in (t.get("user") or {}).get("roles",[])][:4])
PY
echo "e11-clinician.env: $(wc -l < $S/e11-clinician.env) lines (not printed)"
