#!/usr/bin/env python3
"""TASK-1184 E-10: read or write one SYSTEM registry setting through the product API (GET/PUT admin/settings/registry/:key,
If-Match from the GET when a stored value exists). Runs on lab-srv-1 as the bootstrap super admin.
usage: e10-setting.py <key> [value]   (no value: print the effective value and the platform row version)
"""
import json, sys, http.client
KEY = sys.argv[1]; VAL = sys.argv[2] if len(sys.argv) > 2 else None
HOST = 'api.hope.invalid'; V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def req(m, p, body=None, h=None):
    c = http.client.HTTPConnection('10.10.1.65', 80, timeout=30)
    c.request(m, '/api/v1' + p, body=json.dumps(body) if body is not None else None, headers={'Host': HOST, 'Content-Type': 'application/json', **(h or {})})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, r.getheader('ETag'), d
s, _, d = req('POST', '/auth/login', {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']})
A = {'Authorization': 'Bearer ' + json.loads(d)['token']}
s, etag, d = req('GET', f'/admin/settings/registry/{KEY}?scope=system', None, A)
j = json.loads(d) if s == 200 else {}
print('GET', s, 'etag', etag, 'value', j.get('value', j.get('effectiveValue')), 'version', j.get('version'))
if VAL is not None:
    h = dict(A)
    if etag: h['If-Match'] = etag
    elif j.get('version') is not None: h['If-Match'] = f'"{j["version"]}"'
    s, etag2, d = req('PUT', f'/admin/settings/registry/{KEY}', {'value': json.loads(VAL), 'scope': 'system'}, h)
    print('PUT', s, d[:300].decode('utf-8', 'replace'))
    s, _, d = req('GET', f'/admin/settings/registry/{KEY}?scope=system', None, A)
    j = json.loads(d) if s == 200 else {}
    print('GET after', s, 'value', j.get('value', j.get('effectiveValue')), 'version', j.get('version'))
