#!/bin/bash
# TASK-1184 E-17 Q (BullMQ) chain, pve-node1. Plan hope-v2 4ad467678; orchestrator 2026-11-25: schema driver only, Q3 = single-Valkey
# kill -9 in Profile S. Setup: hope-api CPU HPA saved and pinned 2/2, checkpoint-worker 1 -> 2 (both restored), queue sampler.
#  Q1  force-delete one hope-api pod at +150 s of a 600 s driver run (W=4, 0.25 s)      -> audit: 1 row per 2xx op
#  Q4  api 2 -> 3 at +120 s, 3 -> 2 (HPA, graceful) at +420 s of a 720 s driver run    -> audit
#  Q2  checkpoint export: control (no fault), then force-delete the worker pod mid-RUNNING -> row READY with 1 archive, or FAILED; never stuck
#  Q3  SIGKILL valkey-server from its node at +150 s of a 600 s driver run (AOF everysec) -> audit lost/dup, failed jobs, recovery
# Q2b (KILL_ALL_CKW=1, ONLY=Q2): the first Q2 kill landed after the 10 s export had finished, so Q2b force-deletes BOTH
# checkpoint-worker pods the moment the row reads RUNNING (the ReplicaSet brings fresh workers; the stalled job must be reclaimed).
# Stop: local-lvm >= 88 %, Valkey >= 70 %.
set -uo pipefail
RUN=${RUN:-e17q}; DIR=/root/e4/$RUN; mkdir -p $DIR; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; ONLY=${ONLY:-Q1 Q4 Q2 Q3}
log() { echo "$(date -u +%T) $*" | tee -a /root/e17-changes.log $DIR/run.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
qline() { kc "kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'for Q in AuditLog SysEvent; do P=\"bull:{\$Q}:\$Q\"; printf \"%s=%s/%s/%s \" \$Q \$(redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning llen \$P:wait) \$(redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning llen \$P:active) \$(redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning zcard \$P:failed); done'" 20 | tr -d '\n'; }
guard() { LVM_ONLY=1 /root/quiet.sh >/dev/null || { log "STOP local-lvm >= 88 %"; kc "touch /tmp/e17-stop" 10; exit 1; }; }
driver() { kc "rm -f /tmp/e17-stop; systemctl reset-failed e17drv-$1 >/dev/null 2>&1; systemd-run --quiet --collect --unit=e17drv-$1 /bin/bash -c 'python3 /root/e17/e17-driver.py /root/e17/$1.jsonl $1 ${3:-4} $2 ${4:-0.25} > /root/e17/$1.out 2>&1'" 20; log "driver $1 started: $2 s"; }
drvwait() { while kc "systemctl is-active -q e17drv-$1 && echo up" 15 | grep -q up; do guard; sleep 15; done; log "driver $1 done: $(kc "tail -1 /root/e17/$1.out" 15)"; }
audit() { sleep ${2:-120}; kc "python3 /root/e17/e17-audit.py /root/e17/$1.jsonl /root/e17/$1-audit.txt" 300 | tee -a $DIR/run.log; log "audit $1 done; queues $(qline)"; }
aid() { kc "kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning get bull:{AuditLog}:AuditLog:id'" 15 | tr -d '\n'; }
# SYNC=1 (Q1r/Q3r): the gateway rate limit makes the load bursty (~12 s of jobs, ~25 s of 429s); the first Q1/Q3 kills fell in a
# lull with 0 jobs in flight. burst() waits (<= 120 s) until the AuditLog id counter rises >= 20 within ~2 s, i.e. a burst is on.
burst() { [ -z "${SYNC:-}" ] && return 0; for i in $(seq 1 60); do a=$(aid); b=$(aid); [ -n "$a" ] && [ -n "$b" ] && [ $(( b - a )) -ge 20 ] 2>/dev/null && { log "burst on: AuditLog id $a -> $b"; return 0; }; done; log "no burst seen in 120 s"; }
vmof() { case $1 in lab-srv-1) echo 610;; lab-srv-2) echo 611;; lab-srv-3) echo 612;; lab-cpu-1) echo 620;; lab-cpu-2) echo 621;; lab-cpu-3) echo 622;; lab-cpu-4) echo 623;; esac; }
LVM_ONLY=1 /root/quiet.sh || { log "STOP local-lvm >= 88 %, not starting"; exit 1; }
log "E-17 Q start RUN=$RUN ONLY=$ONLY"; sha256sum /root/e17q-chain.sh > $DIR/setup.txt; kc "sha256sum /root/e17/*" 20 >> $DIR/setup.txt
kc "kubectl -n hope-v2 get hpa hope-api -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e17-hpa-hope-api.saved.json; kubectl -n hope-v2 get deploy hope-checkpoint-worker -o jsonpath='{.spec.replicas}' > /root/e17-ckw.replicas; kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}'; kubectl -n hope-v2 scale deploy/hope-api --replicas=2; kubectl -n hope-v2 scale deploy/hope-checkpoint-worker --replicas=2; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-checkpoint-worker --timeout=600s | tail -1; kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-checkpoint-worker)' -o wide --no-headers | awk '{print \$1,\$2,\$3,\$7}'" 700 | tee -a $DIR/run.log
kc "systemctl stop e17samp >/dev/null 2>&1; systemctl reset-failed e17samp >/dev/null 2>&1; rm -f /root/e17/qsample.txt; systemd-run --quiet --collect --unit=e17samp /root/e17/e17-qsample.sh /root/e17/qsample.txt 14400" 20
log "setup done (api 2/2, checkpoint-worker 2, sampler); queues $(qline)"; sleep 60
for P in $ONLY; do case $P in
Q1) guard; driver q1 600; sleep 150; burst; log "Q1 before kill: queues $(qline)"
    V=$(kc "kubectl -n hope-v2 get pod -l app=hope-api -o jsonpath='{.items[0].metadata.name}'" 20 | tr -d '\n')
    kc "kubectl -n hope-v2 delete pod $V --grace-period=0 --force 2>&1 | tail -1" 30 | tee -a $DIR/run.log; log "Q1 force-deleted $V; queues $(qline)"
    for i in 1 2 3 4 5 6; do sleep 10; log "Q1 +$((i*10)) s queues $(qline)"; done
    drvwait q1; audit q1;;
Q4) guard; driver q4 720; sleep 120; log "Q4 scale 2->3: queues $(qline)"
    kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":3,\"maxReplicas\":3}}'" 20 | tee -a $DIR/run.log
    sleep 300; log "Q4 scale 3->2 (HPA, graceful): queues $(qline) pods $(kc "kubectl -n hope-v2 get pod -l app=hope-api --no-headers | awk '{print \$1\":\"\$3}' | tr '\n' ' '" 20)"
    kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}'" 20 | tee -a $DIR/run.log
    for i in $(seq 1 12); do sleep 10; log "Q4 +$((i*10)) s queues $(qline) pods $(kc "kubectl -n hope-v2 get pod -l app=hope-api --no-headers | awk '{print \$1\":\"\$3}' | tr '\n' ' '" 20)"; done
    drvwait q4; audit q4;;
Q2) guard; if [ -z "${KILL_ALL_CKW:-}" ]; then C=$(kc "python3 /root/e17/e17-ckpt.py create e17-q2-control" 60); log "Q2 control create: $C"; CID=$(echo "$C" | jq -r .id); T0=$(date +%s)
    for i in $(seq 1 120); do S=$(kc "python3 /root/e17/e17-ckpt.py get $CID" 60); st=$(echo "$S" | jq -r .status); [ "$st" = READY ] || [ "$st" = FAILED ] && break; sleep 5; done
    log "Q2 control end after $(( $(date +%s) - T0 )) s: $S"; DUR=$(( $(date +%s) - T0 )); else DUR=10; fi
    C=$(kc "python3 /root/e17/e17-ckpt.py create e17-q2${KILL_ALL_CKW:+b}-kill" 60); log "Q2 kill create: $C"; KID=$(echo "$C" | jq -r .id); T0=$(date +%s)
    for i in $(seq 1 240); do S=$(kc "python3 /root/e17/e17-ckpt.py get $KID" 60); st=$(echo "$S" | jq -r .status); [ "$st" = RUNNING ] && break; [ "$st" = READY ] || [ "$st" = FAILED ] && break; sleep 0.5; done
    log "Q2 kill target status=$st at +$(( $(date +%s) - T0 )) s (control took ${DUR} s)"
    if [ "$st" = RUNNING ] && [ -n "${KILL_ALL_CKW:-}" ]; then
      kc "kubectl -n hope-v2 delete pod -l app=hope-checkpoint-worker --grace-period=0 --force 2>&1 | tail -2" 30 | tee -a $DIR/run.log; log "Q2b force-deleted ALL checkpoint-worker pods at +$(( $(date +%s) - T0 )) s (row was RUNNING)"
    elif [ "$st" = RUNNING ]; then sleep $(( DUR / 3 )); W=$(kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-checkpoint-worker -o jsonpath='{.items[*].metadata.name}'); do kubectl -n hope-v2 logs \$p --since=10m 2>/dev/null | grep -q $KID && echo \$p; done | head -1" 60 | tr -d '\n')
      [ -z "$W" ] && W=$(kc "kubectl -n hope-v2 get pod -l app=hope-checkpoint-worker -o jsonpath='{.items[0].metadata.name}'" 20 | tr -d '\n') && log "Q2 worker not identified from logs; killing $W"
      S=$(kc "python3 /root/e17/e17-ckpt.py get $KID" 60); kc "kubectl -n hope-v2 delete pod $W --grace-period=0 --force 2>&1 | tail -1" 30 | tee -a $DIR/run.log; log "Q2 force-deleted $W at +$(( $(date +%s) - T0 )) s, row then: $S; queue $(kc "kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'P=bull:{TenantCheckpointExport}:TenantCheckpointExport; redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning llen \$P:active'" 20)"
    else log "Q2 kill window missed (status $st): recorded"; fi
    for i in $(seq 1 120); do S=$(kc "python3 /root/e17/e17-ckpt.py get $KID" 60); st=$(echo "$S" | jq -r .status); [ "$st" = READY ] || [ "$st" = FAILED ] && break; sleep 10; done
    log "Q2 kill end after $(( $(date +%s) - T0 )) s: $S"
    kc "kubectl -n hope-v2 exec -i hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -F'|' -c \"select id,status,label,\\\"createdAt\\\",\\\"updatedAt\\\" from core.\\\"TenantCheckpoint\\\" where label like 'e17-%' order by \\\"createdAt\\\"\"" 60 | tee -a $DIR/run.log;;
Q3) guard; driver q3 600; sleep 150; N=$(kc "kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.spec.nodeName}'" 20 | tr -d '\n'); VM=$(vmof $N)
    burst; log "Q3 before kill: queues $(qline) node=$N vm=$VM"; echo "pkill -9 -x valkey-server && echo killed" | /root/gx.sh $VM 30 | grep -v '^\[exit' | tee -a $DIR/run.log; log "Q3 SIGKILL valkey-server on $N"
    for i in $(seq 1 18); do sleep 10; log "Q3 +$((i*10)) s queues $(qline)"; done
    drvwait q3; audit q3 180;;
esac; done
# collect + restore
kc "systemctl stop e17samp; sleep 1; cat /root/e17/qsample.txt" 60 > $DIR/qsample.txt
kc "cd /root/e17 && tar czf - *.jsonl *.out *-audit.txt 2>/dev/null | base64 -w0" 120 | tr -d '\n' | base64 -d > $DIR/driver.tgz || true
kc "for p in \$(kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-checkpoint-worker)' -o jsonpath='{.items[*].metadata.name}'); do echo \"== \$p\"; kubectl -n hope-v2 logs \$p --since=4h 2>/dev/null | grep -iE 'stalled|failed|error|BullMQ|checkpoint|ECONN|reconnect' | tail -200; done" 300 > $DIR/worker-logs.txt || true
kc "kubectl -n hope-v2 get events --sort-by=.lastTimestamp | grep -E 'hope-api|checkpoint|redis' | tail -150" 30 > $DIR/events.txt || true
log "restore"
kc "kubectl apply -f /root/e17-hpa-hope-api.saved.json 2>&1 | tail -1; kubectl -n hope-v2 scale deploy/hope-checkpoint-worker --replicas=\$(cat /root/e17-ckw.replicas); kubectl -n hope-v2 rollout status deploy/hope-checkpoint-worker --timeout=600s | tail -1; sleep 60; kubectl -n hope-v2 get hpa hope-api --no-headers; kubectl -n hope-v2 get deploy hope-api hope-checkpoint-worker --no-headers" 700 | tee -a $DIR/run.log
log "E17Q-DONE local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"
