#!/bin/bash
# TASK-1184 E-6 r7 offset watcher (lab-srv-1), until <dir>/STOP. usage: e6-offsets.sh <dir>
# off-V<n>.log: one long-lived kubectl exec per Valkey pod, a line every 100 ms with the POD's epoch: role, master_repl_offset,
#   slave_repl_offset, master_link_status and (primary) slaveN (ip,state,offset,lag). An exec that ends (pod or node gone) is
#   logged as "exec-ended" and retried every 2 s.
# sentinel-view.log: every 0.5 s, SENTINEL replicas hope from hope-valkey-sentinel-1 (lab-cpu-2, never stopped): each replica's
#   slave-repl-offset, slave-priority, flags as Sentinel sees them.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; D=$1; mkdir -p $D
for p in 0 1 2; do
  ( while [ ! -e $D/STOP ]; do
      timeout 3600 kubectl -n $N exec hope-valkey-$p -c valkey -- sh -c 'A=$(cat /valkey-users-secret/default); while :; do printf "%s " "$(date +%s.%N)"; REDISCLI_AUTH=$A valkey-cli --no-auth-warning info replication | tr -d "\r" | grep -E "^(role|master_repl_offset|slave_repl_offset|master_link_status|slave[0-9]+):" | tr "\n" " "; echo; sleep 0.1; done' </dev/null >> $D/off-V$p.log 2>&1
      echo "$(date +%s.%N) exec-ended" >> $D/off-V$p.log; sleep 2; done ) &
done
( while [ ! -e $D/STOP ]; do echo "$(date +%s.%N) $(timeout 5 kubectl -n $N exec hope-valkey-sentinel-1 -c sentinel -- sh -c 'REDISCLI_AUTH="$(cat /valkey-users-secret/sentinel)" valkey-cli --user sentinel -p 26379 SENTINEL replicas hope' </dev/null 2>&1 | tr '\n' ' ')" >> $D/sentinel-view.log; sleep 0.5; done ) &
while [ ! -e $D/STOP ]; do sleep 2; done
pkill -f "kubectl -n $N exec hope-valkey-[012] -c valkey -- sh -c A=" ; pkill -P $$ ; true
