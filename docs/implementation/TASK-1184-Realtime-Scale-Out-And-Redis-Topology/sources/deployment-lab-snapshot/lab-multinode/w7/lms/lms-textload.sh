#!/bin/bash
# TASK-1184 W7 OD-W7-23 (LM Studio tier): text-generation load through the platform path
#   driver -> hope-api (POST /api/v1/text-generations/generate, platform admin acting in ArcaAI) -> hope-text -> Service hope-lmstudio:1234
# (only hope-text / harness may reach LM Studio, base NetworkPolicy). C concurrent workers, each sending one request at a
# time for DUR seconds; one JSON line per request (start, latency, HTTP status, provider/model, completion tokens).
# A failed request backs off BACKOFF_S (default 5) s before the next (a hot retry loop hit the tenant throttle and hid the real failover).
# Runs on lab-srv-1 (secrets there; port-forward to hope-api). usage: lms-textload.sh <out.jsonl> <concurrency> <duration-s> [max-tokens=160]
set -euo pipefail; umask 077
OUT=$1; C=$2; DUR=$3; MT=${4:-160}
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; S=/root/lab-secrets; PORT=18874; B=http://127.0.0.1:$PORT/api/v1
. $S/values.env
# E-18: API_BASE (e.g. http://10.10.1.65/api/v1, Traefik) + API_HOST (api.hope.invalid) go through the ingress to every
# hope-api pod instead of a port-forward, which pins ONE pod and dies with it.
if [ -n "${API_BASE:-}" ]; then B=$API_BASE; else
kubectl -n $N port-forward svc/hope-api $PORT:8868 >/tmp/pf-lms.log 2>&1 & PF=$!; trap 'kill $PF 2>/dev/null' EXIT
for i in $(seq 1 30); do curl -s -o /dev/null "$B/auth/login" && break; sleep 1; done; fi
python3 - "$BOOTSTRAP_SUPER_ADMIN_USERNAME" "$BOOTSTRAP_SUPER_ADMIN_PASSWORD" "$B" "$OUT" "$C" "$DUR" "$MT" <<'PY'
import json, os, random, sys, threading, time, urllib.request, urllib.error
u, pw, b, out, C, DUR, MT = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), float(sys.argv[6]), int(sys.argv[7])
import os; BACKOFF = float(os.environ.get('BACKOFF_S', '5'))  # 8 workers x 1/5 s = 96/min, under the 150/min tenant throttle
ARCA = '50000000-0000-0000-0000-000000000001'
def post(path, body, hdr):
    hh = {'Content-Type': 'application/json', **hdr}
    if os.environ.get('API_HOST'): hh['Host'] = os.environ['API_HOST']
    r = urllib.request.Request(b + path, data=json.dumps(body).encode(), headers=hh, method='POST')
    return urllib.request.urlopen(r, timeout=300)
tok = json.load(post('/auth/login', {'username': u, 'password': pw}, {}))['token']
H = {'Authorization': 'Bearer ' + tok, 'x-tenant-id': ARCA}
TOPICS = ['a post-viral cough', 'mild seasonal asthma', 'a sprained ankle', 'tension headaches', 'iron deficiency', 'a follow-up for high blood pressure',
          'poor sleep and fatigue', 'lower back pain after lifting']
lock = threading.Lock(); f = open(out, 'w'); end = time.time() + DUR
def worker(i):
    rng = random.Random(1184 + i)
    while time.time() < end:
        p = (f'Write a short, plain-language patient information note (about 120 words) about {rng.choice(TOPICS)}. '
             f'Use three short paragraphs. Reference {rng.randint(1000, 9999)}.')
        t0 = time.time(); rec = {'w': i, 't0': round(t0, 3)}
        try:
            r = post('/text-generations/generate', {'prompt': p, 'max_tokens': MT, 'stream': False, 'temperature': 0.7}, H)
            j = json.load(r); rec.update(status=r.status)
            usage = j.get('usage') or (j.get('data') or {}).get('usage') or {}
            rec.update(provider=j.get('provider') or (j.get('data') or {}).get('provider'), model=j.get('model') or (j.get('data') or {}).get('model'),
                       out_tokens=usage.get('completion_tokens') or usage.get('output_tokens'), chars=len(str(j.get('text') or j.get('content') or (j.get('data') or {}).get('text') or '')))
        except urllib.error.HTTPError as e:
            rec.update(status=e.code, err=e.read().decode(errors='replace')[:300])
        except Exception as e:  # noqa: BLE001 - recorded, the run goes on
            rec.update(status=0, err=f'{type(e).__name__}: {e}'[:300])
        rec['lat'] = round(time.time() - t0, 3)
        with lock: f.write(json.dumps(rec) + '\n'); f.flush()
        if rec.get('status') != 200: time.sleep(BACKOFF)  # back off: a failing upstream must not turn the driver into a 400 req/s loop (lmsx1 failover, 2026-11-21)
ts = [threading.Thread(target=worker, args=(i,)) for i in range(C)]
for t in ts: t.start(); time.sleep(0.2)
for t in ts: t.join()
f.close()
rows = [json.loads(l) for l in open(out)]
ok = [r for r in rows if r.get('status') == 200]; lat = sorted(r['lat'] for r in ok)
q = lambda x: lat[min(len(lat) - 1, int(x * (len(lat) - 1) + 0.5))] if lat else None
print(f'requests {len(rows)} ok {len(ok)} err {len(rows) - len(ok)}; latency p50 {q(.5)} p95 {q(.95)} s; models {sorted({str(r.get("model")) for r in ok})}; '
      f'errors {sorted({(r.get("status"), (r.get("err") or "")[:80]) for r in rows if r.get("status") != 200})[:5]}')
PY
