#!/usr/bin/env python3
"""TASK-1184 W8 E3 (E-18 node repeat): range-query the HOPE platform Prometheus (namespace hope-v2) and save the raw
series as JSON, one entry per query. Same port-forward as hope-prom.py (default-deny NetworkPolicy). Runs on lab-srv-1.
usage: hope-prom-range.py <start epoch> <end epoch> <step s> <out.json> '<promql>' ['<promql>' ...]"""
import json, os, subprocess, sys, time, urllib.parse, urllib.request
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
start, end, step, out, qs = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:]
pf = subprocess.Popen(['kubectl', '-n', 'hope-v2', 'port-forward', 'svc/prometheus', '19091:9090'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(30):
        try: urllib.request.urlopen('http://127.0.0.1:19091/-/ready', timeout=1); break
        except Exception: time.sleep(0.5)
    res = []
    for q in qs:
        u = 'http://127.0.0.1:19091/api/v1/query_range?' + urllib.parse.urlencode({'query': q, 'start': start, 'end': end, 'step': step})
        try: d = json.load(urllib.request.urlopen(u, timeout=60)); r = d.get('data', {}).get('result', []); err = d.get('error')
        except Exception as e: r, err = [], str(e)
        res.append({'query': q, 'series': r, 'error': err})
        print('%3d series  %s%s' % (len(r), q[:110], ('  ERROR ' + err) if err else ''))
    json.dump({'start': float(start), 'end': float(end), 'step': float(step), 'results': res}, open(out, 'w'))
finally:
    pf.terminate()
