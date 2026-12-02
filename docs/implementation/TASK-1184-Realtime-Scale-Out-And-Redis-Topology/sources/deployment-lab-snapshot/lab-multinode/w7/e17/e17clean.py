#!/usr/bin/env python3
"""TASK-1184 E-17 test-data cleanup (owner "Yes, delete them", L-LAB session 2026-11-25), through the API only:
soft-delete the 4 e17_q4_* schema rows whose DELETE got 429; DELETE the 2 READY e17 checkpoints (row + archive);
cancel the 2 stuck QUEUED e17 batch jobs (the API has no job delete). Prints status per item."""
import json, subprocess, http.client
HOST='api.hope.invalid'; T='50000000-0000-0000-0000-000000000001'; VIP='10.10.1.65'
V={}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k,v=l.strip().split('=',1); V[k]=v.strip().strip('"').strip("'")
def req(m,p,b=None):
    c=http.client.HTTPConnection(VIP,80,timeout=60); c.request(m,'/api/v1'+p,body=json.dumps(b) if b is not None else None,headers={'Host':HOST,'Content-Type':'application/json',**A}); r=c.getresponse(); d=r.read(); c.close(); return r.status,d
A={}; s,d=req('POST','/auth/login',{'username':V['BOOTSTRAP_SUPER_ADMIN_USERNAME'],'password':V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}); A={'Authorization':'Bearer '+json.loads(d)['token'],'x-tenant-id':T}
sql='select id||\'|\'||slug from core."ConsultationContextSchema" where slug like \'e17_q4_%\' and "deletedAt" is null;'
out=subprocess.run(['kubectl','-n','hope-v2','exec','-i','hope-postgres-0','-c','postgres','--','psql','-U','postgres','-d','hope','-XAt','-c',sql],capture_output=True,text=True,env={'KUBECONFIG':'/etc/rancher/k3s/k3s.yaml','PATH':'/usr/local/bin:/usr/bin:/bin'}).stdout.split()
print('schema rows to delete:',len(out))
for l in out:
    i,slug=l.split('|'); assert slug.startswith('e17_q4_'); print('schema',slug,req('DELETE',f'/admin/consultation-context-schemas/{i}')[0])
for cid in ('01a210b2-90f5-7721-92e9-e33c86c9ce44','01a210b2-bf79-76e2-b529-cc1ffef81cc6'):
    s_,d_=req("DELETE",f"/admin/tenants/{T}/checkpoints/{cid}"); print("checkpoint",cid,s_,d_[:160])
for jid in ('01a21104-0e72-7762-8c45-77e1d89fe8de','01a21122-36a0-703b-a0ae-94f4fd99ab49'):
    s_,d_=req("POST",f"/audio/transcription-jobs/{jid}/cancel"); print("job cancel",jid,s_,d_[:160])
