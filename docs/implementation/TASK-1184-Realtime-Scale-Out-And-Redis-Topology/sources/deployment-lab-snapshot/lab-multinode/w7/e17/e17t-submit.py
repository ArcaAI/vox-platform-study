#!/usr/bin/env python3
"""TASK-1184 E-17 T driver (lab-srv-1): submit batch jobs (POST /api/v1/audio/transcription-jobs/transcribe, multipart, agentSlug,
Idempotency-Key per job) and poll GET /api/v1/audio/transcription-jobs/<id>. Audio: a 10-min WAV built by concatenating
speech-0..7 (79 s each). usage: e17t-submit.py submit <out.jsonl> <n> <interval_s> <agentSlug> <wav> | poll <out.jsonl> <timeout_s>"""
import json, sys, time, uuid, http.client, collections
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; VIP = '10.10.1.65'
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")
def req(method, path, body=None, h=None, ctype='application/json', timeout=120):
    c = http.client.HTTPConnection(VIP, 80, timeout=timeout)
    c.request(method, '/api/v1' + path, body=body, headers={'Host': HOST, 'Content-Type': ctype, **(h or {})})
    r = c.getresponse(); d = r.read(); c.close()
    try: return r.status, json.loads(d)
    except Exception: return r.status, {'raw': d[:300].decode(errors='replace')}
s, j = req('POST', '/auth/login', json.dumps({'username': V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], 'password': V['BOOTSTRAP_SUPER_ADMIN_PASSWORD']}))
A = {'Authorization': 'Bearer ' + j['token'], 'x-tenant-id': TENANT}
def jid(j): return j.get('id') or j.get('jobId') or (j.get('job') or {}).get('id')
if sys.argv[1] == 'submit':
    out, n, iv, slug, wav = sys.argv[2], int(sys.argv[3]), float(sys.argv[4]), sys.argv[5], sys.argv[6]
    audio = open(wav, 'rb').read(); f = open(out, 'a')
    for i in range(n):
        b = uuid.uuid4().hex; key = f'e17t-{uuid.uuid4()}'
        parts = [f'--{b}\r\nContent-Disposition: form-data; name="agentSlug"\r\n\r\n{slug}\r\n'.encode(),
                 f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="e17t-{i}.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode(), audio, f'\r\n--{b}--\r\n'.encode()]
        t0 = time.time(); s, j = req('POST', '/audio/transcription-jobs/transcribe', b''.join(parts), {**A, 'Idempotency-Key': key}, f'multipart/form-data; boundary={b}')
        rec = {'i': i, 't0': round(t0, 3), 'http': s, 'id': jid(j), 'key': key}
        if s >= 300: rec['err'] = str(j)[:300]
        f.write(json.dumps(rec) + '\n'); f.flush(); print(json.dumps(rec), flush=True)
        if i < n - 1: time.sleep(iv)
else:
    out, to = sys.argv[2], float(sys.argv[3]); ids = [json.loads(l)['id'] for l in open(out) if l.strip() and json.loads(l).get('id')]
    end = time.time() + to; last = {}
    while time.time() < end:
        for i in ids:
            s, j = req('GET', f'/audio/transcription-jobs/{i}', h=A); last[i] = (j.get('status'), j.get('progress'), (j.get('errorMessage') or j.get('error') or '')[:100] if isinstance(j, dict) else '')
        c = collections.Counter(v[0] for v in last.values()); print(time.strftime('%H:%M:%S', time.gmtime()), dict(c), flush=True)
        if all(v[0] in ('COMPLETED', 'FAILED', 'CANCELLED') for v in last.values()): break
        time.sleep(15)
    json.dump(last, open(out + '.final.json', 'w'))
