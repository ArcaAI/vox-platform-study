#!/usr/bin/env python3
"""TASK-1184 E-14 RPO check (lab-srv-1): probe log lines in [t0, t1] vs rows in e14_probe.w on the current primary.
committed = attempts logged ok (COMMIT acked); lost = committed but absent (RPO violation, must be 0);
in_doubt_present = logged fail but present (commit applied, ack lost: allowed); usage: e14-rpo.py <probe.log> <t0> <t1>"""
import json, subprocess, sys, os
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
log, t0, t1 = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
ok, fail, srv = {}, {}, {}
for l in open(log):
    p = l.split()
    if len(p) < 3 or not p[0][0].isdigit(): continue
    t, s, st = float(p[0]), int(p[1]), p[2]
    if not (t0 <= t <= t1): continue
    (ok if st == 'ok' else fail)[s] = t
    if st == 'ok' and len(p) > 3: srv[s] = p[3]
P = subprocess.run(['kubectl', '-n', 'hope-v2', 'get', 'cluster.postgresql.cnpg.io', 'hope-pg', '-o', 'jsonpath={.status.currentPrimary}'], capture_output=True, text=True).stdout
lo = min(list(ok) + list(fail) or [0]); hi = max(list(ok) + list(fail) or [0])
out = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', P, '-c', 'postgres', '--', 'psql', '-X', '-qAt', '-d', 'e14_probe', '-c', f'select seq from w where seq between {lo} and {hi}'], capture_output=True, text=True).stdout
present = {int(x) for x in out.split()}
lost = sorted(s for s in ok if s not in present); indoubt = sorted(s for s in fail if s in present)
fts = sorted(fail.values()); servers = []
oks = sorted(ok.values()); gaps = sorted(((b - a, a, b) for a, b in zip(oks, oks[1:])), reverse=True)[:3]
for s in sorted(srv):
    if not servers or servers[-1][1] != srv[s]: servers.append((round(ok[s], 2), srv[s], s))
r = dict(primary=P, window=[t0, t1], attempts=len(ok) + len(fail), committed=len(ok), failed=len(fail), present_in_range=len(present),
         lost_committed=len(lost), lost_sample=lost[:20], in_doubt_present=len(indoubt), in_doubt_sample=indoubt[:10],
         first_fail=fts[0] if fts else None, last_fail=fts[-1] if fts else None, longest_commit_gaps=[dict(gap_s=round(g, 2), from_t=round(a, 2), to_t=round(b, 2)) for g, a, b in gaps],
         server_changes=servers)
print(json.dumps(r))
