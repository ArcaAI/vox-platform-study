#!/usr/bin/env python3
"""TASK-1184 E-17 T2-R driver (lab-srv-1): batch jobs from SEVERAL owners (stt.batch.maxActiveJobsPerUser is 5 per owner).
Users from /root/lab-secrets/e17-users.env (e17t2r-users.py; user's word 2026-11-29). Each user logs in once (tenantKey),
then submits <per_user> jobs; the users run in parallel threads. Jobs are read back with their OWNER's token.
usage: e17t2r-submit.py submit <out.jsonl> <users> <per_user> <agentSlug> <wav>
       e17t2r-submit.py poll <out.jsonl> <timeout_s>          (writes <out>.final.json)
       e17t2r-submit.py get <out.jsonl>                       (one JSON line per job: status, timings, sizes, punctuation
                                                               counts, transcript sha; never the text)
Never prints a password or a token."""
import collections, hashlib, json, sys, threading, time, uuid, http.client
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; VIP = '10.10.1.65'
import os
U = []
if os.path.exists('/root/lab-secrets/e17-users.env'):
    for l in open('/root/lab-secrets/e17-users.env'):
        if l.startswith('E17U'): U.append(json.loads(l.strip().split('=', 1)[1]))
# T2-R2: no test users (5 jobs fit maxActiveJobsPerUser 5): the bootstrap super admin, as in T-R
if not U or os.environ.get('E17_ADMIN') == '1': U = [{'admin': True, 'id': 'admin'}]
PARALLEL = os.environ.get('E17_PARALLEL') == '1'  # T2-R2 U5: no upload lock (the F-T2R-2 load)
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")


def req(method, path, body=None, h=None, ctype='application/json', timeout=300):
    c = http.client.HTTPConnection(VIP, 80, timeout=timeout)
    c.request(method, '/api/v1' + path, body=body, headers={'Host': HOST, 'Content-Type': ctype, **(h or {})})
    r = c.getresponse(); d = r.read(); c.close()
    try: return r.status, json.loads(d)
    except Exception: return r.status, {'raw': d[:300].decode(errors='replace')}


def tenant_key():
    for attempt in range(6):
        s, j = req('POST', '/auth/login', json.dumps({'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}))
        if s < 300 and j.get('token'): break
        print(f'admin login {s}: retry in 20 s', flush=True); time.sleep(20)
    else: raise SystemExit('admin login failed')
    a = {'Authorization': 'Bearer ' + j['token'], 'x-tenant-id': TENANT}
    s, j = req('GET', f'/admin/tenants/{TENANT}', h=a); d = j.get('data', j)
    return d.get('tenantKey') or d.get('key') or d.get('slug')


def tokens(n):
    T = {}; tk = None if U[0].get('admin') else tenant_key()
    for x in U[:n]:
        for attempt in range(6):
            body = {'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']} if x.get('admin') else {'username': x['u'], 'password': x['p'], 'tenantKey': tk}
            s, j = req('POST', '/auth/login', json.dumps(body))
            if s < 300 and j.get('token'): T[x['id']] = {'Authorization': 'Bearer ' + j['token'], 'x-tenant-id': TENANT}; break
            print(f"login {x.get('u', 'admin')} {s} {j.get('code') if isinstance(j, dict) else ''}: retry in 20 s", flush=True); time.sleep(20)
        else: raise SystemExit(f"login {x.get('u', 'admin')} failed")
        time.sleep(3)
    return T


def jid(j): return j.get('id') or j.get('jobId') or (j.get('job') or {}).get('id')


cmd = sys.argv[1]
if cmd == 'submit':
    out, nu, per, slug, wav = sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5], sys.argv[6]
    audio = open(wav, 'rb').read(); T = tokens(nu); lock = threading.Lock(); up = threading.Lock(); f = open(out, 'a')
    TH = int(os.environ.get('E17_THREADS', '1'))  # threads per user

    def run(uid, h):
        for i in range(per):
            b = uuid.uuid4().hex; key = f'e17t2r-{uuid.uuid4()}'
            parts = [f'--{b}\r\nContent-Disposition: form-data; name="agentSlug"\r\n\r\n{slug}\r\n'.encode(),
                     f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="e17t2r-{i}.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode(), audio, f'\r\n--{b}--\r\n'.encode()]
            # one upload in flight at a time: 5 concurrent 100 MB uploads OOMKilled the api (2 GiB) in run M
            with (threading.Lock() if PARALLEL else up):
                t0 = time.time()
                try: s, j = req('POST', '/audio/transcription-jobs/transcribe', b''.join(parts), {**h, 'Idempotency-Key': key}, f'multipart/form-data; boundary={b}')
                except Exception as e: s, j = 599, {'raw': f'{type(e).__name__}: {e}'[:200]}
            rec = {'owner': uid, 'i': i, 't0': round(t0, 3), 't1': round(time.time(), 3), 'http': s, 'id': jid(j) if isinstance(j, dict) else None, 'idem': key}
            if s >= 300: rec['err'] = str(j)[:300]
            with lock: f.write(json.dumps(rec) + '\n'); f.flush(); print(json.dumps(rec), flush=True)
    th = [threading.Thread(target=run, args=(uid, h)) for uid, h in T.items() for _ in range(TH)]
    [t.start() for t in th]; [t.join() for t in th]
else:
  if cmd == 'recent':  # the owner's newest batch jobs (id, status, createdAt): rows before vs after the T2-R2 refusals
    T = tokens(1)
    for uid, h in T.items():
        s, j = req('GET', '/audio/transcription-jobs?limit=20', h=h)
        it = j if isinstance(j, list) else (j.get('data') or j.get('items') or []) if isinstance(j, dict) else []
        print('http', s, 'rows', len(it), 'total', j.get('total') if isinstance(j, dict) else None, flush=True)
        for x in it: print('row', x.get('id'), x.get('status'), x.get('createdAt'), flush=True)
  elif cmd == 'mine':  # every user's own in-flight batch jobs (status only), to find rows no run file knows
    T = tokens(len(U))
    for uid, h in T.items():
        s, j = req('GET', '/audio/transcription-jobs?limit=100', h=h)
        it = j if isinstance(j, list) else (j.get('data') or j.get('items') or []) if isinstance(j, dict) else []
        for x in it:
            if x.get('status') in ('QUEUED', 'PROCESSING'): print('inflight', uid, x.get('id'), x.get('status'), x.get('jobType'), x.get('createdAt'), flush=True)
        print('user', uid, s, len(it), 'rows', flush=True)
  else:
    out = sys.argv[2]; R = [json.loads(l) for l in open(out) if l.strip() and json.loads(l).get('id')]
    T = tokens(len({r['owner'] for r in R}))
    if cmd == 'cancel':  # POST /cancel for every job of the run still QUEUED or PROCESSING (owner's token)
        for r in R:
            s, j = req('GET', f"/audio/transcription-jobs/{r['id']}", h=T[r['owner']]); st = j.get('status') if isinstance(j, dict) else None
            if st in ('QUEUED', 'PROCESSING'):
                s2, j2 = req('POST', f"/audio/transcription-jobs/{r['id']}/cancel", b'{}', T[r['owner']])
                print('cancel', r['id'], st, s2, '' if s2 < 300 else str(j2)[:160], flush=True)
            else: print('skip', r['id'], st, flush=True)
    elif cmd == 'poll':
        end = time.time() + float(sys.argv[3]); last = {}
        while time.time() < end:
            for r in R:
                s, j = req('GET', f"/audio/transcription-jobs/{r['id']}", h=T[r['owner']])
                last[r['id']] = (j.get('status'), (j.get('errorMessage') or j.get('error') or '')[:120] if isinstance(j, dict) else str(s))
            c = collections.Counter(v[0] for v in last.values()); print(time.strftime('%H:%M:%S', time.gmtime()), dict(c), flush=True)
            if all(v[0] in ('COMPLETED', 'FAILED', 'CANCELLED') for v in last.values()): break
            time.sleep(15)
        json.dump(last, open(out + '.final.json', 'w'))
    else:
        for r in R:
            s, j = req('GET', f"/audio/transcription-jobs/{r['id']}", h=T[r['owner']])
            txt = j.get('resultText'); rm = j.get('resultMetadata') or {}; segs = rm.get('segments')
            body = len(json.dumps({'resultText': txt, 'resultMetadata': rm}).encode())
            p = {c: txt.count(c) for c in '.,?!'} if isinstance(txt, str) else None
            print(json.dumps({'id': r['id'], 'owner': r['owner'], 'http': s, 'status': j.get('status'), 'error': j.get('errorMessage') or j.get('errorCode'),
                              'created': j.get('createdAt'), 'started': j.get('startedAt'), 'completed': j.get('completedAt'),
                              'chars': len(txt) if isinstance(txt, str) else None, 'sha': hashlib.sha256(txt.encode()).hexdigest()[:16] if isinstance(txt, str) else None,
                              'segs': len(segs) if isinstance(segs, list) else None, 'audio_s': rm.get('duration_seconds'), 'proc_s': rm.get('processing_time_seconds'),
                              'result_bytes': body, 'punct': p}), flush=True)
