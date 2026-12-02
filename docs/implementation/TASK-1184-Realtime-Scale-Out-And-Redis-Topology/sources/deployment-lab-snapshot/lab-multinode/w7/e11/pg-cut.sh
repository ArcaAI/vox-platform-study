#!/bin/bash
# E-11 Postgres cutover (postgres runbook §5) on the lab. Gates: replay must reach the drained LSN before the old server
# stops (else writers back on S = rollback before step 4); fingerprint on the promoted primary must equal the S one
# taken with writers stopped (else HOLD: clients stay out). Writes /root/e11/pg-cut.log.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; L=/root/e11/pg-cut.log; : > $L
log() { echo "$(date -u +%T.%3N) $*" | tee -a $L; }
q() { kubectl -n $N exec $1 -c postgres -- psql -U postgres -XAt "${@:2}"; }
W="hope-api hope-checkpoint-worker hope-guardrail hope-harness hope-harness-worker hope-mlflow hope-model-publisher hope-nlp hope-stt hope-stt-batch-temporal hope-text hope-tts hope-postgres-exporter hope-temporal hope-temporal-history hope-temporal-matching hope-temporal-worker"
restore() { log "readmit: restore replicas"; while read d r; do kubectl -n $N scale deploy/$d --replicas=$r >/dev/null; done < /root/e11/pg-replicas.before; for d in $W; do kubectl -n $N rollout status deploy/$d --timeout=300s >/dev/null 2>&1 || log "  $d not rolled out in 300 s"; done; log "readmitted"; }
for d in $W; do echo "$d $(kubectl -n $N get deploy $d -o jsonpath='{.spec.replicas}')"; done > /root/e11/pg-replicas.before
log "WINDOW START. replicas: $(tr '\n' ' ' < /root/e11/pg-replicas.before)"
for d in $W; do kubectl -n $N scale deploy/$d --replicas=0 >/dev/null; done
for i in $(seq 1 60); do n=0; for d in $W; do c=$(kubectl -n $N get pod -l app=$d --no-headers 2>/dev/null | wc -l); n=$((n+c)); done; [ $n = 0 ] && break; sleep 3; done
log "writers stopped (pods left: $n)"
log "client backends on S: $(q hope-postgres-0 -c "select coalesce(string_agg(datname||':'||coalesce(application_name,'')||':'||cnt,' '),'none') from (select datname, application_name, count(*) cnt from pg_stat_activity where backend_type='client backend' and pid<>pg_backend_pid() group by 1,2) s")"
bash /root/e11/pg-fp.sh hope-postgres-0 postgres /root/e11/pg-fp-S.txt | sed 's/^/  S fp: /' | tee -a $L
LSN=$(q hope-postgres-0 -c "CHECKPOINT" -c "select pg_switch_wal()" -c "select pg_current_wal_lsn()" | tail -1); log "drained: S current LSN $LSN"
OK=0; for i in $(seq 1 60); do d=$(q hope-pg-1 -c "select pg_wal_lsn_diff(pg_last_wal_replay_lsn(), '$LSN')"); [ "${d%%.*}" -ge 0 ] 2>/dev/null && { OK=1; break; }; sleep 2; done
log "hope-pg-1 replay diff vs drained LSN: $d (ok=$OK)"
[ $OK = 1 ] || { log "GATE FAIL: replay did not reach the drained LSN. ROLLBACK before step 4 (S never stopped)"; restore; log "PGCUT-ABORTED"; exit 1; }
log "STEP 4: scale sts hope-postgres to 0 (point of no automatic return)"; kubectl -n $N scale sts hope-postgres --replicas=0 >/dev/null
kubectl -n $N wait --for=delete pod/hope-postgres-0 --timeout=120s >/dev/null 2>&1; log "S server stopped"
log "STEP 5: commit B apply (6 objects)"; kubectl apply --server-side --force-conflicts --field-manager=lab-w7 -f /root/e11/commit-b.yaml 2>&1 | tee -a $L
for i in $(seq 1 90); do P=$(kubectl -n $N get cluster hope-pg -o jsonpath='{.status.currentPrimary}'); r=$(q $P -c "select pg_is_in_recovery()" 2>/dev/null); [ "$r" = "f" ] && break; sleep 2; done
log "promoted: primary $P in_recovery=$r phase=$(kubectl -n $N get cluster hope-pg -o jsonpath='{.status.phase}')"
log "endpoints: $(kubectl -n $N get endpoints hope-postgres-rw hope-postgres-ro --no-headers 2>/dev/null | awk '{print $1"="$2}' | tr '\n' ' ') primary IP $(kubectl -n $N get pod $P -o jsonpath='{.status.podIP}')"
log "sync: $(q $P -c "show synchronous_standby_names") | $(q $P -c "select string_agg(application_name||':'||sync_state, ' ') from pg_stat_replication")"
log "timescaledb: $(q $P -d hope -c "select extversion from pg_extension where extname='timescaledb'") hypertables $(q $P -d hope -c "select count(*) from timescaledb_information.hypertables")"
log "collations: $(q $P -c "select string_agg(datname||'='||coalesce(datcollversion,'-')||'/'||coalesce(pg_database_collation_actual_version(oid),'-'),' ') from pg_database where datallowconn")"
log "prisma: $(q $P -d hope -c "select count(*)||' '||max(finished_at) from _prisma_migrations")"
bash /root/e11/pg-fp.sh $P postgres /root/e11/pg-fp-M.txt | sed 's/^/  M fp: /' | tee -a $L
if diff -q /root/e11/pg-fp-S.txt /root/e11/pg-fp-M.txt >/dev/null; then log "FINGERPRINT IDENTICAL (S stopped vs M primary)"; restore; log "PGCUT-DONE"; else log "FINGERPRINT DIFFERS: HOLD, clients stay out"; diff /root/e11/pg-fp-S.txt /root/e11/pg-fp-M.txt | head -20 | tee -a $L; log "PGCUT-HOLD"; fi
