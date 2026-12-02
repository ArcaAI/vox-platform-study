#!/usr/bin/env python3
"""TASK-1184 E-20 node2b (2026-11-23): controlled producer loss by node loss, readers attached LIVE. Runs on lab-srv-1.

Phase 1: POST N streaming generations (agent AGENT, max_tokens MAXTOK) while the ONLY ready hope-text pod is on lab-cpu-4
(e20-node2b.sh arranges that), so every producer is on lab-cpu-4. Phase 2: wait for the go file (the orchestrator has
brought a second text pod up on lab-cpu-2), then open R live readers per task (GET <stream_url>, SSE), so each reader's relay
pod is either lab-cpu-4 (dies with the node) or lab-cpu-2 (survives; it is the one that must fail the task with
GENERATION_PRODUCER_LOST once the 8 s lease lapses). Each reader records every event with its epoch time,
the terminal event and its code, and how the read ended (terminal / EOF / transport error / still open after WATCH s).
Since the F5/F6 rerun (OD-W7-44): after UPSTREAM_STREAM_ERROR, EOF or a transport error the reader RESUMES ONCE with
Last-Event-ID (the `legs` list records both reads).
usage: e20-node2b.py <out.json> [N=4] [R=2] [MAXTOK=1000] [WATCH=200]   go file: /tmp/n2b-go
"""
import json, os, sys, threading, time, http.client
OUT = sys.argv[1]; N = int(sys.argv[2]) if len(sys.argv) > 2 else 4; R = int(sys.argv[3]) if len(sys.argv) > 3 else 2
MAXTOK = int(sys.argv[4]) if len(sys.argv) > 4 else 1000; WATCH = float(sys.argv[5]) if len(sys.argv) > 5 else 200
HOST = 'api.hope.invalid'; ARCA = '50000000-0000-0000-0000-000000000001'; AGENT = os.environ.get('AGENT', 'lab-e20-qwen-text')
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def conn(): return http.client.HTTPConnection('10.10.1.65', 80, timeout=WATCH + 60)
def post(path, body, h):
    c = conn(); c.request('POST', '/api/v1' + path, body=json.dumps(body), headers={'Host': HOST, 'Content-Type': 'application/json', **h})
    r = c.getresponse(); d = r.read(); c.close(); return r.status, r.getheader('x-correlation-id'), d
s, _, d = post('/auth/login', {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}, {})
AUTH = {'Authorization': 'Bearer ' + json.loads(d)['token'], 'x-tenant-id': ARCA}
res = {'n': N, 'r': R, 'maxtok': MAXTOK, 'tasks': [], 'readers': []}
for i in range(N):
    t = time.time()
    s, cid, d = post('/text-generations/generate', {'prompt': f'Write a long, detailed patient information leaflet (at least 900 words) about topic number {i}: '
                     + ['asthma', 'hypertension', 'type 2 diabetes', 'migraine', 'back pain', 'anaemia'][i % 6] + '. Use many short sections.',
                     'max_tokens': MAXTOK, 'stream': True, 'temperature': 0.0, 'agentSlug': AGENT}, AUTH)
    j = json.loads(d) if s < 400 else {}
    res['tasks'].append({'i': i, 'post_t': t, 'post_status': s, 'cid': cid, 'task': j.get('task_id'), 'stream_url': j.get('stream_url'), 'err': None if s < 400 else d[:200].decode()})
    print('POST', i, s, cid, j.get('task_id'), flush=True)
print('phase1 done; waiting for /tmp/n2b-go', flush=True)
while not os.path.exists('/tmp/n2b-go'): time.sleep(0.2)
lock = threading.Lock()
def read_once(task, rec, last_id):
    """One GET of the stream (with Last-Event-ID when given). Returns (end, last_id)."""
    h = {'Host': HOST, 'Accept': 'text/event-stream', **AUTH}
    if last_id: h['Last-Event-ID'] = last_id
    try:
        c = conn(); c.request('GET', '/api/v1/' + task['stream_url'].lstrip('/'), headers=h)
        r = c.getresponse(); rec.setdefault('statuses', []).append(r.status); ev = None
        while True:
            if time.time() - rec['open_t'] > WATCH: c.close(); return ('still-open-after-watch', None, None), last_id
            raw = r.readline()
            if not raw: rec['end'] = 'eof'; break
            line = raw.decode('utf-8', 'replace').rstrip('\r\n')
            if line.startswith(':'): rec['comments'] = rec.get('comments', 0) + 1; rec['last_comment_t'] = time.time(); continue
            if line.startswith('id:'): last_id = line[3:].strip(); continue
            if line.startswith('event:'): ev = line[6:].strip(); continue
            if not line.startswith('data:'): continue
            try: dd = json.loads(line[5:].strip())
            except Exception: dd = {}
            et = ev or (dd.get('type') if isinstance(dd, dict) else None); ev = None
            pd = dd.get('data') if isinstance(dd, dict) and isinstance(dd.get('data'), dict) else (dd if isinstance(dd, dict) else {})
            rec['events'].append([et, round(time.time(), 3)])
            if et in ('done', 'error'):
                c.close(); return ('terminal', et, pd.get('code') or pd.get('finish_reason') or pd.get('error')), last_id
        c.close(); return (rec['end'], None, None), last_id
    except Exception as e:  # noqa: BLE001
        return (f'transport-error {type(e).__name__}: {e}'[:160], None, None), last_id
def reader(task, k):
    """Read live; on UPSTREAM_STREAM_ERROR, EOF or a transport error, RESUME once with Last-Event-ID (OD-W7-44 acceptance)."""
    rec = {'task': task['task'], 'reader': k, 'open_t': time.time(), 'events': [], 'end': None, 'legs': []}
    last = None
    for leg in range(2):
        sent = last; (end, term, code), last = read_once(task, rec, last)
        rec['legs'].append({'leg': leg, 'end': end, 'terminal': term, 'code': code, 't': round(time.time(), 3), 'last_event_id_sent': sent})
        rec['end'], rec['terminal'], rec['code'] = end, term, code
        if end == 'still-open-after-watch' or (term and code != 'UPSTREAM_STREAM_ERROR'): break
        time.sleep(1.0)
    rec['close_t'] = time.time()
    with lock: res['readers'].append(rec)
ts = [threading.Thread(target=reader, args=(t, k)) for t in res['tasks'] if t.get('stream_url') for k in range(R)]
for t in ts: t.start(); time.sleep(0.1)
print('readers open', len(ts), flush=True)
for t in ts: t.join()
json.dump(res, open(OUT, 'w'), indent=1)
for r in sorted(res['readers'], key=lambda x: (x['task'] or '', x['reader'])):
    print('reader', (r['task'] or '')[:8], r['reader'], r.get('status'), r['end'], r.get('terminal'), r.get('code'), 'events', len(r['events']), 'last', r['events'][-1] if r['events'] else None, flush=True)
