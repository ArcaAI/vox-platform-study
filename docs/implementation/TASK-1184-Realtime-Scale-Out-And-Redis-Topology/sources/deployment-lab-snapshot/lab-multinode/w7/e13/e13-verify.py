#!/usr/bin/env python3
"""TASK-1184 E-13 (AC-4 on Cluster, F-E13-3) = e6-verify.py reading through the Valkey CLUSTER: `valkey-cli -c` in
hope-valkey-cluster-<n> (the first that answers PONG) follows MOVED/ASK to the slot owner, so each session's EVAL runs on the
primary that owns stt:{id}:audio now. REDISCLI_AUTH is already in the pod env (Secret hope-valkey-auth/default).
--- e6 header ---
TASK-1184 E-6 (AC-4) verifier, lab-srv-1: for each probe session, read the seqs present in stt:{id}:audio on the CURRENT
Sentinel primary (one EVAL per session, seqs only, no audio leaves Valkey) and compare with what the client was acked.
Needs STT's audio trim OFF (stt.streaming.audioTrimIntervalS=0) for the run. usage: e6-verify.py <probe.json> > verify.json
acked_missing (AC-4: must be 0) = seqs in 1..maxAck absent, split into _head (below the first stored seq: the pre-`ready`
drop, which a cumulative ack still covers; r3 podkill) and _interior (above it: the failover window); duplicates = seqs stored twice (resume replays); gaps = all missing."""
import json, os, subprocess, sys
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
probe = json.load(open(sys.argv[1]))
# r7 D-13 (2026-11-29): the view is the first pod whose CLUSTER NODES gives every slot a live (non-fail) master. A pod that only
# answers PONG can be the isolated old primary of a partition, whose map has a range with no live owner (r7 early pass).
def full_map(pod):
    try:
        out = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', pod, '-c', 'valkey', '--', 'sh', '-c', 'valkey-cli --no-auth-warning cluster nodes'],
            capture_output=True, text=True, timeout=20).stdout.splitlines()
    except subprocess.TimeoutExpired: return None
    cov = [False] * 16384
    for l in out:
        f = l.split()
        if len(f) < 9 or 'master' not in f[2] or 'fail' in f[2]: continue
        for r in f[8:]:
            if r.startswith('['): continue
            a, _, b = r.partition('-'); b = b or a
            for k in range(int(a), int(b) + 1): cov[k] = True
    return out if all(cov) else None
vp = None; nodes = None
for i in range(9):  # any live cluster node with a full map (r9: 9 pods): after a kill one of them can be down or isolated
    nodes = full_map(f'hope-valkey-cluster-{i}')
    if nodes: vp = f'hope-valkey-cluster-{i}'; break
assert vp, 'no cluster node has a full live slot map'
lua = "local r=redis.call('XRANGE',KEYS[1],'-','+') local o={} for _,e in ipairs(r) do local f=e[2] for j=1,#f,2 do if f[j]=='seq' then o[#o+1]=f[j+1] end end end return table.concat(o,',')"
ss = probe['sessions']
# r2 (2026-11-27, after e13-1-none): `valkey-cli -c` in PIPED mode returned empty for ~40 % of sessions (keys owned by another
# primary), so each key's slot is computed here (CRC16 of the {hashtag}) and its EVAL goes straight to the owning primary
# (`valkey-cli -h <announced hostname>` from inside vp), grouped per owner, results put back in probe order.
def crc16(b):
    c = 0
    for x in b:
        c ^= x << 8
        for _ in range(8): c = ((c << 1) ^ 0x1021) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    return c
owner = [None] * 16384
for l in nodes:
    f = l.split()
    if len(f) < 9 or 'master' not in f[2] or 'fail' in f[2]: continue
    host = f[1].split(',')[1] if ',' in f[1] else f[1].split(':')[0]
    for r in f[8:]:
        if r.startswith('['): continue
        a, _, b = r.partition('-'); b = b or a
        for k in range(int(a), int(b) + 1): owner[k] = host
ss = probe['sessions']; res = [''] * len(ss); groups = {}
for i, s in enumerate(ss):
    groups.setdefault(owner[crc16(s['sessionId'].encode()) % 16384], []).append(i)
tot_owner = {}
for host, idx in groups.items():
    assert host, 'a slot has no live owner'
    cmds = ''.join('EVAL "%s" 1 stt:{%s}:audio\n' % (lua, ss[i]['sessionId']) for i in idx)
    lines = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', '-i', vp, '-c', 'valkey', '--', 'sh', '-c', 'valkey-cli -h %s --no-auth-warning' % host],
        input=cmds, capture_output=True, text=True, timeout=900).stdout.split('\n')
    assert len(lines) >= len(idx), (host, len(lines), len(idx))
    bad = [l for l in lines[:len(idx)] if l.startswith(('MOVED', 'ASK', 'ERR', 'CLUSTERDOWN', 'TRYAGAIN'))]
    assert not bad, (host, bad[:3])
    for i, l in zip(idx, lines): res[i] = l
    tot_owner[host.split('.')[0]] = len(idx)
out = []; tot = dict(via=vp, owners=tot_owner, sessions=0, acked=0, acked_missing=0, acked_missing_head=0, acked_missing_interior=0, sessions_with_acked_missing_head=0, sessions_with_acked_missing_interior=0, sessions_with_acked_missing=0, duplicates=0, gaps=0, present=0, sent=0, empty_streams=0)
for s, line in zip(ss, res):
    seqs = [int(x) for x in line.strip().split(',') if x.isdigit()]; present = set(seqs); mx = s['maxAck']
    am = [x for x in range(1, mx + 1) if x not in present]
    fp = min(present) if present else mx + 1; amh = [x for x in am if x < fp]; ami = [x for x in am if x >= fp]
    top = max([s['framesSent']] + list(present or [0])); gaps = [x for x in range(1, top + 1) if x not in present]
    out.append(dict(sessionId=s['sessionId'], framesSent=s['framesSent'], maxAck=mx, present=len(present), duplicates=len(seqs) - len(present),
        acked_missing=len(am), acked_missing_head=len(amh), acked_missing_interior=len(ami), acked_missing_interior_sample=ami[:20], first_present=fp if present else None, acked_missing_sample=am[:10], gaps=len(gaps), gap_sample=gaps[:10], resumes=len(s['resumes']),
        closes=[c.get('code') for c in s['closes']], finished=s['finished'], errors=len(s['errors'])))
    for k, v in (('sessions', 1), ('acked', mx), ('acked_missing', len(am)), ('acked_missing_head', len(amh)), ('acked_missing_interior', len(ami)), ('sessions_with_acked_missing_head', int(bool(amh))), ('sessions_with_acked_missing_interior', int(bool(ami))), ('sessions_with_acked_missing', int(bool(am))), ('duplicates', len(seqs) - len(present)),
                 ('gaps', len(gaps)), ('present', len(present)), ('sent', s['framesSent']), ('empty_streams', int(not present))):
        tot[k] += v
json.dump(dict(total=tot, sessions=out), sys.stdout, indent=1)
print('\nTOTAL', json.dumps(tot), file=sys.stderr)
