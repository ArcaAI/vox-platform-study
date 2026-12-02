#!/bin/bash
# TASK-1184 W7 OD-W7-23 (LM Studio tier): text-generation load through the platform path
#   driver -> hope-api (POST /api/v1/text-generations/generate, platform admin acting in ArcaAI) -> hope-text -> Service hope-lmstudio:1234
# (only hope-text / harness may reach LM Studio, base NetworkPolicy). C concurrent workers, each sending one request at a
# time for DUR seconds; one JSON line per request (start, latency, HTTP status, provider/model, completion tokens).
# A failed request backs off BACKOFF_S (default 5) s before the next (a hot retry loop hit the tenant throttle and hid the real failover).
# Runs on lab-srv-1 (secrets there; port-forward to hope-api). usage: lms-textload2.sh <out.jsonl> <concurrency> <duration-s> [max-tokens=160]
# lms-textload2 (E-18b, 2026-11-23): STREAM_EVERY=k (default 2) makes every k-th worker (i % k == 0) send stream:true, then GET the
# returned stream_url and parse the SSE (fix 06:56Z: the first version never made the GET). AGENT_SLUG=<slug> adds agentSlug (E-20):
# first-chunk time (ttft), chunk/other event counts, the terminal event (done|error) with finish_reason, usage tokens; a stream that
# ends with no terminal event is recorded truncated=true. STREAM_EVERY=0 = all non-streaming (the old behaviour).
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
SE = int(os.environ.get('STREAM_EVERY', '2'))
AG = {'agentSlug': os.environ['AGENT_SLUG']} if os.environ.get('AGENT_SLUG') else {}  # E-20: route to a named agent (lab-e20-qwen-text)
def worker(i):
    rng = random.Random(1184 + i); STREAM = SE > 0 and i % SE == 0
    while time.time() < end:
        p = (f'Write a short, plain-language patient information note (about 120 words) about {rng.choice(TOPICS)}. '
             f'Use three short paragraphs. Reference {rng.randint(1000, 9999)}.')
        t0 = time.time(); rec = {'w': i, 't0': round(t0, 3)}
        try:
            if STREAM:
                # two-phase: POST answers {task_id, status, stream_url}; the SSE is GET <stream_url> (text-proxy controller)
                r0 = post('/text-generations/generate', dict({'prompt': p, 'max_tokens': MT, 'stream': True, 'temperature': 0.7}, **AG), H)
                j0 = json.load(r0); su = j0.get('stream_url') or (j0.get('data') or {}).get('stream_url')
                rec.update(stream=True, task=j0.get('task_id'), post_status=r0.status, post_lat=round(time.time() - t0, 3))
                gh = {'Accept': 'text/event-stream', **H}
                if os.environ.get('API_HOST'): gh['Host'] = os.environ['API_HOST']
                r = urllib.request.urlopen(urllib.request.Request(b + '/' + su.lstrip('/'), headers=gh, method='GET'), timeout=300)
                rec.update(status=r.status, cid=r.headers.get('x-correlation-id') or r.headers.get('x-request-id'), ctype=r.headers.get('content-type'))
                ev = None; last_id = None; ttft = None; nchunk = 0; other = {}; term = None; fin = None; usage = {}; chars = 0
                for raw in r:
                    line = raw.decode('utf-8', 'replace').rstrip('\r\n')
                    if line.startswith('id:'): last_id = line[3:].strip(); continue
                    if line.startswith('event:'): ev = line[6:].strip(); continue
                    if not line.startswith('data:'): continue
                    try: d = json.loads(line[5:].strip())
                    except Exception: d = {}
                    et = ev or (d.get('type') if isinstance(d, dict) else None)
                    if et == 'chunk':
                        nchunk += 1; chars += len(str(d.get('content') or ''))
                        if ttft is None: ttft = round(time.time() - t0, 3)
                    elif et in ('done', 'error'):
                        pd = d.get('data') if isinstance(d, dict) and isinstance(d.get('data'), dict) else (d if isinstance(d, dict) else {})
                        term = et; fin = pd.get('finish_reason') or pd.get('code') or pd.get('error_code') or pd.get('error')
                    else:
                        other[et] = other.get(et, 0) + 1
                        if et == 'usage' and isinstance(d, dict): usage = d.get('data') if isinstance(d.get('data'), dict) else d
                rec.update(ttft=ttft, chunks=nchunk, events=other, terminal=term, finish=str(fin)[:60] if fin is not None else None,
                           truncated=term is None, chars=chars, out_tokens=usage.get('predicted_tokens') or usage.get('completion_tokens') or usage.get('output_tokens'),
                           engine_tps=usage.get('tokens_per_second'), engine_ttft_ms=usage.get('ttft_ms'), model=usage.get('model'), last_event_id=last_id)
                if term == 'error': rec['status'] = 'sse_error'
                rec['lat'] = round(time.time() - t0, 3)
                with lock: f.write(json.dumps(rec) + '\n'); f.flush()
                if rec.get('status') != 200: time.sleep(BACKOFF)
                continue
            r = post('/text-generations/generate', dict({'prompt': p, 'max_tokens': MT, 'stream': False, 'temperature': 0.7}, **AG), H)
            j = json.load(r); rec.update(status=r.status, stream=False, cid=r.headers.get('x-correlation-id') or r.headers.get('x-request-id'))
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
st = [r for r in rows if r.get('stream')]; trunc = sum(1 for r in st if r.get('truncated'))
ok = [r for r in rows if r.get('status') == 200]; lat = sorted(r['lat'] for r in ok)
q = lambda x: lat[min(len(lat) - 1, int(x * (len(lat) - 1) + 0.5))] if lat else None
print(f'requests {len(rows)} ok {len(ok)} err {len(rows) - len(ok)} streamed {len(st)} truncated {trunc}; latency p50 {q(.5)} p95 {q(.95)} s; models {sorted({str(r.get("model")) for r in ok})}; '
      f'errors {sorted({(r.get("status"), (r.get("err") or "")[:80]) for r in rows if r.get("status") != 200})[:5]}')
PY
