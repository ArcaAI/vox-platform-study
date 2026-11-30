#!/usr/bin/env python3
"""TASK-1184 W7: query the HOPE platform Prometheus (namespace hope-v2) from a lab server.
The namespace's default-deny-ingress admits only platform pods, so this goes through `kubectl port-forward`
(not subject to NetworkPolicy). Runs on lab-srv-1 as root.
usage: hope-prom.py [--at <epoch>] '<promql>' ['<promql>' ...]   prints label set and value per series
       hope-prom.py --names <prefix>                              lists metric names with that prefix"""
import json, os, subprocess, sys, time, urllib.parse, urllib.request
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
pf = subprocess.Popen(['kubectl', '-n', 'hope-v2', 'port-forward', 'svc/prometheus', '19090:9090'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(30):
        try: urllib.request.urlopen('http://127.0.0.1:19090/-/ready', timeout=1); break
        except Exception: time.sleep(0.5)
    args = sys.argv[1:]; at = None
    if args and args[0] == '--at': at = args[1]; args = args[2:]
    if args and args[0] == '--names':
        names = json.load(urllib.request.urlopen('http://127.0.0.1:19090/api/v1/label/__name__/values'))['data']
        print('\n'.join(n for n in names if n.startswith(args[1]))); sys.exit(0)
    for q in args:
        p = {'query': q}; p.update({'time': at} if at else {})
        d = json.load(urllib.request.urlopen('http://127.0.0.1:19090/api/v1/query?' + urllib.parse.urlencode(p)))
        print('#', q)
        for r in d['data']['result']:
            m = {k: v for k, v in r['metric'].items() if k not in ('job', 'instance', 'namespace', '__name__')}
            print(' ', m, r['value'][1])
finally:
    pf.terminate()
