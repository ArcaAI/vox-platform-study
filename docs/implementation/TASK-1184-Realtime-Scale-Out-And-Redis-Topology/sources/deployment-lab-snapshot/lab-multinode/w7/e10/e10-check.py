#!/usr/bin/env python3
"""TASK-1184 E-10 (AC-5): direct session-create probe while the fleet / tenant is at its cap. Runs on lab-load (630).

POST /api/v1/audio/transcription-jobs/stream/session {sampleRate: 16000, agentSlug} with the load generator's API key (the
same tenant as the probe sessions), K times, one per second. Records status, Retry-After, and the body's refusal fields
(code, scope, used, limit, retryAfterSeconds). Only run it while the cap is full: a 201 opens a real session (it is recorded
as a FAIL of AC-5 and left to expire, no socket is opened).
usage: e10-check.py <out.jsonl> <tag> [K=3]   env HOPE_API_KEY (loadgen.env), AGENT
"""
import json, os, sys, time, http.client
OUT, TAG = sys.argv[1], sys.argv[2]; K = int(sys.argv[3]) if len(sys.argv) > 3 else 3
AGENT = os.environ.get('AGENT', 'lab-realtime-transcription-vllm')
f = open(OUT, 'a')
for i in range(K):
    t0 = time.time(); rec = {'tag': TAG, 'i': i, 't0': round(t0, 3)}
    try:
        c = http.client.HTTPConnection('api.hope.invalid', 80, timeout=30)
        c.request('POST', '/api/v1/audio/transcription-jobs/stream/session', body=json.dumps({'sampleRate': 16000, 'agentSlug': AGENT}),
                  headers={'Content-Type': 'application/json', 'X-API-Key': os.environ['HOPE_API_KEY']})
        r = c.getresponse(); b = r.read(); c.close()
        rec.update(status=r.status, retry_after=r.getheader('Retry-After'), ms=round((time.time() - t0) * 1000, 1))
        try: j = json.loads(b)
        except Exception: j = {'raw': b[:200].decode('utf-8', 'replace')}
        d = j.get('details') if isinstance(j.get('details'), dict) else {}
        rec['body'] = {k: (j.get(k) if k in j else d.get(k)) for k in ('code', 'message', 'scope', 'used', 'limit', 'retryAfterSeconds', 'sessionId')}
    except Exception as e:  # noqa: BLE001
        rec.update(status=0, err=f'{type(e).__name__}: {e}'[:160])
    f.write(json.dumps(rec) + '\n'); f.flush(); print(json.dumps(rec), flush=True); time.sleep(1)
