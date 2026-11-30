import json, sys, time, urllib.request, urllib.error
u, pw, step = sys.argv[1:4]; b='http://10.10.1.65/api/v1'; H0={'Host':'api.hope.invalid','Content-Type':'application/json'}
tok=json.load(urllib.request.urlopen(urllib.request.Request(b+'/auth/login',data=json.dumps({'username':u,'password':pw}).encode(),headers=H0,method='POST'),timeout=20))['token']
H=dict(H0, Authorization='Bearer '+tok)
def req(m,p,body=None):
    try:
        r=urllib.request.urlopen(urllib.request.Request(b+p,data=json.dumps(body).encode() if body is not None else None,headers=H,method=m),timeout=60); t=r.read().decode(); return r.status,(json.loads(t) if t else {})
    except urllib.error.HTTPError as e: return e.code, e.read().decode()[:600]
def devices():
    st=req('GET','/admin/model-residency')[1]
    for d in st.get('devices',[]):
        if d['kind']=='gpu': print('   device', d['id'], 'used %.2f GB / %.2f GB (%.1f %%), free %.2f GB' % (d['usedBytes']/1e9, d['totalBytes']/1e9, 100*d['usedBytes']/d['totalBytes'], d['freeBytes']/1e9))
    for m in st.get('models',[]):
        if m['service']=='lm-studio': print('   lm-studio', m['modelRef'], m['state'], m.get('device'), m.get('bytes'))
Q={'service':'lm-studio','modelRef':'qwen3.5-2b','device':'gpu0','options':{'contextLength':8192},'reason':'TASK-1184 E-20 (owner 2026-11-23: Qwen3.5-2B for text-generation experiments)'}
if step=='state': devices()
elif step=='preview': print('preview', req('POST','/admin/model-residency/load/preview',Q))
elif step=='unload-gemma': print('unload', req('POST','/admin/model-residency/unload',{'service':'lm-studio','modelRef':'gemma-4-e2b-it-qat','reason':'TASK-1184 E-20: make room for Qwen3.5-2B on lab-gpu-1 (lab only)'}))
elif step=='load':
    s,r=req('POST','/admin/model-residency/load',Q); print('load', s, json.dumps(r)[:500])
    op=(r or {}).get('operationId') if isinstance(r,dict) else None
    for i in range(60):
        if not op: break
        s2,o=req('GET','/admin/model-residency/operations/'+op); st=o.get('status') if isinstance(o,dict) else o
        if st not in ('pending','running','accepted','loading'): print('operation', json.dumps(o)[:600]); break
        time.sleep(5)
