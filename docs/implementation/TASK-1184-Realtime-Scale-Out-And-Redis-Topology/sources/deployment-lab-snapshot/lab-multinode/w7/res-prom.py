#!/usr/bin/env python3
"""TASK-1184 W7 (OD-W7-17): in-guest resource series for ONE experiment window, from the cluster's own Prometheus
(kube-prometheus-stack, namespace `monitoring`: node-exporter, cAdvisor, DCGM; 15 s scrape, 7 d retention).
Runs on lab-srv-1 as root (kubectl port-forward; not subject to NetworkPolicy). Read-only.
usage: res-prom.py <start-epoch> <end-epoch> [step-s=15]   → JSON on stdout:
  {"window": {...}, "series": {<metric>: [{"labels": {...}, "values": [[t, v], ...]}]}, "summary": [{metric, key, avg, p95, max, n}]}
A metric with no data in the window is listed with "captured": false (reported as NOT CAPTURED, never estimated)."""
import json, os, subprocess, sys, time, urllib.parse, urllib.request

os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
START, END = int(float(sys.argv[1])), int(float(sys.argv[2]))
STEP = int(sys.argv[3]) if len(sys.argv) > 3 else 15
PORT = 19092
NODE = 'label_replace(node_uname_info, "node", "$1", "nodename", "(.*)")'
DEV = 'device!~"dm-.*|loop.*|sr.*|nbd.*"'
NS = 'namespace=~"hope-v2|gpu-operator"'
POD = 'container!="",container!="POD"'
QUERIES = {
    # node (instance → node name through node_uname_info)
    'node_cpu_pct':        f'(100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{{mode="idle"}}[1m])))) * on (instance) group_left (node) {NODE}',
    'node_load1':          f'node_load1 * on (instance) group_left (node) {NODE}',
    'node_mem_used_bytes': f'(node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes) * on (instance) group_left (node) {NODE}',
    'node_mem_avail_bytes': f'node_memory_MemAvailable_bytes * on (instance) group_left (node) {NODE}',
    'node_psi_cpu_some':   f'rate(node_pressure_cpu_waiting_seconds_total[1m]) * on (instance) group_left (node) {NODE}',
    'node_psi_mem_some':   f'rate(node_pressure_memory_waiting_seconds_total[1m]) * on (instance) group_left (node) {NODE}',
    'node_psi_io_some':    f'rate(node_pressure_io_waiting_seconds_total[1m]) * on (instance) group_left (node) {NODE}',
    'disk_read_Bps':       f'rate(node_disk_read_bytes_total{{{DEV}}}[1m]) * on (instance) group_left (node) {NODE}',
    'disk_write_Bps':      f'rate(node_disk_written_bytes_total{{{DEV}}}[1m]) * on (instance) group_left (node) {NODE}',
    'disk_iops':           f'(rate(node_disk_reads_completed_total{{{DEV}}}[1m]) + rate(node_disk_writes_completed_total{{{DEV}}}[1m])) * on (instance) group_left (node) {NODE}',
    'disk_util_pct':       f'100 * rate(node_disk_io_time_seconds_total{{{DEV}}}[1m]) * on (instance) group_left (node) {NODE}',
    # pods under test (cAdvisor)
    'pod_cpu_cores':       f'sum by (namespace, pod, node) (rate(container_cpu_usage_seconds_total{{{NS},{POD}}}[1m]))',
    'pod_mem_ws_bytes':    f'sum by (namespace, pod, node) (container_memory_working_set_bytes{{{NS},{POD}}})',
    # GPUs (DCGM exporter on lab-gpu-1/2)
    'gpu_util_pct':        'DCGM_FI_DEV_GPU_UTIL',
    'gpu_fb_used_mib':     'DCGM_FI_DEV_FB_USED',
    'gpu_power_w':         'DCGM_FI_DEV_POWER_USAGE',
    'gpu_temp_c':          'DCGM_FI_DEV_GPU_TEMP',
}
KEEP = {'node', 'device', 'pod', 'namespace', 'hostname', 'gpu', 'modelName'}

pf = subprocess.Popen(['kubectl', '-n', 'monitoring', 'port-forward', 'svc/monitoring-kube-prometheus-prometheus', f'{PORT}:9090'],
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(40):
        try: urllib.request.urlopen(f'http://127.0.0.1:{PORT}/-/ready', timeout=1); break
        except Exception: time.sleep(0.5)
    out = {'window': {'start': START, 'end': END, 'step': STEP, 'source': 'monitoring/monitoring-kube-prometheus-prometheus'},
           'series': {}, 'summary': []}
    for name, q in QUERIES.items():
        p = urllib.parse.urlencode({'query': q, 'start': START, 'end': END, 'step': STEP})
        try:
            d = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/api/v1/query_range?{p}', timeout=120))['data']['result']
        except Exception as e:  # noqa: BLE001 - recorded, never estimated
            out['summary'].append({'metric': name, 'key': '-', 'captured': False, 'error': str(e)[:200]}); continue
        if not d:
            out['summary'].append({'metric': name, 'key': '-', 'captured': False}); continue
        rows = []
        for r in d:
            labels = {k: v for k, v in r['metric'].items() if k in KEEP}
            if not name.startswith('pod_'):  # node/disk/gpu series: the exporter pod is not the subject
                labels.pop('pod', None); labels.pop('namespace', None)
            if 'hostname' in labels:  # DCGM names the node `hostname`
                labels['node'] = labels.pop('hostname')
            vals = [[int(t), float(v)] for t, v in r['values'] if v not in ('NaN', '+Inf', '-Inf')]
            rows.append({'labels': labels, 'values': vals})
            xs = sorted(v for _, v in vals)
            if xs:
                key = '/'.join(labels.get(k, '') for k in ('node', 'Hostname', 'gpu', 'device', 'pod') if labels.get(k))
                out['summary'].append({'metric': name, 'key': key, 'captured': True, 'n': len(xs), 'avg': sum(xs) / len(xs),
                                       'p95': xs[min(len(xs) - 1, int(0.95 * (len(xs) - 1) + 0.5))], 'max': xs[-1]})
        out['series'][name] = rows
    json.dump(out, sys.stdout)
finally:
    pf.terminate()
