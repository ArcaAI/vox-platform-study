#!/usr/bin/env python3
"""TASK-1184 E-18 node repeat (W8 E1 ack-stall close): per session, the SDK close codes (sdkCloses, probe e4-probe-e1),
time from the node stop (TK) to the 4504 close and to resume-ready, duplicate finals by seq, and distributions.
W8 E2 probe (e4-probe-e2): also connect attempts after the stop (opens), LOCAL closes by code (4408 CONNECT_TIMEOUT,
4504 ACK_STALL; a failed resume attempt emits no SDK close), upgrades that failed before open (openErrors), SDK errors.
usage: e18n_an.py <probe.json> <TK epoch s>"""
import json, sys, statistics as st
d = json.load(open(sys.argv[1])); TK = float(sys.argv[2]) * 1000
def q(v, p):
    v = sorted(v); return v[min(len(v) - 1, int(round(p * (len(v) - 1))))] if v else None
rows, close_d, ready_d, other = [], [], [], {}
dup_total = 0
local_codes, opens_after, openerr_after, sdk_errors = {}, [], 0, 0
for s in d['sessions']:
    sc = [c for c in (s.get('sdkCloses') or []) if c['t'] >= TK - 1000]
    c4504 = [c for c in sc if c.get('code') == 4504]
    for c in sc:
        if c.get('code') != 4504: other[c.get('code')] = other.get(c.get('code'), 0) + 1
    res = [r for r in s.get('resumes', []) if r >= TK]
    seqs = [f['seq'] for f in s.get('finals', [])]
    dup = len(seqs) - len(set(seqs)); dup_total += dup
    lc = [c for c in (s.get('localCloses') or []) if c['t'] >= TK - 1000]
    for c in lc: local_codes[c.get('code')] = local_codes.get(c.get('code'), 0) + 1
    op = [t for t in (s.get('opens') or []) if t >= TK]; opens_after.append(len(op))
    oe = [t for t in (s.get('openErrors') or []) if t >= TK]; openerr_after += len(oe)
    er = [e for e in s.get('errors', []) if e.split(' ')[0].isdigit() and int(e.split(' ')[0]) >= TK]; sdk_errors += len(er)
    cd = (c4504[0]['t'] - TK) / 1000 if c4504 else None
    rd = (res[0] - TK) / 1000 if res else None
    if cd is not None: close_d.append(cd)
    if rd is not None and cd is not None: ready_d.append(rd)
    rows.append((s['sessionId'], cd, c4504[0].get('resuming') if c4504 else None, rd, len(res), [c.get('code') for c in sc], dup, s.get('finished'), len(op), [c.get('code') for c in lc], len(oe), len(er)))
print('sessions', len(rows))
print('sessions with a 4504 close after the stop:', len(close_d), ' other close codes after the stop:', other or '{}')
print('sessions resumed (resume after the stop):', sum(1 for r in rows if r[4]), ' of which with 4504:', len(ready_d))
for name, v in (('stop -> 4504 close s', close_d), ('stop -> resume-ready s', ready_d), ('4504 close -> resume-ready s', [r[3] - r[1] for r in rows if r[1] is not None and r[3] is not None])):
    if v: print('%-30s n %2d  min %.1f  p50 %.1f  p95 %.1f  max %.1f  mean %.1f' % (name, len(v), min(v), q(v, .5), q(v, .95), max(v), st.mean(v)))
    else: print('%-30s n 0' % name)
print('duplicate finals (same seq twice in a session):', dup_total)
print('local closes after the stop by code:', local_codes or '{}', ' (4408 CONNECT_TIMEOUT, 4504 ACK_STALL)')
print('connect attempts after the stop: total %d, sessions with >1: %d, max per session %d; upgrades failed before open: %d; SDK errors: %d'
      % (sum(opens_after), sum(1 for n in opens_after if n > 1), max(opens_after or [0]), openerr_after, sdk_errors))
print('\nsession | stop->4504 s | resuming | stop->resume-ready s | resumes | SDK close codes | dup finals | finished | opens | local closes | open errors | SDK errors')
for r in sorted(rows, key=lambda r: (r[1] is None, r[1] or 0)):
    f = lambda x: '%.1f' % x if isinstance(x, float) else '-'
    print('%s | %s | %s | %s | %d | %s | %d | %s | %d | %s | %d | %d' % (r[0][:13], f(r[1]), r[2], f(r[3]), r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11]))
