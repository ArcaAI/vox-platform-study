#!/bin/bash
# TASK-1184 E-20 (owner 2026-11-23: LM Studio with Qwen3.5-2B, hf.co/unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL): the LAB-ONLY catalogue
# row for it, modelled on the SYSTEM row lms-gemma-4-e2b-it-qat (source LOCAL, served by LM Studio, wireModelId = the LM Studio
# key). The GGUF is in hope-models/qwen3.5-2b-gguf/ud-q4-k-xl-fd92c11f4666/ (published by w7/e20/models-publish-qwen.py), which
# link-models exposes to LM Studio as hope/qwen3.5-2b. NOT the platform default (gemma stays). Runs on lab-srv-1 as lab-admin
# (platform admin, no working tenant -> a SYSTEM row). usage: e20-model.sh [create|show|delete]
set -euo pipefail; umask 077
. /root/lab-secrets/values.env
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "${1:-create}" <<'PY'
import json,sys,urllib.request,urllib.error
u,p,action=sys.argv[1:4]; b='http://10.10.1.65/api/v1'; H0={'Host':'api.hope.invalid','Content-Type':'application/json'}
SLUG='lms-qwen3.5-2b'
def req(m,path,body=None,tok=None,hdr=None,ok404=False):
    h=dict(H0); h.update(hdr or {})
    if tok: h['Authorization']='Bearer '+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r,timeout=60); txt=resp.read().decode(); return resp,(json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        if ok404 and e.code==404: return None,None
        print(m,path,'HTTP',e.code,e.read().decode()[:800]); sys.exit(1)
tok=req('POST','/auth/login',{'username':u,'password':p})[1]['token']
_,cur=req('GET',f'/admin/ai-models/slug/{SLUG}',tok=tok,ok404=True)
cur=cur.get('data',cur) if isinstance(cur,dict) else cur
if action=='delete':
    if cur: print(req('DELETE',f"/admin/ai-models/{cur['id']}",tok=tok)[1])
    sys.exit(0)
if action=='create' and not cur:
    _,cur=req('POST','/admin/ai-models',{
        'name':'LAB Qwen3.5 2B UD-Q4_K_XL (LM Studio; TASK-1184 E-20)','slug':SLUG,
        'description':'Lab-only (owner 2026-11-23): unsloth/Qwen3.5-2B-GGUF Qwen3.5-2B-UD-Q4_K_XL.gguf @ f6d5376be1edb4d416d56da11e5397a961aca8ae (sha256 0af96165...8b35, 1 339 752 704 B), served by LM Studio for the E-20 text-integrity runs. Not the platform default.',
        'category':'NLP','taskType':'TEXT_GENERATION','modelType':'QUANTIZED_MODEL','source':'LOCAL',
        'sourceUri':'qwen3.5-2b','sourceRevision':'main','format':'GGUF','libraryName':'llama.cpp','servedBy':'lmstudio',
        'deploymentKind':'SELF_HOSTED','wireModelId':'qwen3.5-2b','license':'apache-2.0','baseModel':'Qwen/Qwen3.5-2B','languages':['en'],
        'provider':'lm-studio','architecture':'qwen35','memorySizeMb':1400,'computeType':'q4_k_xl',
        'tags':['llm','lm-studio','lab','task-1184','e-20']},tok)
    cur=cur.get('data',cur); print('created',cur.get('id'))
_,full=req('GET',f"/admin/ai-models/{cur['id']}",tok=tok); full=full.get('data',full)
print(json.dumps({k:full.get(k) for k in ('id','slug','servedBy','provider','wireModelId','sourceUri','contextLength','availability','availabilityDetail','isPlatformDefaultFor','tenantId','lifecycle')},default=str)[:1200])
PY
