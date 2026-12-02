#!/bin/bash
# E-11 MinIO cutover (minio runbook §5) on the lab. Gate: strict pass 2 must end "pass OK" (every bucket diff 0),
# else no commit C and writers back on the old silo (rollback before step 3).
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; L=/root/e11/minio.log
log() { echo "$(date -u +%T.%3N) $*" | tee -a $L; }
W="hope-api hope-stt hope-stt-worker hope-stt-batch-temporal hope-harness hope-harness-worker hope-checkpoint-worker hope-model-publisher hope-mlflow loki tempo"
restore() { while read d r; do kubectl -n $N scale deploy/$d --replicas=$r >/dev/null; done < /root/e11/minio-replicas.before; for d in $W; do kubectl -n $N rollout status deploy/$d --timeout=300s >/dev/null 2>&1 || log "  $d not rolled out"; done; log "writers readmitted"; }
[ -s /root/e11/minio-replicas.before ] || for d in $W; do echo "$d $(kubectl -n $N get deploy $d -o jsonpath='{.spec.replicas}')"; done > /root/e11/minio-replicas.before
log "FREEZE START. replicas: $(tr '\n' ' ' < /root/e11/minio-replicas.before)"
for d in $W; do kubectl -n $N scale deploy/$d --replicas=0 >/dev/null; done
for i in $(seq 1 120); do n=0; for d in $W; do c=$(kubectl -n $N get pod -l app=$d --no-headers 2>/dev/null | wc -l); n=$((n+c)); done; [ $n = 0 ] && break; sleep 3; done
log "writers stopped (pods left: $n)"
kubectl -n $N delete job hope-silo-migrate --wait=true >/dev/null 2>&1
log "PASS 2 (strict)"; kubectl -n $N apply -f /root/e11/silo-migrate.s2m.strict.yaml >/dev/null
for i in $(seq 1 600); do s=$(kubectl -n $N get job hope-silo-migrate -o jsonpath='{.status.succeeded}{.status.failed}'); [ -n "$s" ] && break; sleep 3; done
kubectl -n $N logs job/hope-silo-migrate 2>&1 | grep -E "diff lines|=== pass OK|FAIL|FATAL|objects	" | cut -c1-160 > /root/e11/minio-pass2.txt
log "pass 2 end: succeeded=$s; $(grep -c 'diff lines=0' /root/e11/minio-pass2.txt) buckets diff 0, $(grep 'diff lines' /root/e11/minio-pass2.txt | grep -vc 'diff lines=0') differ; $(grep -c '=== pass OK' /root/e11/minio-pass2.txt) pass OK"
cat /root/e11/minio-pass2.txt | tee -a $L
D=$(grep 'diff lines' /root/e11/minio-pass2.txt | grep -vc 'diff lines=0'); B=$(grep -c 'diff lines' /root/e11/minio-pass2.txt)
grep -q "STRICT=true" /root/e11/minio-pass2.txt 2>/dev/null; kubectl -n $N get job hope-silo-migrate -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="STRICT")].value}' | sed 's/^/  job STRICT=/' | tee -a $L; echo | tee -a $L
if [ "$s" != "1" ] || ! grep -q '=== pass OK' /root/e11/minio-pass2.txt || [ "$D" != "0" ] || [ "$B" -lt 15 ]; then log "GATE FAIL: strict pass not OK. No commit C. Rollback before step 3"; restore; log "MCUT-ABORTED"; exit 1; fi
log "STEP 3: commit C apply (2 objects)"; kubectl apply --server-side --force-conflicts --field-manager=lab-w7 -f /root/e11/commit-c.yaml 2>&1 | tee -a $L
kubectl -n $N wait --for=delete pod/hope-silo-0 --timeout=120s >/dev/null 2>&1; log "old silo stopped"
log "endpoints hope-minio: $(kubectl -n $N get endpoints hope-minio --no-headers | awk '{print $2}')"
log "silo-ha pod IPs: $(kubectl -n $N get pod -l app=hope-silo-ha -o jsonpath='{range .items[*]}{.status.podIP} {end}')"
kubectl -n $N exec hope-silo-ha-0 -- sh -c 'export SSL_CERT_FILE=/certs/CAs/ca.crt; mc alias set m https://hope-minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc admin info m | grep -E "drives online|EC:" ; mc ls m | wc -l; mc du m; mc admin user list m | wc -l; echo e11-roundtrip > /tmp/e11.txt; mc cp -q /tmp/e11.txt m/hope-audio/e11-smoke/rt.txt >/dev/null && mc cat m/hope-audio/e11-smoke/rt.txt && mc rm -q m/hope-audio/e11-smoke/rt.txt >/dev/null && echo "TLS-verified put/get/rm through hope-minio OK"' 2>&1 | tee -a $L
log "readmit"; restore
for i in $(seq 1 30); do a=$(kubectl -n $N get cluster hope-pg -o jsonpath='{.status.conditions[?(@.type=="ContinuousArchiving")].status}'); [ "$a" = "True" ] && break; sleep 10; done
log "CNPG ContinuousArchiving: $a; last archived WAL: $(kubectl -n $N get cluster hope-pg -o jsonpath='{.status.lastArchivedWAL} {.status.lastArchivedWALTime}')"
log "MCUT-DONE"
