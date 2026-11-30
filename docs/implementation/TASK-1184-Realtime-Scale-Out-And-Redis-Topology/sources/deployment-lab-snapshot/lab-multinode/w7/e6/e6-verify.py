#!/usr/bin/env python3
"""TASK-1184 E-6 (AC-4) verifier, lab-srv-1: for each probe session, read the seqs present in stt:{id}:audio on the CURRENT
Sentinel primary (one EVAL per session, seqs only, no audio leaves Valkey) and compare with what the client was acked.
Needs STT's audio trim OFF (stt.streaming.audioTrimIntervalS=0) for the run. usage: e6-verify.py <probe.json> > verify.json
acked_missing (AC-4: must be 0) = seqs in 1..maxAck absent, split into _head (below the first stored seq: the pre-`ready`
drop, which a cumulative ack still covers; r3 podkill) and _interior (above it: the failover window); duplicates = seqs stored twice (resume replays); gaps = all missing."""
import json, os, subprocess, sys
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
probe = json.load(open(sys.argv[1]))
vp = None
for i in (0, 1, 2):  # any live Sentinel: after a qm stop one of them can be down
    try:
        r = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', f'hope-valkey-sentinel-{i}', '-c', 'sentinel', '--', 'sh', '-c',
            'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope'],
            capture_output=True, text=True, timeout=20).stdout.split()
        if r: vp = r[0].split('.')[0]; break
    except subprocess.TimeoutExpired: pass
assert vp, 'no Sentinel answered'
lua = "local r=redis.call('XRANGE',KEYS[1],'-','+') local o={} for _,e in ipairs(r) do local f=e[2] for j=1,#f,2 do if f[j]=='seq' then o[#o+1]=f[j+1] end end end return table.concat(o,',')"
ss = probe['sessions']
cmds = ''.join('EVAL "%s" 1 stt:{%s}:audio\n' % (lua, s['sessionId']) for s in ss)
res = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', '-i', vp, '-c', 'valkey', '--', 'sh', '-c', 'REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning'],
    input=cmds, capture_output=True, text=True, timeout=900).stdout.split('\n')
assert len(res) >= len(ss), (len(res), len(ss))
out = []; tot = dict(primary=vp, sessions=0, acked=0, acked_missing=0, acked_missing_head=0, acked_missing_interior=0, sessions_with_acked_missing_head=0, sessions_with_acked_missing_interior=0, sessions_with_acked_missing=0, duplicates=0, gaps=0, present=0, sent=0, empty_streams=0)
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
