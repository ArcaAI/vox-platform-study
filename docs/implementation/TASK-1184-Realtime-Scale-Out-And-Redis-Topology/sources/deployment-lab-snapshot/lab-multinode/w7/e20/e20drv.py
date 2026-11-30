#!/usr/bin/env python3
"""TASK-1184 E-20 (OD-W7-42): client-side text-generation integrity across connection drop and restore. Runs on lab-srv-1.

C workers, each sending one request at a time for DUR seconds through Traefik, to agent AGENT (default lab-e20-qwen-text):
even-index workers stream (POST /text-generations/generate {stream:true} -> {task_id, stream_url}, then GET <stream_url> SSE),
odd-index workers do not. Fixed prompt per worker (deterministic input; content is NOT compared, OD-W7-42).

Per request it records: logical id (client uuid), the POST's x-correlation-id (= AiInferenceAttempt.requestId, used for the
side-effect count), task id, every SSE event (type, id, t), the terminal event (done|error) and finish reason, and the outcome:
  complete            streamed: a `done` event (possibly after a resume); non-streamed: HTTP 200 with a parsable body
  explicit_error      an HTTP status >= 400, an SSE `error` event, or a transport error RAISED to the client (reset/timeout)
  silent_truncation   a stream that ended cleanly (EOF) with no terminal event and could not be resumed
  hang_no_terminal    a stream still open after HANG_S (240) s with only keepalive comments arriving (the E-20 text-run defect)
SSE is read with HTTPResponse.readline() (chunked decoding: EOF at the final chunk; the first version read the raw socket
and never saw EOF on a keep-alive connection, 2026-11-23 10:20Z). On a broken stream (EOF without a terminal, or a transport error mid-stream) the client tries to RESUME up to 3 times within
30 s: GET <stream_url> with header Last-Event-ID = the last event id seen. The resume outcome is recorded (resumed_complete,
resume_refused <status>, resume_error, resume_empty) so the report can say whether a dropped stream resumes or must be retried.

Client-drop fault: --kill-at a,b (seconds after start): at each time every in-flight request has its socket shut down by the
client (both directions), as a client network drop; streamed ones then go through the resume path above.

usage: e20drv.py <out.jsonl> <C> <DUR s> [--kill-at a,b] [--max-tokens 200]   env: values.env admin creds, API_BASE, API_HOST, AGENT
"""
import json, os, sys, threading, time, uuid, http.client, socket, urllib.parse, argparse

ap = argparse.ArgumentParser(); ap.add_argument('out'); ap.add_argument('C', type=int); ap.add_argument('DUR', type=float)
ap.add_argument('--kill-at', default=''); ap.add_argument('--max-tokens', type=int, default=200)
a = ap.parse_args()
BASE = os.environ.get('API_BASE', 'http://10.10.1.65/api/v1'); HOST = os.environ.get('API_HOST', 'api.hope.invalid')
AGENT = os.environ.get('AGENT', 'lab-e20-qwen-text'); ARCA = '50000000-0000-0000-0000-000000000001'
U = urllib.parse.urlparse(BASE); PFX = U.path.rstrip('/')
KILLS = [float(x) for x in a.kill_at.split(',') if x]
HANG_S = float(os.environ.get('HANG_S', '240'))  # a stream with no terminal after this long (only comments arriving) is recorded as hang_no_terminal
lock = threading.Lock(); live = {}  # request uuid -> socket (for client-drop kills)
f = open(a.out, 'w'); T0 = time.time(); END = T0 + a.DUR

def conn(timeout=300):
    return http.client.HTTPConnection(U.hostname, U.port or 80, timeout=timeout)

def call(method, path, body=None, headers=None, rid=None, stream=False, timeout=300):
    c = conn(timeout); h = {'Host': HOST, 'Content-Type': 'application/json', **(headers or {})}
    c.request(method, PFX + path, body=json.dumps(body) if body is not None else None, headers=h)
    if rid and c.sock: live[rid] = c.sock
    r = c.getresponse()
    return c, r

def login():
    vals = {}
    for l in open('/root/lab-secrets/values.env'):
        if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); vals[k] = v.strip().strip('"').strip("'")
    c, r = call('POST', '/auth/login', {'username': vals['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': vals['BOOTSTRAP_SUPER_ADMIN_PASSWORD']})
    tok = json.loads(r.read())['token']; c.close(); return tok

TOK = login(); AUTH = {'Authorization': 'Bearer ' + TOK, 'x-tenant-id': ARCA}
TOPICS = ['a post-viral cough', 'mild seasonal asthma', 'a sprained ankle', 'tension headaches', 'iron deficiency', 'high blood pressure follow-up', 'poor sleep and fatigue', 'lower back pain after lifting']

def read_sse(r, rec, rid):
    """Read SSE until a terminal event or EOF. Returns (terminal, finish, last_id, eof_clean)."""
    ev = None; last_id = rec.get('last_id'); term = None; fin = None
    while True:
        try: raw = r.readline()
        except Exception as e:  # noqa: BLE001 - transport error mid-stream
            rec.setdefault('stream_errors', []).append([round(time.time() - T0, 3), f'{type(e).__name__}: {e}'[:120]]); return term, fin, last_id, False
        if not raw: return term, fin, last_id, True
        line = raw.decode('utf-8', 'replace').rstrip('\r\n')
        if line.startswith(':'):
            rec['comments'] = rec.get('comments', 0) + 1
            if time.time() - rec['t0'] > HANG_S: return 'hang', None, last_id, False
            continue
        if line.startswith('id:'): last_id = line[3:].strip(); rec['last_id'] = last_id; continue
        if line.startswith('event:'): ev = line[6:].strip(); continue
        if not line.startswith('data:'): continue
        try: d = json.loads(line[5:].strip())
        except Exception: d = {}
        et = ev or (d.get('type') if isinstance(d, dict) else None)
        rec.setdefault('events', []).append([et, last_id, round(time.time() - T0, 3)])
        if et == 'chunk' and rec.get('ttft') is None: rec['ttft'] = round(time.time() - rec['t0'], 3)
        if et in ('done', 'error'):
            pd = d.get('data') if isinstance(d, dict) and isinstance(d.get('data'), dict) else (d if isinstance(d, dict) else {})
            term = et; fin = pd.get('finish_reason') or pd.get('code') or pd.get('error_code') or pd.get('error')
            return term, fin, last_id, False

def one(i, n, stream):
    rid = str(uuid.uuid4()); t0 = time.time()
    prompt = f'Write a short, plain-language patient information note (about 150 words) about {TOPICS[i % len(TOPICS)]}. Use three short paragraphs.'
    rec = {'rid': rid, 'w': i, 'n': n, 'stream': stream, 't0': round(t0, 3), 'start': round(t0 - T0, 3)}
    body = {'prompt': prompt, 'max_tokens': a.max_tokens, 'stream': stream, 'temperature': 0.0, 'agentSlug': AGENT}
    try:
        c, r = call('POST', '/text-generations/generate', body, AUTH, rid=rid)
        rec['post_status'] = r.status; rec['cid'] = r.getheader('x-correlation-id') or r.getheader('x-request-id')
        txt = r.read(); c.close()
        if r.status >= 400:
            rec.update(outcome='explicit_error', status=r.status, err=txt[:200].decode('utf-8', 'replace'))
        elif not stream:
            try:
                j = json.loads(txt); u = j.get('usage') or (j.get('data') or {}).get('usage') or {}
                rec.update(outcome='complete', status=r.status, out_tokens=u.get('completion_tokens') or u.get('output_tokens'), body_bytes=len(txt))
            except Exception:
                rec.update(outcome='silent_truncation', status=r.status, err='200 with an unparsable body', body_bytes=len(txt))
        else:
            j = json.loads(txt); su = j.get('stream_url'); rec['task'] = j.get('task_id')
            c2, r2 = call('GET', '/' + su.lstrip('/'), None, {**AUTH, 'Accept': 'text/event-stream'}, rid=rid)
            rec['get_status'] = r2.status
            if r2.status >= 400:
                rec.update(outcome='explicit_error', status=r2.status, err=r2.read()[:200].decode('utf-8', 'replace')); c2.close()
            else:
                term, fin, last, eof = read_sse(r2, rec, rid); c2.close()
                resumes = []
                tdead = time.time() + 30
                if term == 'hang':
                    rec.update(outcome='hang_no_terminal', status=r2.status, terminal=None); term = 'hang_recorded'
                while term is None and term != 'hang_recorded' and len(resumes) < 3 and time.time() < tdead:
                    # broken stream: try to resume from the last event id
                    time.sleep(1.0 * (len(resumes) + 1))
                    att = {'t': round(time.time() - T0, 3), 'last_event_id': last, 'eof_clean': eof}
                    try:
                        hdr = {**AUTH, 'Accept': 'text/event-stream'}
                        if last: hdr['Last-Event-ID'] = last
                        c3, r3 = call('GET', '/' + su.lstrip('/'), None, hdr, rid=rid)
                        att['status'] = r3.status
                        if r3.status >= 400:
                            att['body'] = r3.read()[:160].decode('utf-8', 'replace'); c3.close(); resumes.append(att)
                            if r3.status in (401, 403, 404, 410): break
                            continue
                        n0 = len(rec.get('events', [])); term, fin, last, eof = read_sse(r3, rec, rid); c3.close()
                        att['events_after'] = len(rec.get('events', [])) - n0
                        # did the resume replay events we already had? (an id at or below the one we sent)
                        ids = [e[1] for e in rec.get('events', [])[n0:] if e[1]]
                        if att['last_event_id'] and ids:
                            try: att['replayed_old'] = sum(1 for x in ids if int(x.rsplit(':', 1)[1]) <= int(att['last_event_id'].rsplit(':', 1)[1]))
                            except Exception: pass
                        att['terminal'] = term
                    except Exception as e:  # noqa: BLE001
                        att['error'] = f'{type(e).__name__}: {e}'[:120]
                    resumes.append(att)
                if resumes: rec['resumes'] = resumes
                if term == 'hang_recorded': pass
                else:
                 rec.update(terminal=term, finish=fin, status=r2.status)
                if term == 'hang_recorded': pass
                elif term == 'done': rec['outcome'] = 'complete' if not resumes else 'resumed_complete'
                elif term == 'error': rec['outcome'] = 'explicit_error'
                elif resumes and any(x.get('status', 0) >= 400 or x.get('error') for x in resumes): rec['outcome'] = 'explicit_error'
                elif rec.get('stream_errors'): rec['outcome'] = 'explicit_error'
                else: rec['outcome'] = 'silent_truncation'
    except Exception as e:  # noqa: BLE001 - a transport error the client SEES
        rec.update(outcome='explicit_error', status=0, err=f'{type(e).__name__}: {e}'[:200])
    rec['lat'] = round(time.time() - t0, 3); live.pop(rid, None)
    with lock: f.write(json.dumps(rec) + '\n'); f.flush()
    return rec

def worker(i):
    n = 0
    while time.time() < END:
        r = one(i, n, i % 2 == 0); n += 1
        if r['outcome'] != 'complete' and r['outcome'] != 'resumed_complete': time.sleep(1.0)

def killer():
    for k in KILLS:
        time.sleep(max(0, T0 + k - time.time()))
        socks = list(live.items()); n = 0
        for rid, s in socks:
            try: s.shutdown(socket.SHUT_RDWR); n += 1
            except Exception: pass
        with lock: f.write(json.dumps({'kill': round(time.time() - T0, 3), 'sockets': n}) + '\n'); f.flush()

ts = [threading.Thread(target=worker, args=(i,)) for i in range(a.C)]
if KILLS: threading.Thread(target=killer, daemon=True).start()
for t in ts: t.start(); time.sleep(0.3)
for t in ts: t.join()
f.close()
rows = [json.loads(l) for l in open(a.out) if l.strip()]; reqs = [r for r in rows if 'rid' in r]
import collections
oc = collections.Counter((r['stream'], r['outcome']) for r in reqs)
print(f'requests {len(reqs)} outcomes {dict(oc)} kills {[r for r in rows if "kill" in r]}')
