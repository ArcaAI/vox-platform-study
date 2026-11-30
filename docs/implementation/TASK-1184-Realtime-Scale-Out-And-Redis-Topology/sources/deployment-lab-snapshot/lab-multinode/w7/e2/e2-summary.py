#!/usr/bin/env python3
"""TASK-1184 W7 E-2: one table row per run from e2-run.sh output directories.
usage: e2-summary.py <dir-with-run-subdirs> [run ...]   (default: every subdir, in name order)"""
import json, os, re, statistics, sys

root = sys.argv[1]
runs = sys.argv[2:] or sorted(d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d)))


def read(run, name):
    p = os.path.join(root, run, name)
    if not os.path.exists(p): return ''
    t = open(p, encoding='utf-8', errors='replace').read()
    try: return t.encode('latin-1').decode('utf-8')  # gx.sh output can arrive double-encoded
    except (UnicodeEncodeError, UnicodeDecodeError): return t


def prom(run):
    """{query: [(labels-dict, value)]} from prom.txt."""
    out, q = {}, None
    for line in read(run, 'prom.txt').splitlines():
        if line.startswith('# '):
            q = line[2:]; out[q] = []
        elif q and line.startswith('  {'):
            m = re.match(r"\s+(\{.*\})\s+(\S+)$", line)
            if m:
                out[q].append((eval(m.group(1)), float(m.group(2))))  # noqa: S307 - our own file, dict literal
    return out


def one(p, needle, label=None):
    for q, rows in p.items():
        if needle in q and (label is None or f'by (le, {label})' in q or f'by ({label})' in q):
            return rows
    return []


def ms(v):
    return f'{v * 1000:.1f}' if v == v else 'NaN'


def driver_row(run):
    for line in read(run, 'driver.txt').splitlines():
        if re.match(r'\|\s*\d+\s*\|', line):
            return [c.strip() for c in line.strip('|').split('|')]
    return []


def cpu(run):
    api, red = [], []
    for line in read(run, 'cpu.txt').splitlines():
        for k, v in re.findall(r'(\S+?)=(\d+)m', line):
            (api if k.startswith('hope-api-') else red if k == 'hope-redis-0' else []).append(int(v))
    mem = re.findall(r'used_memory_human:([\d.]+)M', read(run, 'cpu.txt'))
    f = lambda xs: f'{statistics.median(xs)}/{max(xs)}' if xs else '-'
    return f(api), f(red), (max(float(x) for x in mem) if mem else None)


def etcd(run):
    t = read(run, 'etcd.txt'); m = re.search(r'wal fsync p99[^\n]*\n((?:\S+ \S+\n)+)', t)
    p99 = [float(x.split()[1]) * 1000 for x in m.group(1).strip().splitlines()] if m else []
    lc = re.search(r'leader changes[^\n]*\n((?:\S+ \S+\n?)+)', t)
    lcs = sum(float(x.split()[1]) for x in lc.group(1).strip().splitlines()) if lc else None
    return ('/'.join(f'{x:.1f}' for x in p99) or '-'), lcs


hdr = ['run', 'writers', 'N started/lost', 'close codes', 'XADD p50/p95/p99 ms', 'p99 per writer ms (min–max)', 'XADD/s',
       'durability wait p50/p99 ms, met/unmet', 'ingest dropped', 'EOU→final p50/p95 ms', 'api CPU m (med/max)',
       'redis CPU m (med/max)', 'redis mem peak MB', 'STT out-of-order', 'etcd fsync p99 ms', 'leader chg']
print('| ' + ' | '.join(hdr) + ' |'); print('|' + '---|' * len(hdr))
for r in runs:
    p = prom(r)
    q = lambda n: (one(p, f'histogram_quantile({n}, sum by (le) (rate(stt_gateway_audio_xadd') or [({}, float('nan'))])[0][1]
    pw = [v for _, v in one(p, 'histogram_quantile(0.99, sum by (le, writer) (rate(stt_gateway_audio_xadd')]
    cnt = sum(v for _, v in one(p, 'sum by (writer) (increase(stt_gateway_audio_xadd_seconds_count'))
    win = re.search(r'done window=(\d+)s', read(r, 'events.log')); win = int(win.group(1)) if win else 0
    dw = lambda n: (one(p, f'histogram_quantile({n}, sum by (le) (rate(stt_gateway_audio_ack_durability') or [({}, float('nan'))])[0][1]
    outc = {l.get('outcome'): v for l, v in one(p, 'sum by (outcome) (increase(stt_gateway_audio_ack_durability_wait')}
    unmet = sum(v for _, v in one(p, 'sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet'))
    drop = sum(v for _, v in one(p, 'sum(increase(stt_gateway_audio_ingest_dropped'))
    wc = one(p, 'max_over_time(stt_gateway_audio_writer_connections')
    writers = ','.join(f"{l.get('mode')}×{int(v)}" for l, v in wc) or '-'
    d = driver_row(r)
    started = f'{d[1]}/{d[3]}' if len(d) > 3 else '-'
    codes = d[5] if len(d) > 5 else '-'
    eou = d[7] if len(d) > 7 else '-'
    a, rc, mem = cpu(r)
    order = next((x.strip() for x in read(r, 'stt-order.txt').splitlines() if x.strip().isdigit()), '-')
    e, lc = etcd(r)
    print('| ' + ' | '.join([
        r, writers, started, codes, f'{ms(q(0.5))} / {ms(q(0.95))} / {ms(q(0.99))}',
        (f'{ms(min(pw))}–{ms(max(pw))}' if pw else '-'), (f'{cnt / win:.0f}' if win else '-'),
        f"{ms(dw(0.5))} / {ms(dw(0.99))}, {outc.get('met', 0):.0f}/{unmet:.0f}", f'{drop:.0f}', eou, a, rc,
        (f'{mem:.0f}' if mem else '-'), order, e, (f'{lc:.0f}' if lc is not None else '-')]) + ' |')
