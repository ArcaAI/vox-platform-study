#!/usr/bin/env python3
"""TASK-1184 E-5 test-row cleanup (owner's word 2026-11-23 "Yes, delete both"): soft-delete the E-5 v2 test rows of
ConsultationContextSchema through the API (DELETE /api/v1/admin/consultation-context-schemas/:id), paced under the gateway
throttle, keep-alive. Input: a file of "<id> <slug>" lines (only slugs e5_n20_*, e5_n50_*, e5_kill_*, e5_smoke_*). Runs on lab-srv-1.
usage: e5-rows-delete.py <ids.txt> <out.jsonl> [interval=0.45]
"""
import json, os, sys, time, http.client
IDS, OUT = sys.argv[1], sys.argv[2]; IV = float(sys.argv[3]) if len(sys.argv) > 3 else 0.45
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'
# ALLOW (comma list) widens the allow-list per owner word; e5d_ added 2026-11-24 ("Yes, delete both": the 476 E-5 v3 dup rows)
ALLOWED = tuple(os.environ.get('ALLOW', 'e5_n20_,e5_n50_,e5_kill_,e5_smoke_').split(','))
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def login():
    c = http.client.HTTPConnection('10.10.1.65', 80, timeout=30)
    c.request('POST', '/api/v1/auth/login', body=json.dumps({'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}),
              headers={'Host': HOST, 'Content-Type': 'application/json'})
    t = json.loads(c.getresponse().read())['token']; c.close(); return t
tok = login(); tok_t = time.time(); conn = None; f = open(OUT, 'a'); n = ok = 0
for line in open(IDS):
    parts = line.split()
    if len(parts) != 2: continue
    rid, slug = parts
    if not slug.startswith(ALLOWED): print('SKIP not allowed', slug, flush=True); continue
    if time.time() - tok_t > 600: tok = login(); tok_t = time.time()
    for attempt in range(5):
        try:
            if conn is None: conn = http.client.HTTPConnection('10.10.1.65', 80, timeout=30)
            conn.request('DELETE', f'/api/v1/admin/consultation-context-schemas/{rid}', headers={'Host': HOST, 'Authorization': 'Bearer ' + tok, 'x-tenant-id': TENANT})
            r = conn.getresponse(); r.read(); st = r.status
        except Exception as e:  # noqa: BLE001
            conn = None; st = 0
        if st == 429: time.sleep(5); continue
        break
    n += 1; ok += st == 200
    f.write(json.dumps({'id': rid, 'slug': slug, 'status': st}) + '\n'); f.flush()
    if n % 500 == 0: print('deleted', ok, 'of', n, flush=True)
    time.sleep(IV)
print('done', ok, 'of', n, flush=True)
