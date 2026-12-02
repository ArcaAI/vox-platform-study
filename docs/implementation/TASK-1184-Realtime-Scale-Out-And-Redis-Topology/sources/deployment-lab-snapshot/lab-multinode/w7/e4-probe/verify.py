#!/usr/bin/env python3
"""TASK-1184 W7 E-4/E-6 verifier: compare what each probe session was ACKED with the seqs present in Redis.
Runs on lab-srv-1. Needs STT's consumed-portion trim OFF for the run (stt.streaming.audioTrimIntervalS=0), else
consumed entries are gone by design. usage: verify.py <probe.json> [redis-pod] > verify.json
Per session: acked = 1..maxAck (acks are cumulative). Reports acked_missing (AC-3/AC-4: must be 0), duplicates,
gaps (missing seqs overall), present, framesSent.
TASK-1184 W8 E4: also sent_missing = seqs 1..framesSent absent from Redis (frames the client SENT that the stream never
held, acked or not: the pre-`ready` drop), first_seq / last_seq present, and per-run counts of short sessions."""
import json, os, subprocess, sys
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
probe = json.load(open(sys.argv[1])); pod = sys.argv[2] if len(sys.argv) > 2 else 'hope-redis-0'
out = []; tot = dict(sessions=0, acked=0, acked_missing=0, duplicates=0, gaps=0, present=0, sent=0, sent_missing=0, sessions_short=0, sessions_first_seq_not_1=0)
for s in probe['sessions']:
    sid = s['sessionId']; key = 'stt:{%s}:audio' % sid
    cmd = ['kubectl', '-n', 'hope-v2', 'exec', pod, '--', 'sh', '-c', f'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning --no-raw XRANGE \'{key}\' - +']
    # --no-raw: binary audio is escaped (\\xNN) and every reply element is one line: ... 3) "seq" / 4) "123"
    raw = subprocess.run(cmd, capture_output=True, timeout=180).stdout.decode('latin-1').splitlines()
    vals = [l.rsplit(') ', 1)[-1].strip().strip('"') for l in raw]  # nested: '   2)  1) "seq"' -> last element
    seqs = [int(vals[i + 1]) for i in range(len(vals) - 1) if vals[i] == 'seq' and vals[i + 1].isdigit()]
    present = set(seqs); dup = len(seqs) - len(present); mx = s['maxAck']
    acked_missing = sorted(x for x in range(1, mx + 1) if x not in present)
    top = max([s['framesSent']] + list(present or [0]))
    gaps = sorted(x for x in range(1, top + 1) if x not in present)
    sent_missing = sorted(x for x in range(1, s['framesSent'] + 1) if x not in present)
    first_seq = min(present) if present else None; last_seq = max(present) if present else None
    r = dict(sessionId=sid, framesSent=s['framesSent'], maxAck=mx, present=len(present), duplicates=dup, acked_missing=len(acked_missing),
             acked_missing_sample=acked_missing[:10], gaps=len(gaps), gap_sample=gaps[:10], sent_missing=len(sent_missing), sent_missing_sample=sent_missing[:10], first_seq=first_seq, last_seq=last_seq, resumes=len(s['resumes']),
             closes=[c.get('code') for c in s['closes']], finished=s['finished'], errors=len(s['errors']))
    out.append(r)
    for k, v in (('sessions', 1), ('acked', mx), ('acked_missing', len(acked_missing)), ('duplicates', dup), ('gaps', len(gaps)), ('present', len(present)), ('sent', s['framesSent']), ('sent_missing', len(sent_missing)),
                 ('sessions_short', int(len(sent_missing) > 0)), ('sessions_first_seq_not_1', int(first_seq != 1))):
        tot[k] += v
json.dump(dict(total=tot, sessions=out), sys.stdout, indent=1)
print('\nTOTAL', json.dumps(tot), file=sys.stderr)
