#!/bin/bash
# TASK-1184 E-20: the lab-only TEXT_GENERATION agent `lab-e20-qwen-text` in the ArcaAI tenant, on the lab row lms-qwen3.5-2b,
# with NO fallbacks (an engine fault must surface as an error, not be masked by another model). Parameters are copied from the
# ArcaAI agent `general-medicine-summarization`; the instruction is a short clinical-documentation system prompt (E-20 does not
# judge content, OD-W7-42; a generic prompt is refused by guardrail screening `medical_scope`). The E-20 driver names it with `agentSlug`. usage (lab-srv-1): e20-agent.sh [create|show]
# Revert: deprecate + archive the slug in ArcaAI.
set -euo pipefail; umask 077
. /root/lab-secrets/values.env
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "${1:-create}" <<'PY'
import json,sys,urllib.request,urllib.error
u,pw,action=sys.argv[1:4]; b='http://10.10.1.65/api/v1'; H0={'Host':'api.hope.invalid','Content-Type':'application/json'}
ARCA='50000000-0000-0000-0000-000000000001'; SRC='general-medicine-summarization'; DST='lab-e20-qwen-text'; MODEL='lms-qwen3.5-2b'
def req(m,path,body=None,tok=None,tenant=None,hdr=None):
    h=dict(H0); h.update(hdr or {})
    if tok: h['Authorization']='Bearer '+tok
    if tenant: h['x-tenant-id']=tenant
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r,timeout=60); t=resp.read().decode(); return resp,(json.loads(t) if t else {})
    except urllib.error.HTTPError as e: print(m,path,'HTTP',e.code,e.read().decode()[:800]); sys.exit(1)
tok=req('POST','/auth/login',{'username':u,'password':pw})[1]['token']
items=lambda x: x if isinstance(x,list) else (x.get('items') or x.get('data') or [])
allag=items(req('GET','/admin/agents?limit=100',tok=tok,tenant=ARCA)[1])
mine=[a for a in allag if a.get('slug')==DST]
if action=='show' or any(a.get('status')=='PUBLISHED' for a in mine):
    for a in mine: print('exists',a.get('id'),a.get('status'),a.get('versionNumber'),'model',a.get('modelId'),'fallbacks',len(a.get('fallbacks') or []))
    sys.exit(0)
s=[a for a in allag if a.get('slug')==SRC][0]
_,model=req('GET',f'/admin/ai-models/slug/{MODEL}',tok=tok); model=model.get('data',model)
instr={k:v for k,v in dict(s.get('instruction') or {}).items() if k not in ('promptTemplateId','systemPrompt','fragments','promptVersionNumber','variables')}; instr['systemPrompt']='You are a clinical documentation assistant. Write concise, plain-language patient information notes on the medical topic you are given.'
body={'slug':DST,'name':'LAB E-20 text on Qwen3.5-2B (TASK-1184)','description':'Lab-only (owner 2026-11-23): text-generation integrity runs on LM Studio Qwen3.5-2B UD-Q4_K_XL. No fallbacks.',
      'task':'TEXT_GENERATION','modelId':model['id'],'fallbacks':[],'instruction':instr,'parameters':s.get('parameters') or {},'tags':['tier:lab','ticket:task-1184','experiment:e-20']}
if not mine: _,a=req('POST','/admin/agents',body,tok=tok,tenant=ARCA); print('created',a.get('id'),a.get('status'))
else:
    a=mine[0]
    resp,cur=req('GET',f"/admin/agents/{a['id']}",tok=tok,tenant=ARCA); etag=resp.headers.get('ETag') or f'"{cur.get("version") or cur.get("_version")}"'
    _,a=req('PATCH',f"/admin/agents/{a['id']}",{'instruction':instr},tok=tok,tenant=ARCA,hdr={'If-Match':etag}); print('patched instruction')
_,v=req('POST',f"/admin/agents/{a['id']}/validate",{},tok=tok,tenant=ARCA); print('validate',v.get('status'),json.dumps(v.get('validationReport') or v.get('findings') or '')[:400])
resp,cur=req('GET',f"/admin/agents/{a['id']}",tok=tok,tenant=ARCA)
etag=resp.headers.get('ETag') or f'"{cur.get("version") or cur.get("_version")}"'
_,pub=req('POST',f"/admin/agents/{a['id']}/publish",{},tok=tok,tenant=ARCA,hdr={'If-Match':etag}); print('publish',pub.get('status'),pub.get('isActive'),pub.get('versionNumber'))
PY
