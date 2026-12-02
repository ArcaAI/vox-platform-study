#!/bin/bash
# E-11 Postgres runbook §3 on the lab (owner-approved in the L-LAB session): Secret hope-pg-migration-source with a
# fresh random password (kept only in /root/lab-secrets, never printed), role streaming_source, pg_hba lines,
# wal_keep_size 8GB + reload. Idempotent checks; prints only non-secret state.
set -euo pipefail; umask 077
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; OLD=hope-postgres-0; F=/root/lab-secrets/hope-pg-migration-source.password
mkdir -p /root/lab-secrets
if kubectl -n $NS get secret hope-pg-migration-source >/dev/null 2>&1; then echo "secret exists already: not recreated"; else
  [ -s $F ] || openssl rand -base64 33 | tr -d '\n/+=' > $F
  kubectl -n $NS create secret generic hope-pg-migration-source --from-file=password=$F >/dev/null && echo "secret created (password length $(wc -c < $F))"
fi
if kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -XAtc "select 1 from pg_roles where rolname='streaming_source'" | grep -q 1; then echo "role exists already"; else
  { printf "CREATE ROLE streaming_source WITH REPLICATION LOGIN PASSWORD '"; cat $F; printf "';\n"; } | kubectl -n $NS exec -i $OLD -c postgres -- psql -U postgres -v ON_ERROR_STOP=1 -q && echo "role created"
fi
H=/home/postgres/pgdata/data/pg_hba.conf
kubectl -n $NS exec $OLD -c postgres -- sh -c "grep -q 'streaming_source' $H || printf '%s\n' 'host replication streaming_source all scram-sha-256' 'host postgres    streaming_source all scram-sha-256' >> $H"
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -XAt -c "ALTER SYSTEM SET wal_keep_size = '8GB'" -c "select pg_reload_conf()" -c "show wal_keep_size" -c "show wal_level" -c "show max_wal_senders"
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -XAtc "select line_number, type, database, user_name, auth_method, error from pg_hba_file_rules where user_name @> '{streaming_source}'"
kubectl -n $NS exec $OLD -c postgres -- psql -U postgres -XAtc "select rolname, rolreplication, rolcanlogin from pg_roles where rolname='streaming_source'"
echo PG-PREP-DONE
