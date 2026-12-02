#!/usr/bin/env python3
"""TASK-1184 E-17 Q load driver (lab-srv-1). Each worker loops: POST /api/v1/admin/consultation-context-schemas {slug,name}
(Global playground tenant, bootstrap super admin, through Traefik api.hope.invalid), then DELETE it. Each 2xx enqueues an
AuditLog job (+ SysEvent) in hope-api; the AuditLog row (core."AuditLog".resourceId = schema id, action CREATE/DELETE) is
the per-request ground truth: exactly 1 CREATE row per 2xx create and 1 DELETE row per 2xx delete.
Records Retry-After (ra) on every non-2xx (51402c40e re-check, 2026-11-25).
usage: e17-driver.py <out.jsonl> <tag> <workers> <seconds> [sleep_s=0.25]   (stops early when /tmp/e17-stop exists)
"""
import json, os, sys, time, threading, uuid, http.client
OUT, TAG, W, SECS = sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4]); SLEEP = float(sys.argv[5]) if len(sys.argv) > 5 else 0.25
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; VIP = '10.10.1.65'
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def req(method, path, body, h, timeout=30):
    c = http.client.HTTPConnection(VIP, 80, timeout=timeout)
    c.request(method, '/api/v1' + path, body=json.dumps(body) if body is not None else None, headers={'Host': HOST, 'Content-Type': 'application/json', **h})
    r = c.getresponse(); d = r.read(); c.close(); RA.ra = r.getheader('Retry-After'); return r.status, d
def login():
    for _ in range(30):
        try:
            s, d = req('POST', '/auth/login', {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}, {})
            if s < 300: return json.loads(d)['token']
        except Exception: pass
        time.sleep(2)
    raise SystemExit('login failed')
RA = threading.local()
TOK = [login(), time.time()]; tl = threading.Lock()
def auth():
    with tl:
        if time.time() - TOK[1] > 600: TOK[0] = login(); TOK[1] = time.time()
        return {'Authorization': 'Bearer ' + TOK[0], 'x-tenant-id': TENANT}
f = open(OUT, 'a'); lock = threading.Lock(); END = time.time() + SECS; run = uuid.uuid4().hex[:6]
def op(method, path, body):
    t0 = time.time()
    try:
        st, d = req(method, path, body, auth())
        try: j = json.loads(d)
        except Exception: j = {}
    except Exception as e:  # noqa: BLE001 - what the client sees
        st, j = 0, {'err': f'{type(e).__name__}: {e}'[:120]}
    return st, j, round(t0, 3), round(time.time(), 3)
def worker(w):
    n = 0
    while time.time() < END and not os.path.exists('/tmp/e17-stop'):
        slug = f'e17_{TAG}_{run}_{w}_{n}'[:48]; n += 1
        st, j, t0, t1 = op('POST', '/admin/consultation-context-schemas', {'slug': slug, 'name': f'E-17 probe {slug}'})
        rec = {'slug': slug, 'w': w, 'op': 'create', 'status': st, 't0': t0, 't1': t1, 'id': j.get('id') if st < 300 else None}
        if st >= 300 or st == 0: rec['code'] = j.get('code') or j.get('error') or j.get('err'); rec['ra'] = getattr(RA, 'ra', None) if st else None
        with lock: f.write(json.dumps(rec) + '\n'); f.flush()
        if rec['id']:
            st, j, t0, t1 = op('DELETE', f"/admin/consultation-context-schemas/{rec['id']}", None)
            d = {'slug': slug, 'w': w, 'op': 'delete', 'status': st, 't0': t0, 't1': t1, 'id': rec['id']}
            if st >= 300 or st == 0: d['code'] = j.get('code') or j.get('error') or j.get('err'); d['ra'] = getattr(RA, 'ra', None) if st else None
            with lock: f.write(json.dumps(d) + '\n'); f.flush()
        time.sleep(SLEEP)
ts = [threading.Thread(target=worker, args=(i,)) for i in range(W)]
for t in ts: t.start()
for t in ts: t.join()
f.close()
import collections
rows = [json.loads(l) for l in open(OUT) if l.strip()]
print('ops', len(rows), dict(collections.Counter((r['op'], r['status']) for r in rows)))
