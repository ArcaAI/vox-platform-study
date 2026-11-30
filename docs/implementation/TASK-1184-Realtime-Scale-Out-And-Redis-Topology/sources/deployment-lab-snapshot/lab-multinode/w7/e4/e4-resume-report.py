#!/usr/bin/env python3
"""TASK-1184 W7 E-4: per-kill resume behaviour of one e4-run.sh run directory.
usage: e4-resume-report.py <run-dir> [...]   (needs events.log, probe.json, verify.json / verify.err; optional
api-resume-trail.jsonl.gz = the gateway's Shedding / reconnect / grace-window lines saved before any restart)
Per kill: sessions whose first `resumed` came after Redis answered PING again (the run's `redis-back`, used as
Redis Ready) and before the next kill, and the p50/p95 of that delay. Per run: closes by code, gateway sheds by
reason, acked_missing (AC-3)."""
import collections, gzip, json, os, re, statistics as st, sys

def q(xs, p):
    xs = sorted(xs); return xs[min(len(xs) - 1, int(p * (len(xs) - 1) + 0.5))] if xs else None

for d in sys.argv[1:]:
    name = os.path.basename(d.rstrip('/'))
    ev = [l.split() for l in open(f'{d}/events.log') if re.match(r'^\d', l)]
    K = [float(e[0]) for e in ev if e[1].startswith('kill-')]; B = [float(e[0]) for e in ev if e[1].startswith('redis-back')]
    p = json.load(open(f'{d}/probe.json'))['sessions']; n = len(p)
    t0 = min(s['startedAt'] for s in p) / 1000
    total = None
    if os.path.exists(f'{d}/verify.err'):
        m = re.search(r'TOTAL (\{.*\})', open(f'{d}/verify.err').read()); total = json.loads(m.group(1)) if m else None
    print(f'== {name}: {n} sessions, kills at {[round(k - t0) for k in K]} s, Redis back after {[round(b - k, 1) for k, b in zip(K, B)]} s')
    for i, (k, b) in enumerate(zip(K, B)):
        nxt = K[i + 1] if i + 1 < len(K) else 1e18
        delays = []
        for s in p:
            r = [x / 1000 for x in s['resumes'] if b <= x / 1000 < nxt]
            if r: delays.append(min(r) - b)
        print(f'  kill {i + 1}: resumed {len(delays)}/{n}; first `resumed` after Redis back p50 {q(delays, .5) and round(q(delays, .5), 1)} s, p95 {q(delays, .95) and round(q(delays, .95), 1)} s')
    tot_res = sum(len(s['resumes']) for s in p); closes = collections.Counter(c.get('code') for s in p for c in s['closes'])
    print(f'  resumes OK {tot_res} / reconnect attempts {tot_res + sum(v for c, v in closes.items() if c != 1000)} (closes: {dict(closes)})')
    print(f"  sessions sending all audio {sum(s['framesSent'] >= s['framesQueued'] - 1 for s in p)}/{n}; unacked at end {sum(s['framesSent'] - s['maxAck'] for s in p)}")
    t = f'{d}/api-resume-trail.jsonl.gz'
    if os.path.exists(t):
        reasons = collections.Counter(); other = collections.Counter()
        for line in gzip.open(t, 'rt'):
            try: j = json.loads(line)
            except ValueError: continue
            msg = j.get('message', '')
            if msg.startswith('Shedding'): reasons[j.get('reason')] += 1
            else: other[msg[:60]] += 1
        print(f'  gateway sheds by reason: {dict(reasons)}; other: {dict(other.most_common(4))}')
    else:
        print('  gateway shed reasons: NOT CAPTURED (no api-resume-trail.jsonl.gz)')
    if total: print(f"  AC-3: acked_missing {total['acked_missing']} / acked {total['acked']} (duplicates {total['duplicates']}, gaps {total['gaps']})")
