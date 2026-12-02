#!/bin/bash
# TASK-1184 E-14 (user, L-LAB 2026-11-26: "Yes, create and drop"): the Postgres committed-writes probe. lab-srv-1.
#   up   : role + database e14_probe (table w), Secret e14-probe, pod e14-pgprobe on lab-cpu-3 (never a failure target)
#   down : pod, Secret, database, role, /root/lab-secrets/e14-probe.env
# The pod commits one row per transaction (seq = 1, 2, ...) through hope-pg-rw and logs every attempt:
#   "<epoch> <seq> ok <server-ip> <recovery>"  or  "<epoch> <seq> fail <first error line>"
# ok = COMMIT acknowledged (committed); fail = no ack (not committed, or in doubt). Each attempt is capped by a client-side
# `timeout 6` (r1: psql hung on a dead TCP connection after the VM stop; statement_timeout is server-side). On (re)start the
# loop continues from max(seq)+1. Nothing secret is printed.
#   repod: recreate only the pod (keeps role/db/rows).
set -euo pipefail; umask 077; export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; E=/root/lab-secrets/e14-probe.env
prim() { kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.status.currentPrimary}'; }
IMG=$(kubectl -n $N get cluster.postgresql.cnpg.io hope-pg -o jsonpath='{.spec.imageName}')
case $1 in
up)
  [ -s $E ] || printf 'E14_PROBE_PASSWORD=%s\n' "$(openssl rand -base64 30 | tr -d '\n/+=')" > $E; . $E
  P=$(prim); S=$(mktemp /root/lab-secrets/e14sql.XXXX)
  printf "DO \$\$BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='e14_probe') THEN CREATE ROLE e14_probe LOGIN PASSWORD '%s'; END IF; END\$\$;\n" "$E14_PROBE_PASSWORD" > $S
  kubectl -n $N exec -i $P -c postgres -- psql -X -q -v ON_ERROR_STOP=1 < $S; rm -f $S
  kubectl -n $N exec $P -c postgres -- psql -X -qAt -c "select 1 from pg_database where datname='e14_probe'" </dev/null | grep -q 1 || kubectl -n $N exec $P -c postgres -- psql -X -q -c "CREATE DATABASE e14_probe OWNER e14_probe" </dev/null
  kubectl -n $N exec $P -c postgres -- psql -X -q -d e14_probe -c "SET ROLE e14_probe; CREATE TABLE IF NOT EXISTS w (seq bigint PRIMARY KEY, client_ts timestamptz NOT NULL, server_ts timestamptz NOT NULL DEFAULT clock_timestamp(), srv inet DEFAULT inet_server_addr())" </dev/null
  kubectl -n $N create secret generic e14-probe --from-literal=PGPASSWORD="$E14_PROBE_PASSWORD" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
  cat <<YAML | kubectl apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata: {name: e14-pgprobe, namespace: $N, labels: {app: e14-pgprobe, app.kubernetes.io/part-of: project-hope}}
spec:
  restartPolicy: Never
  nodeSelector: {kubernetes.io/hostname: lab-cpu-3}
  containers:
  - name: probe
    image: $IMG
    imagePullPolicy: IfNotPresent
    command: ["/bin/bash", "-c"]
    args:
    - |
      export PGHOST=hope-pg-rw PGDATABASE=e14_probe PGUSER=e14_probe PGCONNECT_TIMEOUT=2 PGOPTIONS='-c statement_timeout=5000'
      s=; while ! echo "\$s" | grep -qE '^[0-9]+\$'; do s=\$(timeout 10 psql -X -qAt -c 'select coalesce(max(seq),0) from w' 2>/dev/null); [ -n "\$s" ] || sleep 1; done; echo "\$(date +%s.%N | cut -c1-14) start-from \$s"
      while [ ! -e /tmp/stop ]; do s=\$((s+1))
        r=\$(timeout 6 psql -X -qAt -v ON_ERROR_STOP=1 -c "insert into w(seq,client_ts) values (\$s, now()) returning host(inet_server_addr()), pg_is_in_recovery()" 2>&1 | head -1 | tr '|' ' ')
        if [ \$? = 0 ] && echo "\$r" | grep -qE '^[0-9.]+ f\$'; then echo "\$(date +%s.%N | cut -c1-14) \$s ok \$r"; else echo "\$(date +%s.%N | cut -c1-14) \$s fail \$(echo \$r | cut -c1-120)"; sleep 0.2; fi
      done
    env:
    - name: PGPASSWORD
      valueFrom: {secretKeyRef: {name: e14-probe, key: PGPASSWORD}}
    resources: {requests: {cpu: 50m, memory: 64Mi}, limits: {cpu: 500m, memory: 256Mi}}
YAML
  kubectl -n $N wait --for=condition=Ready pod/e14-pgprobe --timeout=180s >/dev/null && sleep 5
  echo "e14-pgprobe up on $(kubectl -n $N get pod e14-pgprobe -o jsonpath='{.spec.nodeName}'); last: $(kubectl -n $N logs e14-pgprobe --tail=1)" ;;
repod)
  kubectl -n $N delete pod e14-pgprobe --grace-period=0 --force >/dev/null 2>&1; sleep 3; exec bash $0 up ;;
down)
  kubectl -n $N exec e14-pgprobe -- touch /tmp/stop 2>/dev/null || true; sleep 3
  kubectl -n $N logs e14-pgprobe > /root/e14/pgprobe-final.log 2>/dev/null || true; echo "probe log lines: $(wc -l < /root/e14/pgprobe-final.log)"
  kubectl -n $N delete pod e14-pgprobe --ignore-not-found --wait=true >/dev/null; kubectl -n $N delete secret e14-probe --ignore-not-found >/dev/null
  P=$(prim)
  kubectl -n $N exec $P -c postgres -- psql -X -q -c "DROP DATABASE IF EXISTS e14_probe WITH (FORCE)" </dev/null
  kubectl -n $N exec $P -c postgres -- psql -X -q -c "DROP ROLE IF EXISTS e14_probe" </dev/null
  rm -f $E; echo "dropped: db=$(kubectl -n $N exec $P -c postgres -- psql -X -qAt -c "select count(*) from pg_database where datname='e14_probe'" </dev/null) role=$(kubectl -n $N exec $P -c postgres -- psql -X -qAt -c "select count(*) from pg_roles where rolname='e14_probe'" </dev/null) secret=$(kubectl -n $N get secret e14-probe --no-headers 2>/dev/null | wc -l) pod=$(kubectl -n $N get pod e14-pgprobe --no-headers 2>/dev/null | wc -l)" ;;
esac
