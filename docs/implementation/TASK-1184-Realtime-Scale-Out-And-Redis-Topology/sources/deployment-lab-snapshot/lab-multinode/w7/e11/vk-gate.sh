#!/bin/bash
# E-11 Valkey gate v2 (owner-approved fix after window 2): ONE key list scanned once on the source; only keys that must
# survive the window are compared (PTTL -1 or > MIN_TTL_MS, default 300000); short-TTL keys are counted, not compared.
# For that list: TYPE + length + TTL flag on the source and on the target, sha256 of each; plus the count of long-lived
# keys present only on the target (must be 0 after the pre-copy FLUSHALL). Prints GATE-OK or GATE-FAIL as the last line.
# usage: vk-gate.sh <target host>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl -n hope-v2 exec -i hope-redis-0 -c redis -- env TH=$1 MT=${MIN_TTL_MS:-300000} sh -s <<'IN'
export REDISCLI_AUTH="$REDIS_PASSWORD"; C="redis-cli --no-auth-warning"; cd /tmp
q() { awk '{gsub(/"/,"\\\""); printf "%s \"%s\"\n",c,$0}' c="$1"; }
$C --scan --count 1000 | sort > g.k
q PTTL < g.k | $C > g.p
paste g.k g.p | awk -F'\t' -v mt=$MT '$2==-1 || $2>mt {print $1}' > g.l
short=$(paste g.k g.p | awk -F'\t' -v mt=$MT '$2>=0 && $2<=mt' | wc -l); gone=$(awk '$1==-2' g.p | wc -l)
fp() { # $1 = host
  q TYPE < g.l | $C -h $1 > g.t
  paste g.l g.t | awk -F'\t' '{k=$1; gsub(/"/,"\\\"",k); c=($2=="string")?"STRLEN":($2=="list")?"LLEN":($2=="set")?"SCARD":($2=="zset")?"ZCARD":($2=="hash")?"HLEN":($2=="stream")?"XLEN":"EXISTS"; printf "%s \"%s\"\n",c,k}' | $C -h $1 > g.n
  q PTTL < g.l | $C -h $1 | awk '{print ($1+0>0)?1:0}' > g.x
  paste g.l g.t g.n g.x > g.$2
  awk -F'\t' '{n[$2]++; s[$2]+=$3; t+=$4} END{for(k in n) printf "%s n=%d len=%d; ",k,n[k],s[k]; printf "with-ttl %d",t}' g.$2; echo " sha $(sha256sum g.$2 | cut -c1-16)"; }
echo "source keys $(wc -l < g.k): compared $(wc -l < g.l), short-TTL skipped $short, expired during scan $gone"
echo "S: $(fp 127.0.0.1 S)"; echo "T: $(fp $TH T)"
$C -h $TH --scan --count 1000 | sort > g.tk; extra=$(comm -13 g.k g.tk > g.e; q PTTL < g.e | $C -h $TH | awk -v mt=$MT '$1==-1 || $1>mt' | wc -l)
echo "long-lived keys only on target: $extra (target-only total $(wc -l < g.e))"
diff g.S g.T | head -6 | cut -f1-2 | sed 's/^\([<>]\) \([^:]*:[^:]*\).*\t/\1 \2… /'
if cmp -s g.S g.T && [ "$extra" = 0 ]; then echo GATE-OK; else echo GATE-FAIL; fi
rm -f g.*
IN
