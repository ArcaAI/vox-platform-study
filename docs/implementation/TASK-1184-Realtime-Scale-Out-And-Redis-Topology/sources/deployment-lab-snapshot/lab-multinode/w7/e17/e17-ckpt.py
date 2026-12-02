#!/usr/bin/env python3
"""TASK-1184 E-17 Q2 helper (lab-srv-1): POST /api/v1/admin/tenants/<Global>/checkpoints {label, includesMedia:false} (202, PENDING)
or GET one checkpoint. Prints one JSON line {id,status,...}. usage: e17-ckpt.py create <label> | get <id>"""
import json, sys, http.client
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; VIP = '10.10.1.65'
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def req(method, path, body, h):
    c = http.client.HTTPConnection(VIP, 80, timeout=30)
    c.request(method, '/api/v1' + path, body=json.dumps(body) if body is not None else None, headers={'Host': HOST, 'Content-Type': 'application/json', **h})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, d
s, d = req('POST', '/auth/login', {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}, {})
A = {'Authorization': 'Bearer ' + json.loads(d)['token'], 'x-tenant-id': TENANT}
if sys.argv[1] == 'create':
    s, d = req('POST', f'/admin/tenants/{TENANT}/checkpoints', {'label': sys.argv[2], 'includesMedia': False}, A)
else:
    s, d = req('GET', f'/admin/tenants/{TENANT}/checkpoints/{sys.argv[2]}', None, A)
try: j = json.loads(d)
except Exception: j = {'raw': d[:200].decode(errors='replace')}
keep = {k: j.get(k) for k in ('id', 'status', 'kind', 'label', 'sizeBytes', 'objectKey', 'failureReason', 'error', 'code', 'message', 'createdAt', 'updatedAt', 'completedAt') if k in j}
print(json.dumps({'http': s, **keep}))
