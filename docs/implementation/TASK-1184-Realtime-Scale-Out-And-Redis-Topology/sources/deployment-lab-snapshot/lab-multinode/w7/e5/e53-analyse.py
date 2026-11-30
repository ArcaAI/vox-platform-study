#!/usr/bin/env python3
"""TASK-1184 W7 caveat #53 proof: does the load driver's ~263 s EOU→final p95 come from ONE final per session whose
`endTime` points at the start of its audio? Reads an e4-run.sh directory whose probe ran with --log-finals.
For each final: lag = arrival (ms since the session's first frame) − endTime×1000 (frames go out in real time from the
first frame, so this is the driver's EOU→final up to the frame quantum). Prints the lag distribution, the outliers
(lag > 10 s) with their endTime/startTime/seq/chars/type and arrival relative to the session's last frame.
usage: e53-analyse.py <run-dir>"""
import collections, json, statistics as st, sys

d = sys.argv[1]
p = json.load(open(f'{d}/probe.json'))['sessions']
lags, out, per = [], [], collections.Counter()
FRAME_MS = 80
for s in p:
    fins = s.get('finals') or []
    last_frame_ms = s['framesSent'] * FRAME_MS
    for f in fins:
        if f.get('endTime') is None: continue
        lag = f['atMs'] - f['endTime'] * 1000
        lags.append(lag)
        if lag > 10_000:
            per[s['sessionId']] += 1
            out.append((s['sessionId'][-6:], round(lag / 1000, 1), f.get('startTime'), f.get('endTime'), f.get('seq'), f.get('chars'), f.get('type'),
                        round((f['atMs'] - last_frame_ms) / 1000, 1)))
q = lambda xs, x: sorted(xs)[min(len(xs) - 1, int(x * (len(xs) - 1) + 0.5))] if xs else None
print(f'sessions {len(p)}, finals {len(lags)}; lag p50 {q(lags, .5)} ms, p95 {q(lags, .95)} ms, p99 {q(lags, .99)} ms, max {max(lags) if lags else None} ms')
print(f'finals with lag > 10 s: {len(out)} in {len(per)} sessions; per-session count {dict(collections.Counter(per.values()))}')
print('sample (session, lag s, startTime, endTime, seq, chars, type, arrival − last frame s):')
for r in out[:12]: print('  ', r)
if out:
    et = [r[3] for r in out]; print(f'outlier endTime: min {min(et)} max {max(et)} median {st.median(et)}; arrival − last frame median {st.median(r[7] for r in out)} s')
