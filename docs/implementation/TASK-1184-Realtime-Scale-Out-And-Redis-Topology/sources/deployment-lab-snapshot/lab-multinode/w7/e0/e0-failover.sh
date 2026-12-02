#!/bin/bash
# E-0 (TASK-1184 §6.2): node NotReady->Ready on a server power cycle + control-plane VIP failover.
# Runs on pve-node1 as root. Needs bootstrap/pve/gx.sh at /root/gx.sh.
# usage: e0-failover.sh <run-name> <shutdown|stop> [target-vmid]
#   shutdown = qm shutdown (graceful ACPI); stop = qm stop (hard power-off)
#   target defaults to the server holding the kube-vip control-plane lease.
# Output: /root/e0/<run>/{events,probe,watch}.log — all epoch milliseconds.
set -euo pipefail
RUN=$1; MODE=$2; T=${3:-}
declare -A VM=([lab-srv-1]=610 [lab-srv-2]=611 [lab-srv-3]=612)
KC='k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml'
D=/root/e0/$RUN; mkdir -p "$D"; ev() { echo "$(date +%s%3N) $*" | tee -a "$D/events.log"; }
holder=$(echo "$KC -n kube-system get lease plndr-cp-lock -o jsonpath='{.spec.holderIdentity}'" | /root/gx.sh 610 20 2>/dev/null || true)
[ -n "$holder" ] || holder=$(echo "$KC -n kube-system get lease plndr-cp-lock -o jsonpath='{.spec.holderIdentity}'" | /root/gx.sh 611 20 2>/dev/null)
[ -n "$T" ] || T=${VM[$holder]}
tname=$(qm config "$T" | sed -n 's/^name: //p')
for n in lab-srv-1 lab-srv-2 lab-srv-3; do [ "$n" != "$tname" ] && W=${VM[$n]} && break; done
ev "run=$RUN mode=$MODE target=$tname($T) vip_holder_before=$holder watcher_vm=$W"
# VIP probe from lab-load (outside the cluster): /livez every 100 ms, 500 ms timeout
echo "setsid -f bash -c 'while :; do t=\$(date +%s%3N); c=\$(curl -sk -o /dev/null -w %{http_code} --max-time 0.5 https://10.10.1.60:6443/livez); echo \"\$t \$c\"; sleep 0.1; done > /root/probe-$RUN.log 2>&1' </dev/null >/dev/null 2>&1" | /root/gx.sh 630 10 >/dev/null 2>&1 || true
# Node watcher on a surviving server: Ready status of target + VIP lease holder, every 1 s
echo "setsid -f bash -c 'while :; do t=\$(date +%s%3N); s=\$($KC get node $tname -o jsonpath=\"{.status.conditions[?(@.type==\\\"Ready\\\")].status}\" --request-timeout=2s 2>/dev/null); h=\$($KC -n kube-system get lease plndr-cp-lock -o jsonpath={.spec.holderIdentity} --request-timeout=2s 2>/dev/null); echo \"\$t \${s:-ERR} \${h:-ERR}\"; sleep 1; done > /root/watch-$RUN.log 2>&1' </dev/null >/dev/null 2>&1" | /root/gx.sh "$W" 10 >/dev/null 2>&1 || true
sleep 15; ev "baseline-done"
ev "power-off-issued $MODE"
if [ "$MODE" = stop ]; then qm stop "$T"; else qm shutdown "$T" --timeout 180; fi
ev "power-off-complete"
# wait until the watcher sees NotReady (or Unknown), then hold 30 s
for i in $(seq 1 180); do s=$(echo "tail -1 /root/watch-$RUN.log" | /root/gx.sh "$W" 10 2>/dev/null | awk '{print $2}'); [ "$s" != True ] && [ -n "$s" ] && break; sleep 2; done
ev "watcher-saw-not-ready status=$s"; sleep 30
ev "power-on-issued"; qm start "$T"; ev "power-on-complete"
for i in $(seq 1 120); do qm guest cmd "$T" ping >/dev/null 2>&1 && break; sleep 2; done; ev "guest-agent-up"
for i in $(seq 1 300); do s=$(echo "tail -1 /root/watch-$RUN.log" | /root/gx.sh "$W" 10 2>/dev/null | awk '{print $2}'); [ "$s" = True ] && break; sleep 2; done
ev "watcher-saw-ready"; sleep 20
echo "pkill -f probe-$RUN.log; cat /root/probe-$RUN.log" | /root/gx.sh 630 30 > "$D/probe.log" 2>/dev/null || true
echo "pkill -f watch-$RUN.log; cat /root/watch-$RUN.log" | /root/gx.sh "$W" 30 > "$D/watch.log" 2>/dev/null || true
ev "done"
