#!/bin/bash
# TASK-1184 E-2d (owner "Flush test keys, rerun B-400 + C"; deletion confirmed by the user in the L-LAB session): remove the
# Valkey keys of CLOSED synthetic test sessions created in a window, on the Sentinel-resolved primary. A session qualifies only if
# its stt:{id}:session hash says status=closed, closed_at set, consultation_id empty, created_at inside one of the windows.
# Only that session's per-session keys go: stt:{id}:*, stt:wo:{id}:epoch, stream-session-*:{id}. BullMQ, settings, auth,
# consultation, workflow and every non-qualifying session's keys stay. Prints counts and bytes by pattern; deletes only with --delete.
# usage (lab-srv-1): e2d-keyclean.sh <start-epoch>-<end-epoch>[,<start>-<end>...] [--delete]
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; umask 077; WIN=$1; DEL=${2:-}
VP=$(kubectl -n $N exec hope-valkey-sentinel-0 -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL get-master-addr-by-name hope' </dev/null | head -1 | cut -d. -f1)
V() { kubectl -n $N exec -i $VP -c valkey -- sh -c 'REDISCLI_AUTH=$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning '"$*"; }
D=$(mktemp -d /root/e2d/kc.XXXX); cd $D
V --scan --count 1000 < /dev/null > i.k
grep -oE '^stt:\{[0-9a-f-]{36}\}:session$' i.k | sed -E 's/^stt:\{(.*)\}:session$/\1/' | sort -u > s.ids
awk '{printf "HMGET \"stt:{%s}:session\" status closed_at created_at consultation_id\n",$0}' s.ids | V > s.raw
WIN="$WIN" python3 - <<'PY'
import datetime,os,re
W=[tuple(float(x) for x in w.split('-')) for w in os.environ['WIN'].split(',')]
ids=[l.strip() for l in open('s.ids')]; raw=[l.rstrip('\n') for l in open('s.raw')]; assert len(raw)==4*len(ids)
def ts(v):
    try: d=datetime.datetime.fromisoformat(v.replace('Z','+00:00')); return (d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)).timestamp()
    except Exception: return None
test=set(); skip=0
for i,s in enumerate(ids):
    st,cl,cr,co=raw[4*i:4*i+4]; t=ts(cr)
    if t and any(a<=t<=b for a,b in W):
        if st=='closed' and cl and not co: test.add(s)
        else: skip+=1
keys=[k for k in (l.rstrip('\n') for l in open('i.k')) if (m:=re.search(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',k)) and m.group(0) in test and (k.startswith('stt:{') or k.startswith('stt:wo:{') or k.startswith('stream-session-'))]
open('t.keys','w').write('\n'.join(keys)+('\n' if keys else ''))
print('sessions in window: qualifying %d, not closed / consultation-bound (kept) %d; keys %d' % (len(test), skip, len(keys)))
PY
awk '{gsub(/"/,"\\\""); printf "MEMORY USAGE \"%s\" SAMPLES 0\n",$0}' t.keys | V > t.m
paste t.keys t.m | awk -F'\t' '{p=$1; gsub(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,"<id>",p); n[p]++; b[p]+=$2; tb+=$2} END{for(p in n) printf "   %6d %8.2f MB %s\n", n[p], b[p]/1e6, p; printf "   total %.1f MB\n", tb/1e6}' | sort -k2 -rn
if [ "$DEL" = --delete ] && [ -s t.keys ]; then
  awk '{gsub(/"/,"\\\""); printf "UNLINK \"%s\"\n",$0}' t.keys | V | awk '{s+=$1} END{print "   unlinked", s+0}'
fi
echo "   primary $VP used_memory $(V info memory < /dev/null | tr -d '\r' | awk -F: '/^used_memory_human/{print $2}') dbsize $(V dbsize < /dev/null)"
cd /; rm -rf $D
