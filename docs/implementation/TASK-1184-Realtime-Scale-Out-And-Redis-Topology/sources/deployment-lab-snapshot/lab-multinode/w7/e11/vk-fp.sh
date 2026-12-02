#!/bin/bash
# E-11 Valkey fingerprint: per key type + length (STRLEN/LLEN/SCARD/ZCARD/HLEN/XLEN) + TTL flag; per-type counts and a
# sha256 of the sorted list. Runs inside the pod; the password comes from the pod's own env into REDISCLI_AUTH.
# usage: vk-fp.sh <pod> <container> <password env var> [target host: read that server from this pod]
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl -n hope-v2 exec -i $1 -c $2 -- env PV=$3 TH=${4:-127.0.0.1} sh -s <<'IN'
export REDISCLI_AUTH="$(printenv $PV)"; C="valkey-cli --no-auth-warning"; command -v valkey-cli >/dev/null || C="redis-cli --no-auth-warning"; C="$C -h $TH"
cd /tmp; $C --scan --count 1000 | sort > fp.k
awk '{gsub(/"/,"\\\""); printf "TYPE \"%s\"\n",$0}' fp.k | $C > fp.t
awk '{gsub(/"/,"\\\""); printf "PTTL \"%s\"\n",$0}' fp.k | $C > fp.p
paste fp.k fp.t | awk -F'\t' '{k=$1; gsub(/"/,"\\\"",k); c=($2=="string")?"STRLEN":($2=="list")?"LLEN":($2=="set")?"SCARD":($2=="zset")?"ZCARD":($2=="hash")?"HLEN":($2=="stream")?"XLEN":"EXISTS"; printf "%s \"%s\"\n",c,k}' | $C > fp.l
paste fp.k fp.t fp.l fp.p | awk -F'\t' '{print $1"\t"$2"\t"$3"\t"(($4+0)>0?1:0)}' > fp.all
echo "keys $(wc -l < fp.k) dbsize $($C dbsize)"
awk -F'\t' '{n[$2]++; s[$2]+=$3; t+=$4} END{for(k in n) printf "  %s n=%d len=%d\n",k,n[k],s[k]; printf "  with-ttl %d\n",t}' fp.all | sort
echo "sha $(sha256sum fp.all | cut -c1-16)"
rm -f fp.k fp.t fp.p fp.l fp.all
IN
