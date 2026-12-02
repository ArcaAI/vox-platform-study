#!/bin/bash
# E-11 Postgres fingerprint: per user table, exact row count + order-independent md5 of all rows (md5 of the sorted
# per-row md5s). Hashes only. usage: pg-fp.sh <pod> <container> <outfile>; prints per-DB totals + a combined hash.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; P=$1; C=$2; O=$3; : > $O
for db in hope temporal temporal_visibility mlflow; do
  tables=$(kubectl -n hope-v2 exec $P -c $C -- psql -U postgres -d $db -XAtc "select format('%I.%I',schemaname,relname) from pg_stat_user_tables where schemaname not like '\_timescaledb%' order by 1")
  for t in $tables; do
    kubectl -n hope-v2 exec $P -c $C -- psql -U postgres -d $db -XAtc "select '$t', count(*), coalesce(md5(string_agg(h, '' order by h)),'-') from (select md5(x::text) h from $t x) s" 2>&1 | sed "s/^/$db|/" >> $O
  done
done
sed -i '/^[a-z_]*|$/d' $O
python3 - $O <<'P'
import sys,hashlib,collections
r=[l.strip().split('|') for l in open(sys.argv[1]) if l.count('|')==3]
d=collections.defaultdict(lambda:[0,0])
for db,t,n,h in r: d[db][0]+=1; d[db][1]+=int(n)
for db,(nt,nr) in d.items(): print(db,'tables',nt,'rows',nr)
print('combined',hashlib.sha256(''.join('|'.join(x) for x in sorted(r)).encode()).hexdigest()[:16], 'tables', len(r))
P
