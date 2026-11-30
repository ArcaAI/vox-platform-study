#!/usr/bin/env python3
"""TASK-1184 W8 acceptance: one table row per e4-run directory (w8-acc.sh), from probe.json (--log-finals),
verify.json, sampler.log (w8-sampler.sh), stt-logcounts.txt and events.log.
  spread      steady-state mean `active_sessions` per STT pod (worker hash; sampler fixed 2026-11-22, A1/A3 first pass had none), max/min deviation from the pod mean
  consumers   XINFO CONSUMERS per audio stream: samples where >= 2 consumers were ACTIVE (idle < 15 s), and where >= 2
              were merely registered (a dead pod's consumer stays registered until cleaned)
  finals      duplicate finals: in a session, a final whose [start,end] overlaps an earlier final by > 50 % of its own
              span (a re-decode, caveat #53); late finals: arrival - endTime > 10 s
  verify      acked frames missing / duplicates (0 acked lost = AC)
usage: w8-analyse.py <dir> <run> [...]"""
import collections, json, os, re, statistics as st, sys

root = sys.argv[1]

def load(run, name):
    p = os.path.join(root, run, name)
    if not os.path.exists(p): return None
    t = open(p, encoding='utf-8', errors='replace').read()
    return t[t.find('{'):t.rfind('}') + 1] if name.endswith('.json') else t

def spread(run):
    t = load(run, 'sampler.log') or ''
    per = collections.defaultdict(dict)                     # ts -> pod -> active
    for m in re.finditer(r'^W (\d+) stt:worker:stt-(\S+) active=(\d*)', t, re.M):
        per[int(m.group(1))][m.group(2)] = int(m.group(3) or 0)
    if not per: return None
    tot = {ts: sum(v.values()) for ts, v in per.items()}; peak = max(tot.values())
    steady = [ts for ts, v in tot.items() if v >= 0.9 * peak and peak > 0]
    pods = sorted({p for ts in steady for p in per[ts]})
    means = {p: st.mean(per[ts].get(p, 0) for ts in steady) for p in pods}
    avg = st.mean(means.values()) if means else 0
    dev = {p: (m / avg - 1) * 100 if avg else 0 for p, m in means.items()}
    return peak, means, dev

def consumers(run):
    t = load(run, 'sampler.log') or ''
    active2 = reg2 = samples = 0; streams_active2 = set()
    for line in t.splitlines():
        if not line.startswith('C '): continue
        parts = line.split(' ', 3); body = parts[3] if len(parts) > 3 else ''
        names = re.findall(r'name (\S+)', body); idles = [int(x) for x in re.findall(r'idle (\d+)', body)]
        samples += 1
        if len(names) >= 2: reg2 += 1
        if sum(1 for i in idles if i < 15000) >= 2: active2 += 1; streams_active2.add(parts[2])
    return samples, active2, reg2, len(streams_active2)

def finals(run):
    t = load(run, 'probe.json')
    if not t: return None
    ss = json.loads(t)['sessions']; dup = late = n = 0; dup_sessions = set(); lags = []
    for s in ss:
        seen = []
        for f in s.get('finals') or []:
            if f.get('endTime') is None: continue
            n += 1; a, b = f.get('startTime') or 0, f['endTime']; span = max(b - a, 1e-3)
            lag = f['atMs'] - b * 1000; lags.append(lag)
            if lag > 10_000: late += 1
            if any(min(b, y) - max(a, x) > 0.5 * span for x, y in seen): dup += 1; dup_sessions.add(s['sessionId'])
            seen.append((a, b))
    lags.sort(); q = lambda x: lags[min(len(lags) - 1, int(x * (len(lags) - 1) + .5))] if lags else None
    cnt = lambda v: len(v) if isinstance(v, list) else (v or 0)
    resumes = sum(cnt(s.get('resumes')) for s in ss); errs = sum(cnt(s.get('errors')) for s in ss)
    c1013 = sum(1 for s in ss for c in (s.get('closes') or []) if isinstance(c, dict) and c.get('code') == 1013)
    unfinished = sum(1 for s in ss if not s.get('finished'))
    # TASK-1184 edc119391 probe: raw wire re-sends (same seq) before the SDK's dedup, and same-seq finals that got through it
    raw_dup = sum(s.get('rawDupFinalSeq') or 0 for s in ss)
    sdk_seqdup = sum(len(f) - len({x.get('seq') for x in f}) for f in ((s.get('finals') or []) for s in ss))
    return dict(sessions=len(ss), finals=n, dup=dup, dup_sessions=len(dup_sessions), late=late, p50=q(.5), p95=q(.95),
                resumes=resumes, errors=errs, unfinished=unfinished, c1013=c1013, raw_dup=raw_dup, sdk_seqdup=sdk_seqdup)

def verify(run):
    t = load(run, 'verify.json')
    try: return json.loads(t)['total'] if t else None
    except Exception: return None

print('| run | STT pods: mean sessions (dev %) | consumers: samples / >=2 active (streams) / >=2 registered | finals / dup (sessions) / late / same-seq: wire, after SDK | EOU lag p50/p95 ms | resumes / errors / unfinished / 1013 closes | verify acked / missing / dup | STT log counts | events |')
print('|---|---|---|---|---|---|---|---|---|')
for run in sys.argv[2:]:
    sp = spread(run); cs = consumers(run); fi = finals(run) or {}; vf = verify(run) or {}
    spt = '-' if not sp else f"peak {sp[0]}: " + ', '.join(f"{p[-5:]} {m:.0f} ({sp[2][p]:+.0f} %)" for p, m in sp[1].items())
    lc = ' '.join(f"{n} {k[:22]}" for n, k in re.findall(r'^\s+(\d+) (.+)$', load(run, 'stt-logcounts.txt') or '', re.M) if n != '0')
    ev = ' '.join(re.findall(r'(kill-\d \S+ \S+ pod=\S+|stt-back-\d ready=\S+)', load(run, 'events.log') or ''))
    print(f"| {run} | {spt} | {cs[0]} / {cs[1]} ({cs[3]}) / {cs[2]} | {fi.get('finals','-')} / {fi.get('dup','-')} ({fi.get('dup_sessions','-')}) / {fi.get('late','-')} / {fi.get('raw_dup','-')}, {fi.get('sdk_seqdup','-')} | "
          f"{fi.get('p50','-')} / {fi.get('p95','-')} | {fi.get('resumes','-')} / {fi.get('errors','-')} / {fi.get('unfinished','-')} / {fi.get('c1013','-')} | "
          f"{vf.get('acked','-')} / {vf.get('acked_missing','-')} / {vf.get('duplicates','-')} | {lc or '-'} | {ev or '-'} |")
