#!/usr/bin/env python3
"""TASK-1184 E-13: summarise E-13 run dirs (pve-node1 /root/e13/<run>). usage: e13-analyse.py <run-dir> ...
Per run: events (fault, switch / no-failover), verify TOTAL (verify-r2 / verify-manual preferred where the case's own verify ran
late or with the r1 verifier), probe (finished, resumes, closes by code, errors, unacked at end, start latency), metrics, error
counts, watch: cluster_state != ok windows per pod, node flag changes, api readiness codes, health codes."""
import json, os, re, sys, collections
def rd(d, f):
    p = os.path.join(d, f); return open(p, errors='replace').read() if os.path.exists(p) else ''
def pct(xs, p):
    if not xs: return float('nan')
    xs = sorted(xs); k = (len(xs) - 1) * p / 100; f = int(k); c = min(f + 1, len(xs) - 1); return xs[f] + (xs[c] - xs[f]) * (k - f)
for d in sys.argv[1:]:
    run = os.path.basename(d.rstrip('/')); ev = rd(d, 'events.log')
    T0 = int(re.search(r'T0=(\d+)', ev).group(1)) if 'T0=' in ev else None
    print(f'== {run}')
    for l in ev.splitlines():
        if re.search(r' (run=|victim |kill |switch-observed|no-failover|reshard-done|cluster-check|errors )', l) or l.startswith('errors'):
            m = re.match(r'(\d+\.\d+) (.*)', l)
            print('  ev', (f'+{float(m.group(1)) - T0:6.1f}s {m.group(2)}' if m and T0 else l)[:240])
    for f in ('verify-r2.json', 'verify-manual.json', 'verify.json'):
        t = re.search(r'TOTAL (\{.*\})', rd(d, f) + rd(d, f.replace('.json', '.err')))
        if t:
            v = json.loads(t.group(1)); print(f'  verify[{f}]', {k: v[k] for k in ('owners', 'sessions', 'acked', 'acked_missing', 'acked_missing_interior', 'duplicates', 'gaps', 'present', 'sent', 'empty_streams') if k in v}); break
    try: pj = json.load(open(os.path.join(d, 'probe.json')))
    except Exception: pj = None
    if pj:
        ss = pj['sessions']; cl = collections.Counter(str(c.get('code')) for s in ss for c in s.get('closes', []))
        st = [(s['opens'][0] - s['startedAt']) / 1000 for s in ss if s.get('opens')]
        print(f'  probe sessions={len(ss)} finished={sum(1 for s in ss if s.get("finished"))} resumes={sum(len(s.get("resumes", [])) for s in ss)} '
              f'closes={dict(cl)} errors={sum(len(s.get("errors", [])) for s in ss)} sent={sum(s.get("framesSent", 0) for s in ss)} '
              f'unacked_end={sum(max(0, s.get("framesSent", 0) - s.get("maxAck", 0)) for s in ss)} start p50/p95/max={pct(st,50):.2f}/{pct(st,95):.2f}/{max(st) if st else 0:.2f}s')
    print('  ' + rd(d, 'probe-tail.txt').strip().splitlines()[0] if rd(d, 'probe-tail.txt').strip() else '  probe-tail: not captured')
    for blk in rd(d, 'metrics.txt').split('# ')[1:]:
        q, *vals = blk.strip().splitlines(); print('  prom', q[:95], '|', ' '.join(v.strip() for v in vals)[:200])
    st = collections.defaultdict(list); flags = collections.defaultdict(list); rr = collections.Counter(); hh = collections.Counter()
    for l in rd(d, 'watch.txt').splitlines():
        p = l.split()
        if len(p) < 3: continue
        try: t = float(p[0]) - (T0 or 0)
        except ValueError: continue
        if re.fullmatch(r'C\d', p[1]):
            s = re.search(r'cluster_state:(\w+)', l); st[p[1]].append((t, (p[2] + '/' + s.group(1)) if s else 'NA'))
        elif p[1] == 'N' and len(p) >= 5: flags[p[3]].append((t, p[4]))
        elif p[1] == 'R' and len(p) >= 4: rr[p[3]] += 1
        elif p[1] == 'H': hh[p[2]] += 1
    for c, xs in sorted(st.items()):
        ch = [(round(t, 1), s) for i, (t, s) in enumerate(xs) if i == 0 or s != xs[i - 1][1]]
        if len(ch) > 1: print(f'  {c} role/cluster_state changes (s from T0) {ch[:12]}')
    for h, xs in sorted(flags.items()):
        ch = [(round(t, 1), s) for i, (t, s) in enumerate(xs) if i == 0 or s != xs[i - 1][1]]
        if len(ch) > 1: print(f'  node {h} flag changes {ch[:10]}')
    print(f'  api readiness codes {dict(rr)} health {dict(hh)}')
