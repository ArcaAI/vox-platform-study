import json, http.client
HOST='api.hope.invalid'; T='50000000-0000-0000-0000-000000000001'; VIP='10.10.1.65'
V={}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k,v=l.strip().split('=',1); V[k]=v.strip().strip('"').strip("'")
def req(m,p,b=None,h=None):
    c=http.client.HTTPConnection(VIP,80,timeout=60); c.request(m,'/api/v1'+p,body=json.dumps(b) if b is not None else None,headers={'Host':HOST,'Content-Type':'application/json',**(h or {})}); r=c.getresponse(); d=r.read(); c.close(); return r.status,d
s,d=req('POST','/auth/login',{'username':V['BOOTSTRAP_SUPER_ADMIN_USERNAME'],'password':V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}); A={'Authorization':'Bearer '+json.loads(d)['token'],'x-tenant-id':T}
for i,slug in (('01a210a6-6fe3-7602-a71f-b2446951fa88','e17_q4_00b73b_1_230'),('01a210a7-5a62-7bb2-9fdb-e43014be0c84','e17_q4_00b73b_0_460'),('01a210a8-44f2-7286-be37-2794a43abb80','e17_q4_00b73b_3_691'),('01a210a8-4528-73df-94e5-5d82c02e38b3','e17_q4_00b73b_0_691')):
    print('schema',slug,req('DELETE',f'/admin/consultation-context-schemas/{i}',h=A)[0])
