#!/usr/bin/env python3
"""TASK-1184 E-20 hang reproduction: one streamed generation (agent lab-e20-qwen-text, max_tokens 600 so it outlives the kill);
find the hope-text pod that owns it (its access log carries the POST correlation id), record the raw SSE byte stream with
timestamps, force-delete that pod after KILL_AT s, and keep reading for WATCH s. Prints every line received after the kill.
usage: e20-hang.py [KILL_AT=4] [WATCH=90]"""
import json, os, socket, subprocess, sys, threading, time, http.client
KILL_AT = float(sys.argv[1]) if len(sys.argv) > 1 else 4; WATCH = float(sys.argv[2]) if len(sys.argv) > 2 else 90; VICTIM = int(sys.argv[3]) if len(sys.argv) > 3 else 0
os.environ['KUBECONFIG'] = '/etc/rancher/k3s/k3s.yaml'
vals = dict(l.strip().split('=', 1) for l in open('/root/lab-secrets/values.env') if '=' in l and not l.startswith('#'))
vals = {k: v.strip().strip('"').strip("'") for k, v in vals.items()}
H = {'Host': 'api.hope.invalid', 'Content-Type': 'application/json'}
def call(m, p, body=None, h=None, timeout=60):
    c = http.client.HTTPConnection('10.10.1.65', 80, timeout=timeout); c.request(m, '/api/v1' + p, body=json.dumps(body) if body is not None else None, headers={**H, **(h or {})}); return c, c.getresponse()
c, r = call('POST', '/auth/login', {'username': vals['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': vals['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}); tok = json.loads(r.read())['token']
A = {'Authorization': 'Bearer ' + tok, 'x-tenant-id': '50000000-0000-0000-0000-000000000001'}
c, r = call('POST', '/text-generations/generate', {'prompt': 'Write a detailed patient information leaflet about managing type 2 diabetes, with ten sections.', 'max_tokens': 600, 'stream': True, 'temperature': 0, 'agentSlug': 'lab-e20-qwen-text'}, A)
cid = r.getheader('x-correlation-id'); j = json.loads(r.read()); su = j['stream_url']; t0 = time.time()
print('POST', r.status, 'cid', cid, 'task', j.get('task_id'), flush=True)
c2, r2 = call('GET', '/' + su, None, {**A, 'Accept': 'text/event-stream'}, timeout=WATCH + 30)
print('GET', r2.status, r2.getheader('content-type'), flush=True)
lines = []; done = threading.Event()
def reader():
    try:
        while True:
            raw = r2.readline()
            if not raw: lines.append((time.time() - t0, '<EOF>')); break
            lines.append((time.time() - t0, raw.decode('utf-8', 'replace').rstrip('\r\n')))
    except Exception as e: lines.append((time.time() - t0, f'<ERROR {type(e).__name__}: {e}>'))
    done.set()
threading.Thread(target=reader, daemon=True).start()
pods = subprocess.run(['kubectl', '-n', 'hope-v2', 'get', 'pod', '-l', 'app=hope-text', '-o', 'name'], capture_output=True, text=True).stdout.split()
owner = None
for p in pods:
    out = subprocess.run(['kubectl', '-n', 'hope-v2', 'logs', p, '--since=60s'], capture_output=True, text=True).stdout
    if (cid and cid in out) or j.get('task_id') in out: owner = p
print('owner pod', owner, 'of', pods, flush=True)
time.sleep(max(0, t0 + KILL_AT - time.time())); tk = time.time() - t0
n_before = len(lines)
victim = owner or sorted(pods)[VICTIM]
subprocess.run(['kubectl', '-n', 'hope-v2', 'delete', victim, '--grace-period=0', '--force'], capture_output=True)
print('killed %s (owner found: %s) at +%.2f s, lines before the kill %d (last: %s)' % (victim, owner, tk, n_before, lines[n_before - 1][1][:80] if n_before else None), flush=True)
done.wait(WATCH)
after = lines[n_before:]
print('lines after the kill: %d' % len(after))
kinds = {}
for t, l in after:
    k = l.split(':', 1)[0] if l and not l.startswith('<') else (l[:20] or '<blank>')
    kinds[k] = kinds.get(k, 0) + 1
print('after-kill line kinds', kinds)
for t, l in after[:12] + ([('...', '...')] if len(after) > 24 else []) + after[-12:]:
    print('  ', t if isinstance(t, str) else '+%.2f' % t, l[:160])
print('stream ended by the server within %.0f s: %s' % (WATCH, done.is_set()))
