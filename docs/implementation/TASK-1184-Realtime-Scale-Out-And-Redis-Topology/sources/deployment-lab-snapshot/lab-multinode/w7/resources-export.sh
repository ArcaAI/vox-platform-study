#!/bin/bash
# TASK-1184 W7 (OD-W7-17, owner 2026-11-21): CPU / memory / GPU / disk for ONE experiment window, to files.
# Every experiment calls this with its exact UTC start/end; the raw series go to the experiment's E-n-raw/resources/.
# Runs on pve-node1 as root. Read-only everywhere:
#   in-guest  = the cluster Prometheus (node-exporter, cAdvisor, DCGM) through w7/res-prom.py on lab-srv-1 (610);
#   hypervisor = Proxmox `rrddata` for every lab VM, the contention VMs (400 GitLab, 411 CI runner, 200 dev) and the host.
# rrd resolution follows its retention: 'hour' (60 s, last 1 h), 'day' (60 s, last 24 h), 'week' (30 min, last 7 d).
# Anything with no data in the window is written as NOT CAPTURED, never estimated.
# usage: resources-export.sh <out-dir> <start-epoch> <end-epoch> [step-s=15]
# Output: <out-dir>/{table.md (paste into the E-n report), summary.md (every series), summary.json, prom.json, rrd.json,
#         prom-<metric>.csv, rrd-<vm|host>.csv}
set -euo pipefail
OUT=$1; T0=${2%.*}; T1=${3%.*}; STEP=${4:-15}
mkdir -p "$OUT"
VMS="610 611 612 620 621 622 623 624 625 630 400 411 200"
# 1. in-guest series (compressed through the guest agent)
echo "python3 /root/res-prom.py $T0 $T1 $STEP | gzip -c | base64 -w0" | /root/gx.sh 610 900 2>/dev/null | grep -v '^\[exit' | base64 -d | gunzip > "$OUT/prom.json" \
  || echo '{"window":{},"series":{},"summary":[{"metric":"*","key":"-","captured":false,"error":"res-prom failed"}]}' > "$OUT/prom.json"
# 2. hypervisor series
AGE=$(( $(date +%s) - T0 )); TF=week; [ $AGE -le 86000 ] && TF=day; [ $AGE -le 3500 ] && TF=hour
{
  echo "{\"timeframe\":\"$TF\",\"start\":$T0,\"end\":$T1,\"vms\":{"
  first=1
  for v in $VMS; do
    name=$(qm config $v 2>/dev/null | awk '/^name:/{print $2}'); [ -n "$name" ] || continue
    [ $first = 1 ] || echo ","; first=0
    printf '"%s":{"name":"%s","points":' $v "$name"
    pvesh get /nodes/pve-node1/qemu/$v/rrddata --timeframe $TF --cf AVERAGE --output-format json 2>/dev/null || echo '[]'
    printf '}'
  done
  echo '},"host":'
  pvesh get /nodes/pve-node1/rrddata --timeframe $TF --cf AVERAGE --output-format json 2>/dev/null || echo '[]'
  echo '}'
} > "$OUT/rrd.json"
# 3. CSVs + summary tables
python3 - "$OUT" <<'PY'
import csv, json, os, sys
out = sys.argv[1]
prom = json.load(open(f'{out}/prom.json')); rrd = json.load(open(f'{out}/rrd.json'))
T0, T1 = rrd['start'], rrd['end']
for metric, rows in prom.get('series', {}).items():
    with open(f'{out}/prom-{metric}.csv', 'w', newline='') as f:
        w = csv.writer(f); w.writerow(['time', 'key', 'value'])
        for r in rows:
            key = '/'.join(r['labels'].get(k, '') for k in ('node', 'Hostname', 'gpu', 'device', 'namespace', 'pod') if r['labels'].get(k))
            for t, v in r['values']: w.writerow([t, key, v])
def stats(xs):
    xs = sorted(x for x in xs if x is not None)
    if not xs: return None
    return {'n': len(xs), 'avg': sum(xs) / len(xs), 'p95': xs[min(len(xs) - 1, int(0.95 * (len(xs) - 1) + 0.5))], 'max': xs[-1]}
hv = []
FIELDS_VM = [('cpu_pct', lambda p: 100 * p['cpu'] if 'cpu' in p else None), ('mem_gib', lambda p: p.get('mem', 0) / 2**30 if 'mem' in p else None),
             ('disk_read_MBps', lambda p: p['diskread'] / 1e6 if 'diskread' in p else None), ('disk_write_MBps', lambda p: p['diskwrite'] / 1e6 if 'diskwrite' in p else None),
             ('net_in_MBps', lambda p: p['netin'] / 1e6 if 'netin' in p else None), ('net_out_MBps', lambda p: p['netout'] / 1e6 if 'netout' in p else None),
             ('psi_io_some', lambda p: p.get('pressureiosome')), ('psi_cpu_some', lambda p: p.get('pressurecpusome'))]
FIELDS_HOST = [('cpu_pct', lambda p: 100 * p['cpu'] if 'cpu' in p else None), ('iowait_pct', lambda p: 100 * p['iowait'] if 'iowait' in p else None),
               ('load', lambda p: float(p['loadavg']) if 'loadavg' in p else None), ('mem_used_gib', lambda p: p['memused'] / 2**30 if 'memused' in p else None),
               ('mem_avail_gib', lambda p: p['memavailable'] / 2**30 if 'memavailable' in p else None), ('psi_io_some', lambda p: p.get('pressureiosome'))]
def window(points):  # rrd points are bucket STARTS; keep buckets that overlap the window
    step = (points[1]['time'] - points[0]['time']) if len(points) > 1 else 60
    return [p for p in points if p['time'] + step > T0 and p['time'] <= T1]
for d in rrd['vms'].values(): d['points'] = window(d['points'])
rrd['host'] = window(rrd['host'])
json.dump(rrd, open(f'{out}/rrd.json', 'w'))  # keep only the window
for vm, d in list(rrd['vms'].items()) + [('host', {'name': 'pve-node1', 'points': rrd['host']})]:
    pts = d['points']; fields = FIELDS_HOST if vm == 'host' else FIELDS_VM  # already windowed above
    with open(f'{out}/rrd-{vm}.csv', 'w', newline='') as f:
        w = csv.writer(f); w.writerow(['time'] + [n for n, _ in fields])
        for p in pts: w.writerow([p['time']] + [fn(p) for _, fn in fields])
    for n, fn in fields:
        s = stats([fn(p) for p in pts])
        hv.append({'source': 'proxmox', 'vm': vm, 'name': d['name'], 'metric': n, 'captured': s is not None, **(s or {})})
summary = {'window': {'start': T0, 'end': T1, 'rrd_timeframe': rrd['timeframe'], 'prom_step': prom.get('window', {}).get('step')},
           'in_guest': prom.get('summary', []), 'hypervisor': hv}
json.dump(summary, open(f'{out}/summary.json', 'w'), indent=1)
fmt = lambda x: '-' if x is None else (f'{x:.3g}' if abs(x) < 1000 else f'{x:,.0f}')
L = [f"# Resources {T0}–{T1} (UTC epoch; rrd {rrd['timeframe']}, prom step {summary['window']['prom_step']} s)", '',
     '## In-guest (Prometheus): avg / p95 / max', '', '| metric | key | avg | p95 | max |', '|---|---|---|---|---|']
for s in sorted(prom.get('summary', []), key=lambda s: (s['metric'], s['key'])):
    if not s.get('captured'): L.append(f"| {s['metric']} | {s['key']} | NOT CAPTURED | | |"); continue
    if s['metric'].startswith('pod_') and s['max'] < (0.05 if 'cpu' in s['metric'] else 64 * 2**20): continue  # idle pods: in the CSV
    v = (lambda x: x / 2**30) if 'bytes' in s['metric'] else (lambda x: x)
    L.append(f"| {s['metric'].replace('_bytes', '_GiB')} | {s['key']} | {fmt(v(s['avg']))} | {fmt(v(s['p95']))} | {fmt(v(s['max']))} |")
L += ['', '## Hypervisor (Proxmox rrd): avg / p95 / max', '', '| VM | metric | avg | p95 | max |', '|---|---|---|---|---|']
for s in hv:
    L.append(f"| {s['vm']} {s['name']} | {s['metric']} | " + (' | '.join(fmt(s.get(k)) for k in ('avg', 'p95', 'max')) if s['captured'] else 'NOT CAPTURED | | ') + ' |')
open(f'{out}/summary.md', 'w').write('\n'.join(L) + '\n')
# compact table for the E-n report (OD-W7-17): per node, key pods, GPUs, per VM, host, top consumers
G = {}
for s in prom.get('summary', []):
    if s.get('captured'): G.setdefault(s['metric'], {})[s['key']] = s
def node_of(key): return key.split('/')[0]
nodes = sorted({node_of(k) for k in G.get('node_cpu_pct', {})})
def agg(metric, node, field, how=max):
    xs = [s[field] for k, s in G.get(metric, {}).items() if node_of(k) == node]
    return how(xs) if xs else None
T = ['## Resources (OD-W7-17)', '', '**Nodes** (Prometheus, 15 s)', '',
     '| node | CPU % avg / p95 / max | load1 max | mem used GiB max | PSI io p95 | busiest disk util % max | disk write MB/s max (sum) |', '|---|---|---|---|---|---|---|']
for n in nodes:
    c = G['node_cpu_pct'].get(n, {}); mu = agg('node_mem_used_bytes', n, 'max'); dw = agg('disk_write_Bps', n, 'max', sum)
    T.append(f"| {n} | {fmt(c.get('avg'))} / {fmt(c.get('p95'))} / {fmt(c.get('max'))} | {fmt(agg('node_load1', n, 'max'))} | {fmt(mu / 2**30 if mu else None)} | {fmt(agg('node_psi_io_some', n, 'p95'))} | {fmt(agg('disk_util_pct', n, 'max'))} | {fmt(dw / 1e6 if dw else None)} |")
KEY = ('hope-api', 'hope-stt', 'hope-redis', 'hope-valkey', 'hope-vllm', 'hope-lmstudio', 'hope-harness', 'hope-guardrail', 'hope-text', 'hope-nlp', 'hope-tts', 'hope-postgres', 'hope-silo', 'hope-minio')
T += ['', '**Key pods** (cAdvisor)', '', '| pod | node | CPU cores avg / p95 / max | working set GiB max |', '|---|---|---|---|']
for k, s in sorted(G.get('pod_cpu_cores', {}).items(), key=lambda kv: -kv[1]['p95']):
    pod = k.split('/')[-1]
    if not pod.startswith(KEY) and s['p95'] < 0.5: continue
    m = G.get('pod_mem_ws_bytes', {}).get(k, {})
    T.append(f"| {pod} | {node_of(k)} | {fmt(s['avg'])} / {fmt(s['p95'])} / {fmt(s['max'])} | {fmt(m.get('max', 0) / 2**30 if m else None)} |")
T += ['', '**GPUs** (DCGM)', '', '| GPU | util % avg / max | FB used MiB max | power W avg / max | temp °C max |', '|---|---|---|---|---|']
for k, s in sorted(G.get('gpu_util_pct', {}).items()):
    fb, pw, tc = (G.get(m, {}).get(k, {}) for m in ('gpu_fb_used_mib', 'gpu_power_w', 'gpu_temp_c'))
    T.append(f"| {k} | {fmt(s['avg'])} / {fmt(s['max'])} | {fmt(fb.get('max'))} | {fmt(pw.get('avg'))} / {fmt(pw.get('max'))} | {fmt(tc.get('max'))} |")
if 'gpu_util_pct' not in G: T.append('| - | NOT CAPTURED | | | |')
T += ['', f"**Hypervisor** (Proxmox rrd, {rrd['timeframe']} timeframe)", '', '| VM | CPU % avg / p95 / max | disk write MB/s p95 | disk read MB/s p95 | mem GiB max |', '|---|---|---|---|---|']
H = {}
for s in hv: H.setdefault(s['vm'], {})[s['metric']] = s
for vm, m in H.items():
    if vm == 'host': continue
    c = m.get('cpu_pct', {})
    if not c.get('captured'): T.append(f"| {vm} {m['cpu_pct']['name']} | NOT CAPTURED | | | |"); continue
    T.append(f"| {vm} {c['name']} | {fmt(c['avg'])} / {fmt(c['p95'])} / {fmt(c['max'])} | {fmt(m['disk_write_MBps'].get('p95'))} | {fmt(m['disk_read_MBps'].get('p95'))} | {fmt(m['mem_gib'].get('max'))} |")
h = H.get('host', {})
T += ['', '| host | CPU % avg / p95 / max | iowait % p95 | load max | mem avail GiB min |', '|---|---|---|---|---|',
      f"| pve-node1 | {fmt(h.get('cpu_pct', {}).get('avg'))} / {fmt(h.get('cpu_pct', {}).get('p95'))} / {fmt(h.get('cpu_pct', {}).get('max'))} | {fmt(h.get('iowait_pct', {}).get('p95'))} | {fmt(h.get('load', {}).get('max'))} | {fmt(min((p.get('memavailable', 0) / 2**30 for p in rrd['host']), default=None))} |"]
top_pod = max(G.get('pod_cpu_cores', {}).items(), key=lambda kv: kv[1]['p95'], default=None)
top_node = max(G.get('node_cpu_pct', {}).items(), key=lambda kv: kv[1]['p95'], default=None)
top_vm = max(((vm, m['cpu_pct']) for vm, m in H.items() if vm != 'host' and m.get('cpu_pct', {}).get('captured')), key=lambda x: x[1]['p95'], default=None)
T += ['', '**Top consumers** (input to the bottleneck call, not the call itself): ' + '; '.join(x for x in [
    f"pod {top_pod[0].split('/')[-1]} CPU p95 {fmt(top_pod[1]['p95'])} cores" if top_pod else '',
    f"node {top_node[0]} CPU p95 {fmt(top_node[1]['p95'])} %" if top_node else '',
    f"VM {top_vm[0]} {top_vm[1]['name']} CPU p95 {fmt(top_vm[1]['p95'])} %" if top_vm else ''] if x)]
open(f'{out}/table.md', 'w').write('\n'.join(T) + '\n')
print(f"resources: {len(prom.get('series', {}))} prom metrics, {sum(1 for s in hv if s['captured'])}/{len(hv)} rrd series captured, rrd {rrd['timeframe']} → {out}")
PY
