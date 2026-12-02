#!/usr/bin/env python3
"""TASK-1184 E-5 v3 caveat #90 (2026-11-23): does Traefik's hope-api-retry replay a creating POST that already reached a gateway
pod when that pod is killed mid-request? Runs on lab-srv-1 (it has kubectl).

Background: PACED workers (default 1, keep-alive connection reused, 1 POST every 0.8 s = 75/min, under the gateway throttle of
about 150/min) send POST admin/consultation-context-schemas {slug, name} for the whole run (rows == client 201s check).
Kill rounds (default 3), each:
  1. open SLOW POSTs (default 4, one fresh connection each): headers + the first half of the JSON body, then stop sending.
     Traefik has already forwarded the request to a gateway pod, which waits for the rest of the body.
  2. force-delete one gateway pod (alternating between the two that exist), while those POSTs are mid-request
  3. after HOLD s send the rest of each body and read the response (or the transport error)
  4. wait until hope-api is 2/2 ready again, pause, next round
Per POST: slug, kind (paced|slow), round, start/end epoch, status, code, id. A replay cannot add a second row (slug is unique per
tenant in the DB): it shows as a 409 on a slug this client sent once, or as RetryAttempts > 0 in Traefik's access log.
usage: e5-dup.py <out.jsonl> [rounds=3] [slow=4] [hold=1.5] [paced_workers=1] [interval=0.8]
env KILL=external (v3b, 2026-11-23): a `--force --grace-period=0` pod delete does NOT break an in-flight request (the container
still gets SIGTERM and NestJS drains it: v3a, 12/12 slow POSTs answered 201 by the victim pod 1.2 s after the delete). With
KILL=external the driver writes /tmp/e5d-ready-<round> (victim pod name) after the half bodies are sent and waits (up to 60 s) for
/tmp/e5d-killed-<round>, written by e5v3-dup.sh on pve-node1 after it SIGKILLs the victim's api process from its node; then it
sends the rest of each body. HOLD becomes the pause after the kill.
"""
import json, os, sys, time, threading, uuid, http.client, subprocess
OUT = sys.argv[1]; ROUNDS = int(sys.argv[2]) if len(sys.argv) > 2 else 3; SLOW = int(sys.argv[3]) if len(sys.argv) > 3 else 4
HOLD = float(sys.argv[4]) if len(sys.argv) > 4 else 1.5; PW = int(sys.argv[5]) if len(sys.argv) > 5 else 1
IV = float(sys.argv[6]) if len(sys.argv) > 6 else 0.8
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; PATH = '/api/v1/admin/consultation-context-schemas'
KC = ['kubectl', '--kubeconfig', '/etc/rancher/k3s/k3s.yaml', '-n', 'hope-v2']
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
c = http.client.HTTPConnection('10.10.1.65', 80, timeout=30)
c.request('POST', '/api/v1/auth/login', body=json.dumps({'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}),
          headers={'Host': HOST, 'Content-Type': 'application/json'})
TOK = json.loads(c.getresponse().read())['token']; c.close()
HDR = {'Host': HOST, 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOK, 'x-tenant-id': TENANT}
RUN = uuid.uuid4().hex[:6]; f = open(OUT, 'a'); lock = threading.Lock(); stop = threading.Event()
def write(rec):
    with lock: f.write(json.dumps(rec) + '\n'); f.flush()
def parse(st, body, rec):
    rec['status'] = st
    try: j = json.loads(body)
    except Exception: j = {}
    rec['id'] = j.get('id') if st < 300 else None
    if st >= 300: rec['code'] = j.get('code') or j.get('error'); rec['msg'] = str(j.get('message'))[:120]
def paced(w):
    conn = None; n = 0
    while not stop.is_set():
        slug = f'e5d_{RUN}_p{w}_{n}'; n += 1; rec = {'slug': slug, 'kind': 'paced', 'w': w, 't0': round(time.time(), 3)}
        try:
            if conn is None: conn = http.client.HTTPConnection('10.10.1.65', 80, timeout=30)
            conn.request('POST', PATH, body=json.dumps({'slug': slug, 'name': f'E-5 #90 {slug}'}), headers=HDR)
            r = conn.getresponse(); parse(r.status, r.read(), rec)
        except Exception as e:  # noqa: BLE001
            rec.update(status=0, err=f'{type(e).__name__}: {e}'[:160]); conn = None
        rec['t1'] = round(time.time(), 3); write(rec); time.sleep(IV)
def gw_pods():
    o = subprocess.run(KC + ['get', 'pod', '-l', 'app=hope-api', '-o', 'go-template={{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{.spec.nodeName}}\n{{end}}{{end}}'],
                       capture_output=True, text=True).stdout
    return sorted(l.split() for l in o.splitlines() if l.strip())
def slow_post(rnd, i, results, sent):
    slug = f'e5d_{RUN}_r{rnd}_s{i}'; body = json.dumps({'slug': slug, 'name': f'E-5 #90 slow {slug}'}).encode(); half = len(body) // 2
    rec = {'slug': slug, 'kind': 'slow', 'round': rnd, 'i': i, 't0': round(time.time(), 3)}
    try:
        s = http.client.HTTPConnection('10.10.1.65', 80, timeout=60); s.putrequest('POST', PATH, skip_host=True, skip_accept_encoding=True)
        for k, v in {**HDR, 'Content-Length': str(len(body))}.items(): s.putheader(k, v)
        s.endheaders(); s.send(body[:half]); rec['half_sent_t'] = round(time.time(), 3); sent.set()
        if os.environ.get('KILL') == 'external':
            tw = time.time()
            while not os.path.exists(f'/tmp/e5d-killed-{rnd}') and time.time() - tw < 60: time.sleep(0.1)
        time.sleep(HOLD); s.send(body[half:]); rec['rest_sent_t'] = round(time.time(), 3)
        r = s.getresponse(); parse(r.status, r.read(), rec); s.close()
    except Exception as e:  # noqa: BLE001
        rec.update(status=0, err=f'{type(e).__name__}: {e}'[:160])
    rec['t1'] = round(time.time(), 3); write(rec); results.append(rec)
ps = [threading.Thread(target=paced, args=(w,), daemon=True) for w in range(PW)]
for t in ps: t.start()
time.sleep(15)
for rnd in range(1, ROUNDS + 1):
    pods = gw_pods(); victim = pods[(rnd - 1) % len(pods)][0] if pods else None
    results = []; evs = [threading.Event() for _ in range(SLOW)]
    th = [threading.Thread(target=slow_post, args=(rnd, i, results, evs[i])) for i in range(SLOW)]
    for t in th: t.start()
    for e in evs: e.wait(10)
    if os.environ.get('KILL') == 'external':
        open(f'/tmp/e5d-ready-{rnd}', 'w').write(victim); tw = time.time()
        while not os.path.exists(f'/tmp/e5d-killed-{rnd}') and time.time() - tw < 60: time.sleep(0.1)
        tk = time.time(); info = open(f'/tmp/e5d-killed-{rnd}').read().strip() if os.path.exists(f'/tmp/e5d-killed-{rnd}') else 'TIMEOUT'
        write({'kill': rnd, 'pod': victim, 'pods_before': pods, 't': round(tk, 3), 'mode': 'sigkill-from-node', 'info': info[:200]})
    else:
        time.sleep(0.3); tk = time.time()
        d = subprocess.run(KC + ['delete', 'pod', victim, '--grace-period=0', '--force'], capture_output=True, text=True)
        write({'kill': rnd, 'pod': victim, 'pods_before': pods, 't': round(tk, 3), 'rc': d.returncode, 'err': d.stderr.strip()[:160]})
    for t in th: t.join()
    print('round', rnd, 'victim', victim, 'slow', sorted((r['status'], r.get('code')) for r in results), flush=True)
    subprocess.run(KC + ['rollout', 'status', 'deploy/hope-api', '--timeout=300s'], capture_output=True)
    write({'gateway_back': rnd, 't': round(time.time(), 3), 'pods': gw_pods()}); time.sleep(20)
stop.set(); time.sleep(IV + 1); f.close()
import collections
rows = [json.loads(l) for l in open(OUT) if l.strip()]; P = [r for r in rows if 'slug' in r]
print('posts', len(P), dict(collections.Counter((r['kind'], r['status']) for r in P)), flush=True)
