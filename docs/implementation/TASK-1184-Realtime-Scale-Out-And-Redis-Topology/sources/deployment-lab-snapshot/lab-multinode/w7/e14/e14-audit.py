#!/usr/bin/env python3
"""TASK-1184 E-14 (copy of E-17 e17-audit.py, queries the CNPG primary) audit check (lab-srv-1). For every 2xx create/delete in the driver output, count core."AuditLog" rows with
that resourceId and action. Pass: exactly 1 per 2xx op; 0 rows for an op is a LOST job, 2+ a DUPLICATED side effect.
usage: e17-audit.py <driver.jsonl> <report.txt>"""
import json, sys, subprocess, collections
P = subprocess.run(['kubectl', '-n', 'hope-v2', 'get', 'cluster.postgresql.cnpg.io', 'hope-pg', '-o', 'jsonpath={.status.currentPrimary}'], capture_output=True, text=True, env={'KUBECONFIG': '/etc/rancher/k3s/k3s.yaml', 'PATH': '/usr/local/bin:/usr/bin:/bin'}).stdout  # E-14: was hope-postgres-0
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
ok = [r for r in rows if r.get('id') and 200 <= r['status'] < 300]
ids = sorted({r['id'] for r in ok})
got = collections.Counter()
for i in range(0, len(ids), 500):
    arr = ','.join(f"'{x}'" for x in ids[i:i+500])
    sql = f'select "resourceId", action, count(*) from core."AuditLog" where "resourceId" in ({arr}) and "resourceType"=\'ConsultationContextSchema\' group by 1,2;'
    out = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', '-i', P, '-c', 'postgres', '--', 'psql', '-U', 'postgres', '-d', 'hope', '-XAt', '-F|', '-c', sql],
                         capture_output=True, text=True, env={'KUBECONFIG': '/etc/rancher/k3s/k3s.yaml', 'PATH': '/usr/local/bin:/usr/bin:/bin'}).stdout
    for l in out.splitlines():
        rid, act, n = l.split('|'); got[(rid, act)] += int(n)
res = collections.Counter(); bad = []
for r in ok:
    act = 'CREATE' if r['op'] == 'create' else 'DELETE'; n = got[(r['id'], act)]
    k = 'ok' if n == 1 else ('lost' if n == 0 else 'dup'); res[(r['op'], k)] += 1
    if k != 'ok': bad.append((r['op'], r['id'], r['slug'], r['t0'], n))
st = collections.Counter((r['op'], r['status']) for r in rows)
with open(sys.argv[2], 'w') as w:
    w.write(f'ops by (op,status): {dict(st)}\naudit by (op,result): {dict(res)}\n')
    for b in bad: w.write('BAD %s %s %s t0=%s rows=%s\n' % b)
print(open(sys.argv[2]).read()[:2000])
