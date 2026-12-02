#!/usr/bin/env python3
"""TASK-1184 W7 E-1: per-hop table (AC-11) from e1-run.sh directories. usage: e1-summary.py <dir> <run> [...]"""
import json, os, re, statistics, sys

root = sys.argv[1]; runs = sys.argv[2:]

def read(run, name):
    p = os.path.join(root, run, name)
    if not os.path.exists(p): return ''
    t = open(p, encoding='utf-8', errors='replace').read()
    try: return t.encode('latin-1').decode('utf-8')
    except (UnicodeEncodeError, UnicodeDecodeError): return t

def prom(run):
    out, q = {}, None
    for line in read(run, 'prom.txt').splitlines():
        if line.startswith('# '): q = line[2:]; out[q] = []
        elif q and line.startswith('  {'):
            m = re.match(r"\s+(\{.*\})\s+(\S+)$", line)
            if m: out[q].append((eval(m.group(1)), float(m.group(2))))  # noqa: S307 - own file
    return out

def get(p, quant, metric, by=None):
    for q, rows in p.items():
        if q.startswith(f'histogram_quantile({quant},') and metric in q:
            return {l.get(by, ''): v for l, v in rows} if by else (rows[0][1] if rows else float('nan'))
    return {} if by else float('nan')

def series(p, prefix):
    for q, rows in p.items():
        if q.startswith(prefix): return {l.get('service', '').replace('hope-vllm-asr-', ''): v for l, v in rows}
    return {}

ms = lambda v: '-' if v != v else f'{v * 1000:.0f}'
hdr = ['N', 'started/lost', 'driver EOU→final p50/p95 ms', 'gateway commit p50/p95 ms', 'XADD p50/p95 ms', 'STT ingest lag p50/p95 ms',
       'STT decode p50/p95 ms', 'vLLM e2e p50/p95 ms (gpu0 | gpu1)', 'vLLM req (gpu0/gpu1)', 'running/waiting max (gpu0/gpu1)',
       'KV max %', 'gen tok/s', 'GPU util max %', 'STT CPU m med/max', 'truncation flags', 'etcd p99 ms']
print('| ' + ' | '.join(hdr) + ' |'); print('|' + '---|' * len(hdr))
for r in runs:
    p = prom(r)
    drv = next((l for l in read(r, 'driver.txt').splitlines() if re.match(r'\|\s*\d+\s*\|', l)), '')
    c = [x.strip() for x in drv.strip('|').split('|')] if drv else []
    e50, e95 = get(p, 0.5, 'vllm:e2e', 'service'), get(p, 0.95, 'vllm:e2e', 'service')
    g = lambda d, k: d.get(f'hope-vllm-asr-{k}', float('nan'))
    req, run_, wait, kv, tok = (series(p, s) for s in ('sum by (service) (increase(vllm:e2e', 'max by (service) (max_over_time(vllm:num_requests_running',
                                                       'max by (service) (max_over_time(vllm:num_requests_waiting', 'max by (service) (max_over_time(vllm:kv_cache',
                                                       'sum by (service) (rate(vllm:generation_tokens'))
    stt = [int(v) for l in read(r, 'cpu.txt').splitlines() for k, v in re.findall(r'(hope-stt-\S+?)=(\d+)m', l)]
    gpu = None
    sj = os.path.join(root, r, 'resources', 'summary.json')
    if os.path.exists(sj):
        gu = [x['max'] for x in json.load(open(sj))['in_guest'] if x.get('captured') and x['metric'] == 'gpu_util_pct']
        gpu = max(gu) if gu else None
    tr = re.search(r'truncation_suspected (\d+)', read(r, 'events.log'))
    et = re.search(r'wal fsync p99[^\n]*\n((?:\S+ \S+\n)+)', read(r, 'etcd.txt'))
    etv = '/'.join(f"{float(x.split()[1]) * 1000:.0f}" for x in et.group(1).strip().splitlines()) if et else '-'
    print('| ' + ' | '.join([
        r.split('-n')[-1], f'{c[1]}/{c[3]}' if len(c) > 3 else '-', c[7] if len(c) > 7 else '-',
        f"{ms(get(p, 0.5, 'commit_latency'))} / {ms(get(p, 0.95, 'commit_latency'))}",
        f"{ms(get(p, 0.5, 'xadd'))} / {ms(get(p, 0.95, 'xadd'))}",
        f"{ms(get(p, 0.5, 'clock_lag'))} / {ms(get(p, 0.95, 'clock_lag'))}",
        f"{ms(get(p, 0.5, 'inference_latency'))} / {ms(get(p, 0.95, 'inference_latency'))}",
        f"{ms(g(e50, 'gpu0'))}/{ms(g(e95, 'gpu0'))} | {ms(g(e50, 'gpu1'))}/{ms(g(e95, 'gpu1'))}",
        f"{req.get('gpu0', 0):.0f}/{req.get('gpu1', 0):.0f}", f"{run_.get('gpu0', 0):.0f}/{wait.get('gpu0', 0):.0f} | {run_.get('gpu1', 0):.0f}/{wait.get('gpu1', 0):.0f}",
        f"{100 * max(kv.values(), default=0):.0f}", f"{sum(tok.values()):.0f}", f'{gpu:.0f}' if gpu is not None else '-',
        f'{statistics.median(stt):.0f}/{max(stt)}' if stt else '-', tr.group(1) if tr else '-', etv]) + ' |')
