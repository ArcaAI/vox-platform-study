#!/usr/bin/env python3
"""TASK-1184 E-12: summarise one or more E-12 run directories (pve-node1 /root/e12/<run>, copied locally).
usage: e12-analyse.py <run-dir> [...]   prints one block per run.
Inputs per run: events.log, dsync.txt, metrics.txt, verify.json|verify.err, probe.json, watch.txt, k8s.txt, valkey-latency.txt,
valkey.log, sentinel.log. Windows: pre = [TI-40, TI), during = [TI, TE), post = [TE, TE+40)."""
import json, re, statistics, sys, os

def pct(xs, p):
    if not xs: return float('nan')
    xs = sorted(xs); k = (len(xs) - 1) * p / 100; f = int(k); c = min(f + 1, len(xs) - 1)
    return xs[f] + (xs[c] - xs[f]) * (k - f)

def rd(d, f):
    p = os.path.join(d, f)
    return open(p, errors='replace').read() if os.path.exists(p) else ''

for d in sys.argv[1:]:
    run = os.path.basename(d.rstrip('/'))
    ev = rd(d, 'events.log')
    m = re.search(r'TI=(\d+) TE=(\d+) T0=(\d+) T1=(\d+)', ev)
    if not m: print(f'== {run}: no TI/TE (incomplete)'); continue
    TI, TE, T0, T1 = map(int, m.groups())
    hdr = re.search(r'run=\S+ target=(\S+) wiops=(\S+)', ev)
    print(f'== {run} target={hdr.group(1)} wiops={hdr.group(2)} inject {TI-T0:+d}s..{TE-T0:+d}s ({TE-TI}s)')
    for line in ev.splitlines():
        if re.search(r' (target |primary-before|switch|cluster-check|ERROR)', line): print('  ev', line[:260])
    # dsync (us per 4 KiB O_DSYNC write, includes dd fork)
    for line in rd(d, 'dsync.txt').splitlines():
        parts = line.split()
        if len(parts) < 4: continue
        ph, t, who = parts[0], parts[1], parts[2]; v = [int(x) / 1000 for x in parts[3:] if x.isdigit()]
        if v: print(f'  dsync {ph:<14} {who:<14} n={len(v)} p50={pct(v,50):.1f} p90={pct(v,90):.1f} max={max(v):.1f} ms')
    # metrics windows
    met = rd(d, 'metrics.txt')
    for w in ('pre', 'during', 'post'):
        lines = [l[len(w) + 1:] for l in met.splitlines() if l.startswith(w + ' ')]
        vals = {}; cur = None
        for l in lines:
            if l.startswith('# '): cur = l[2:]; vals[cur] = []
            elif l.startswith('--- '): cur = l[4:]; vals[cur] = []
            elif cur is not None: vals[cur].append(l.strip())
        def g(key):
            for k, v in vals.items():
                if key in k: return ' '.join(v)[:160]
            return '-'
        def num(s):
            try: return float(s.split()[-1].strip('[]"'))
            except Exception: return float('nan')
        x50 = num(g('histogram_quantile(0.5, sum by (le) (rate(stt_gateway_audio_xadd'))
        x99 = num(g('histogram_quantile(0.99, sum by (le) (rate(stt_gateway_audio_xadd'))
        d99 = num(g('ack_durability_wait_seconds_bucket'))
        cnt = num(g('sum(increase(stt_gateway_audio_xadd_seconds_count'))
        b05 = num(g('le="0.05"')); b25 = num(g('le="0.25"')); b1 = num(g('le="1"'))
        sh = lambda b: (1 - b / cnt) * 100 if cnt and cnt == cnt and b == b else float('nan')
        unmet = g('ack_durability_unmet_total')
        print(f'  prom {w:<6} xadd p50={x50*1e3:.1f} p99={x99*1e3:.1f} ms | >50ms {sh(b05):.2f}% >250ms {sh(b25):.2f}% >1s {sh(b1):.2f}% | dur-wait p99={d99*1e3:.1f} ms | xadds={cnt:.0f} | unmet {unmet}')
        ef = g('wal fsync p99'); lc = g('leader changes'); ap = g('apiserver_request_duration'); hb = g('heartbeat_send_failures'); sa = g('slow_apply')
        print(f'         etcd wal p99 {ef} | leader-changes {lc} | apiserver write p99 {ap} | hb-fail {hb} | slow-apply {sa}')
    for l in met.splitlines():
        if l.startswith('run '): print('  ', l[:200])
    # verify
    vt = re.search(r'TOTAL (\{.*\})', rd(d, 'verify.json') + rd(d, 'verify.err'))
    if vt:
        v = json.loads(vt.group(1)); print('  verify', {k: v[k] for k in v if k in ('primary', 'sessions', 'acked', 'acked_missing', 'acked_missing_interior', 'duplicates', 'gaps', 'unacked_tail')})
    else: print('  verify: NOT FOUND')
    # probe
    try: pj = json.load(open(os.path.join(d, 'probe.json')))
    except Exception: pj = None
    if pj:
        ss = pj['sessions']; st = [s for s in ss if s.get('opens')]
        lat = lambda sel: [(s['opens'][0] - s['startedAt']) / 1000 for s in st if sel(s)]
        di = lat(lambda s: TI * 1000 <= s['startedAt'] < TE * 1000); ou = lat(lambda s: not (TI * 1000 <= s['startedAt'] < TE * 1000))
        print(f'  probe sessions={len(ss)} opened={len(st)} finished={sum(1 for s in ss if s.get("finished"))} errors={sum(len(s.get("errors", [])) for s in ss)} '
              f'closes={sum(len(s.get("closes", [])) for s in ss)} resumes={sum(len(s.get("resumes", [])) for s in ss)} '
              f'unacked_frames={sum(max(0, s.get("framesSent", 0) - s.get("maxAck", 0)) for s in ss)}')
        print(f'  start latency (create->ws open) s: during-inject n={len(di)} p50={pct(di,50):.2f} p95={pct(di,95):.2f} max={max(di) if di else float("nan"):.2f} | '
              f'outside n={len(ou)} p50={pct(ou,50):.2f} p95={pct(ou,95):.2f} max={max(ou) if ou else float("nan"):.2f}')
        errs = {}
        for s in ss:
            for e in s.get('errors', []) + s.get('closes', []):
                k = json.dumps(e)[:90]; errs[k] = errs.get(k, 0) + 1
        for k, n in sorted(errs.items(), key=lambda x: -x[1])[:6]: print(f'    {n} x {k}')
        # ack lag: last ack relative to inject window
    # watch: readiness, Sentinel views, Valkey roles
    rr = {}; prim = []; roles = {}
    for l in rd(d, 'watch.txt').splitlines():
        p = l.split()
        if len(p) < 3: continue
        try: t = float(p[0])
        except ValueError: continue
        ph = 'pre' if t < TI else ('during' if t < TE else 'post')
        if p[1] == 'R' and len(p) >= 4:
            rr.setdefault(ph, {}).setdefault(p[3], 0); rr[ph][p[3]] += 1
        elif p[1] == 'S0' and p[2] != 'NA': prim.append((t, p[2]))
        elif p[1] in ('V0', 'V1', 'V2'):
            r = re.search(r'role:(\w+)', l);
            if r: roles.setdefault(p[1], []).append((t, r.group(1)))
    print('  readiness codes by window', {k: v for k, v in rr.items()})
    ch = [(t, p) for i, (t, p) in enumerate(prim) if i == 0 or p != prim[i - 1][1]]
    print('  sentinel-0 primary changes', [(round(t - T0, 1), p) for t, p in ch])
    for v, xs in roles.items():
        c = [(round(t - T0, 1), r) for i, (t, r) in enumerate(xs) if i == 0 or r != xs[i - 1][1]]
        if len(c) > 1: print(f'  {v} role changes {c}')
    # k8s watcher
    rz = {'pre': [], 'during': [], 'post': []}; wr = {'pre': [], 'during': [], 'post': []}; wf = {'pre': 0, 'during': 0, 'post': 0}; rzf = dict(wf); ld = []
    for l in rd(d, 'k8s.txt').splitlines():
        p = l.split()
        if len(p) < 3: continue
        t = float(p[0]); ph = 'pre' if t < TI else ('during' if t < TE else 'post')
        if p[1] == 'RZ' and len(p) >= 4: rz[ph].append(int(p[3])); rzf[ph] += p[2] != 'ok'
        elif p[1] == 'WR' and len(p) >= 4: wr[ph].append(int(p[3])); wf[ph] += p[2] != '0'
        elif p[1] == 'LD': ld.append((round(t - T0), p[2] if len(p) > 2 else '?'))
    for ph in ('pre', 'during', 'post'):
        if rz[ph] or wr[ph]:
            print(f'  k8s {ph:<6} readyz n={len(rz[ph])} p50={pct(rz[ph],50):.0f} p99={pct(rz[ph],99):.0f} max={max(rz[ph], default=0)} ms fail={rzf[ph]} | '
                  f'cm create+delete n={len(wr[ph])} p50={pct(wr[ph],50):.0f} p99={pct(wr[ph],99):.0f} max={max(wr[ph], default=0)} ms fail={wf[ph]}')
    lc = [x for i, x in enumerate(ld) if i == 0 or x[1] != ld[i - 1][1]]
    if lc: print('  etcd leader (t, instance)', lc)
    # valkey latency monitor + logs
    vl = rd(d, 'valkey-latency.txt')
    for l in vl.splitlines(): print('  vlat', l[:400])
    lg = rd(d, 'valkey.log')
    for pat in ('fsync is taking too long', 'MASTER MODE', 'MASTER <-> REPLICA sync', 'Connection with master lost', 'Error'):
        n = sum(1 for l in lg.splitlines() if pat in l)
        if n: print(f'  valkey.log "{pat}": {n}')
    sl = rd(d, 'sentinel.log')
    for pat in ('+sdown', '+odown', '+switch-master', '+failover-state', '-sdown'):
        n = sum(1 for l in sl.splitlines() if pat in l)
        if n: print(f'  sentinel.log "{pat}": {n}')
