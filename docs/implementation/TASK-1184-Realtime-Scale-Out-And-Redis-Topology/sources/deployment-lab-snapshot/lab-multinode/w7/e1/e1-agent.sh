#!/bin/bash
# TASK-1184 W7 E-1 (OD-W7-16a): the lab STT agent that routes realtime sessions to the vLLM ASR pool.
# Copies the vLLM-specific agent `realtime-transcription-vllm` (Global playground, seeded) into the ArcaAI tenant as
# `lab-realtime-transcription-vllm`, pointing at the lab model row `lab-whisper-large-v3-turbo-vllm`, then validates and
# publishes it. The load driver names it by slug (HOPE_STT_AGENT_SLUG). Platform admin acting in a tenant = `x-tenant-id`.
# usage (lab-srv-1): e1-agent.sh [create|show|english]. `english` branches a new version with decoding languageMode `en`,
# codeSwitching false (the copied ML/EN code-switch settings make the public English base model run away to the token cap). Revert: deprecate + archive the slug in ArcaAI (admin console or API).
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18873; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-e1a.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" "${1:-create}" <<'PY'
import json,sys,urllib.request,urllib.error
u,pw,b,action=sys.argv[1:5]
GLOBAL='50000000-0000-0000-0000-000000000000'; ARCA='50000000-0000-0000-0000-000000000001'
SRC='realtime-transcription-vllm'; DST='lab-realtime-transcription-vllm'; MODEL='lab-whisper-large-v3-turbo-vllm'
def req(m,path,body=None,tok=None,tenant=None,hdr=None):
    h={"Content-Type":"application/json"}; h.update(hdr or {})
    if tok: h["Authorization"]="Bearer "+tok
    if tenant: h["x-tenant-id"]=tenant
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r); t=resp.read().decode(); return resp,(json.loads(t) if t else {})
    except urllib.error.HTTPError as e: print(m,path,"HTTP",e.code,e.read().decode()[:700]); sys.exit(1)
tok=req("POST","/auth/login",{"username":u,"password":pw})[1]["token"]
def items(x): return x if isinstance(x,list) else (x.get('items') or x.get('data') or [])
mine=[a for a in items(req("GET","/admin/agents?task=SPEECH_TO_TEXT",tok=tok,tenant=ARCA)[1]) if a.get('slug')==DST]
if action=="english":
    cur=[a for a in mine if a.get('isActive')][0]
    _,nv=req("POST",f"/admin/agents/{cur['id']}/versions",{},tok=tok,tenant=ARCA); print("branched",nv.get('id'),'v',nv.get('versionNumber'),nv.get('status'))
    params=dict(nv.get('parameters') or {}); dec=dict(params.get('decoding') or {}); dec.update({"languageMode":"en","codeSwitching":False}); params['decoding']=dec
    resp,cur2=req("GET",f"/admin/agents/{nv['id']}",tok=tok,tenant=ARCA); etag=resp.headers.get('ETag') or f'"{cur2.get("version") or cur2.get("_version")}"'
    _,pv=req("PATCH",f"/admin/agents/{nv['id']}",{"parameters":params},tok=tok,tenant=ARCA,hdr={"If-Match":etag}); print("patched decoding",json.dumps((pv.get('parameters') or {}).get('decoding')))
    _,v=req("POST",f"/admin/agents/{nv['id']}/validate",{},tok=tok,tenant=ARCA); print("validate",v.get('status'))
    resp,cur3=req("GET",f"/admin/agents/{nv['id']}",tok=tok,tenant=ARCA); etag=resp.headers.get('ETag') or f'"{cur3.get("version") or cur3.get("_version")}"'
    _,pub=req("POST",f"/admin/agents/{nv['id']}/publish",{},tok=tok,tenant=ARCA,hdr={"If-Match":etag}); print("publish",pub.get('status'),pub.get('isActive'),'v',pub.get('versionNumber')); sys.exit(0)
if action=="show" or mine:
    for a in mine: print("exists",a.get('id'),a.get('status'),a.get('versionNumber'),'model',a.get('modelId') or (a.get('model') or {}).get('slug'))
    if action=="show" or any(a.get('status')=='PUBLISHED' for a in mine): sys.exit(0)
src=[a for a in items(req("GET","/admin/agents?task=SPEECH_TO_TEXT",tok=tok,tenant=GLOBAL)[1]) if a.get('slug')==SRC]
if not src: print("source agent not found in Global"); sys.exit(1)
s=src[0]
_,model=req("GET",f"/admin/ai-models/slug/{MODEL}",tok=tok)
body={"slug":DST,"name":"LAB realtime transcription on vLLM (TASK-1184 E-1)","description":"Lab-only: "+SRC+" copied into ArcaAI, on the lab vLLM row (public whisper-large-v3-turbo, OD-W7-16a).",
      "task":"SPEECH_TO_TEXT","modelId":model['id'],"fallbacks":[],"instruction":s.get('instruction') or {},"parameters":s.get('parameters') or {},"tags":["tier:lab","ticket:task-1184","experiment:e-1"]}
if not mine:
    _,a=req("POST","/admin/agents",body,tok=tok,tenant=ARCA); print("created",a.get('id'),a.get('status'))
else: a=mine[0]
_,v=req("POST",f"/admin/agents/{a['id']}/validate",{},tok=tok,tenant=ARCA); print("validate",v.get('status'),json.dumps(v.get('validationReport') or v.get('findings') or '')[:400])
resp,cur=req("GET",f"/admin/agents/{a['id']}",tok=tok,tenant=ARCA)
etag=resp.headers.get('ETag') or f'"{cur.get("version") or cur.get("_version")}"'
_,pub=req("POST",f"/admin/agents/{a['id']}/publish",{},tok=tok,tenant=ARCA,hdr={"If-Match":etag}); print("publish",pub.get('status'),pub.get('isActive'),pub.get('versionNumber'))
PY
