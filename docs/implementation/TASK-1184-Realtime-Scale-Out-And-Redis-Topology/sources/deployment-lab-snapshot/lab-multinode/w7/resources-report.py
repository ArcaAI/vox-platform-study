#!/usr/bin/env python3
"""TASK-1184 W7 (OD-W7-17): one row per run from <resources-dir>/<run>/summary.json, for an E-n report.
usage: resources-report.py <resources-dir> <relative-link-prefix>   → a markdown section on stdout."""
import json, os, sys
root, link = sys.argv[1], sys.argv[2]
f = lambda x, n=3: '-' if x is None else (f'{x:.{n}g}')
print('| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |')
print('|---|---|---|---|---|---|---|---|---|---|')
for run in sorted(os.listdir(root)):
    p = os.path.join(root, run, 'summary.json')
    if not os.path.exists(p): continue
    s = json.load(open(p)); ig = [x for x in s['in_guest'] if x.get('captured')]; hv = s['hypervisor']
    node = max((x for x in ig if x['metric'] == 'node_cpu_pct'), key=lambda x: x['p95'], default=None)
    pod = max((x for x in ig if x['metric'] == 'pod_cpu_cores'), key=lambda x: x['p95'], default=None)
    disk = max((x['max'] for x in ig if x['metric'] == 'disk_util_pct' and x['key'].startswith('lab-cpu-2/')), default=None)
    gpu = max((x['max'] for x in ig if x['metric'] == 'gpu_util_pct'), default=None)
    H = {(x['vm'], x['metric']): x for x in hv}
    hc, hio, ci = H.get(('host', 'cpu_pct'), {}), H.get(('host', 'iowait_pct'), {}), H.get(('411', 'cpu_pct'), {})
    miss = sorted({x['metric'] for x in s['in_guest'] if not x.get('captured')} | {f"vm{x['vm']}" for x in hv if not x['captured'] and x['metric'] == 'cpu_pct'})
    print(f"| {run} | {node['key'] + ' ' + f(node['p95']) + ' (' + f(node['max']) + ')' if node else '-'} | "
          f"{(pod['key'].split('/')[-1] + ' ' + f(pod['p95'])) if pod else '-'} | {f(disk)} | {f(gpu)} | "
          f"{f(hc.get('p95'))} / {f(hio.get('p95'))} | {f(ci.get('p95'))} | {s['window']['rrd_timeframe']} | {', '.join(miss) or '-'} | [table]({link}/{run}/table.md) |")
