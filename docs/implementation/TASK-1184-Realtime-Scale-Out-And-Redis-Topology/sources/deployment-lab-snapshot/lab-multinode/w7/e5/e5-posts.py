#!/usr/bin/env python3
"""TASK-1184 E-5 caveat #90 (2026-11-23): a stream of creating POSTs through Traefik, one unique slug each. Runs on lab-srv-1.

POST /api/v1/admin/consultation-context-schemas {slug, name} as the bootstrap super admin in the Global playground tenant.
Each request opens its own TCP connection and records its local port, so a Traefik access-log line (ClientPort,
RetryAttempts, ServiceAddr = the gateway pod) can be matched to it. Per request: slug, worker, start/end epoch, client port,
status, error code, response id, x-correlation-id. The slug is unique per tenant in the database
(ConsultationContextSchema_tenant_slug_unique), so a replay cannot create a second row: it shows up as a 409 SLUG TAKEN on a
slug this client sent once, or as RetryAttempts > 0 on the POST in Traefik's log.
usage: e5-posts.py <out.jsonl> <tag> <workers> <seconds> [sleep_s=0.5]   (stops early when /tmp/e5-posts-stop exists)
"""
import json, os, sys, time, threading, uuid, http.client
OUT, TAG, W, SECS = sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4]); SLEEP = float(sys.argv[5]) if len(sys.argv) > 5 else 0.5
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def req(method, path, body, h, timeout=60):
    c = http.client.HTTPConnection('10.10.1.65', 80, timeout=timeout); c.connect(); port = c.sock.getsockname()[1]
    c.request(method, '/api/v1' + path, body=json.dumps(body) if body is not None else None, headers={'Host': HOST, 'Content-Type': 'application/json', **h})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, r.getheader('x-correlation-id'), d, port
s, _, d, _ = req('POST', '/auth/login', {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}, {})
AUTH = {'Authorization': 'Bearer ' + json.loads(d)['token'], 'x-tenant-id': TENANT}
f = open(OUT, 'a'); lock = threading.Lock(); END = time.time() + SECS; run = uuid.uuid4().hex[:6]
def worker(w):
    n = 0
    while time.time() < END and not os.path.exists('/tmp/e5-posts-stop'):
        slug = f'e5_{TAG}_{run}_{w}_{n}'[:48]; n += 1; t0 = time.time(); rec = {'slug': slug, 'w': w, 't0': round(t0, 3)}
        try:
            st, cid, body, port = req('POST', '/admin/consultation-context-schemas', {'slug': slug, 'name': f'E-5 #90 probe {slug}'}, AUTH)
            rec.update(status=st, cid=cid, port=port)
            try: j = json.loads(body)
            except Exception: j = {}
            rec['id'] = j.get('id') if st < 300 else None
            if st >= 300: rec['code'] = j.get('code') or j.get('error'); rec['msg'] = str(j.get('message'))[:120]
        except Exception as e:  # noqa: BLE001 - transport error the client sees
            rec.update(status=0, err=f'{type(e).__name__}: {e}'[:160])
        rec['t1'] = round(time.time(), 3)
        with lock: f.write(json.dumps(rec) + '\n'); f.flush()
        time.sleep(SLEEP)
ts = [threading.Thread(target=worker, args=(i,)) for i in range(W)]
for t in ts: t.start()
for t in ts: t.join()
f.close()
import collections
rows = [json.loads(l) for l in open(OUT) if l.strip()]
print('posts', len(rows), dict(collections.Counter(r['status'] for r in rows)))
