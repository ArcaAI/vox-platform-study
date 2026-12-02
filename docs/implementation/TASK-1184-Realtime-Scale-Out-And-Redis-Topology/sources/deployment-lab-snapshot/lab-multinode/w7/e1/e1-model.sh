#!/bin/bash
# TASK-1184 W7 E-1 (OD-W7-16a, owner 2026-11-21): the LAB-ONLY vLLM ASR model row and its pool pin.
# Model: public `openai/whisper-large-v3-turbo`, revision 41f01f3fe87f28c78e2fbf8b568835947dd65ed9, read from the host HF cache
# (virtiofs `lab-hf` → /mnt/medish/huggingface on lab-gpu-1/2). vllm-lab makes the models-bucket volume the cached
# snapshots directory, so bucketPrefix is `<sha>/` and the derived localPath /mnt/models-bucket/<sha>/ is the checkpoint.
# Steps (as lab-admin, platform admin, no working tenant → a SYSTEM row):
#   1. POST /admin/ai-models  (idempotent: an existing slug is reused)
#   2. PATCH serving facts (vramGiB 5, maxNumSeqs 64, as the fp16 fine-tune row) + checksum of model.safetensors
#   3. POST /admin/model-residency/vllm/load {pool: asr} (adds the slug to vllm.pools.asr.pins)
# Runs on lab-srv-1. usage: e1-model.sh [create|unload]. Revert: `e1-model.sh unload`, then DELETE the row.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18871; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-e1.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" "${1:-create}" <<'PY'
import json,sys,urllib.request,urllib.error
u,p,b,action=sys.argv[1:5]
SLUG='lab-whisper-large-v3-turbo-vllm'; REV='41f01f3fe87f28c78e2fbf8b568835947dd65ed9'
SHA='542566a422ae4f3fd23f1ba11add198fca01bbf82e66e6a2857b3f608b1eb9d1'  # sha256 of model.safetensors, measured on lab-gpu-1
def req(m,path,body=None,tok=None,hdr=None,ok404=False):
    h={"Content-Type":"application/json"}; h.update(hdr or {})
    if tok: h["Authorization"]="Bearer "+tok
    r=urllib.request.Request(b+path,data=json.dumps(body).encode() if body is not None else None,headers=h,method=m)
    try:
        resp=urllib.request.urlopen(r); txt=resp.read().decode(); return resp,(json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        if ok404 and e.code==404: return None,None
        print(m,path,"HTTP",e.code,e.read().decode()[:600]); sys.exit(1)
tok=req("POST","/auth/login",{"username":u,"password":p})[1]["token"]
if action=="unload":
    print(req("POST","/admin/model-residency/vllm/unload",{"pool":"asr","modelRef":SLUG,"force":True,"reason":"TASK-1184 E-1 done"},tok)[1]); sys.exit(0)
_,cur=req("GET",f"/admin/ai-models/slug/{SLUG}",tok=tok,ok404=True)
if not cur:
    _,cur=req("POST","/admin/ai-models",{
        "name":"LAB Whisper Large V3 Turbo (vLLM, public base; TASK-1184 E-1)","slug":SLUG,
        "description":"Lab-only (OD-W7-16a): the public base of the ArcaAI ML/EN fine-tune, served by apps/vllm from the host HF cache, offline. Capacity stand-in for arcaai-whisper-large-ml-en-vllm; accuracy not measured.",
        "category":"AUDIO","taskType":"AUTOMATIC_SPEECH_RECOGNITION","modelType":"BASE_MODEL","source":"HUGGINGFACE",
        "sourceUri":"openai/whisper-large-v3-turbo","sourceRevision":REV,"format":"SAFETENSOR","libraryName":"vllm","servedBy":"vllm",
        "deploymentKind":"SELF_HOSTED","wireModelId":SLUG,"license":"mit","baseModel":"openai/whisper-large-v3-turbo","languages":["en"],
        "bucketPrefix":f"{REV}/","primaryObject":"model.safetensors","provider":"vllm","architecture":"whisper",
        "memorySizeMb":3584,"computeType":"float16","tags":["lab","task-1184","e-1","vllm","public-base"]},tok)
    print("created",cur.get("id"))
resp,cur=req("GET",f"/admin/ai-models/{cur['id']}",tok=tok)
ver=cur.get("version") or cur.get("_version"); etag=resp.headers.get("ETag")
hdr={"If-Match":etag} if etag else {"If-Match":'"%s"' % ver}
_,new=req("PATCH",f"/admin/ai-models/{cur['id']}",{"expectedVersion":ver,"checksum":SHA,"bucketPrefix":f"{REV}/","serving":{"vramGiB":5,"maxNumSeqs":64}},tok,hdr)
meta=new.get("metaData") or new.get("_metadata") or {}
print("row",new.get("slug"),"localPath",new.get("localPath"),"serving",meta.get("serving"),"checksum",(new.get("checksum") or "")[:12])
_,res=req("POST","/admin/model-residency/vllm/load",{"pool":"asr","modelRef":SLUG,"reason":"TASK-1184 E-1 lab capacity sweep (OD-W7-16a)"},tok)
print("load",json.dumps(res)[:600])
PY
