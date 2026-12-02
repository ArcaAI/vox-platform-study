#!/bin/bash
# TASK-1184 E-6 r3 (= r2 with PREV=r2, hold 300 s; r2 SIGKILLed 11:20Z after its podkill verify read an empty probe file:
# the 3.5 MB probe.json timed out the guest agent; fixed in e6-case.sh with a gzip+base64 read).
# r2 header: resumes e6chain.sh after it was SIGKILLed (no trap) at 11:09Z with prep in place. Same restore (from the
# /root/e6-*.saved.json files the first chain wrote, i.e. the ORIGINAL state). No save, no flush, no prep: it CHECKS prep instead.
# Cleans r1's e6-podkill keys/recordings first. Cases with STAGGER 450 (r1: 149/300 creates got 429), 300 x 110 s, kill +115 s, hold 220.
# ---- original header ----
# TASK-1184 E-6 (AC-4) Sentinel failover on Profile M, sha-e8ca4e26, pve-node1 as root. Orchestrator brief 2026-11-26; user
# (L-LAB session, 2026-11-26): "Yes, all of it" (flush test keys, delete each run's test keys + recordings, maxmemory 1.5 GB /
# limit 3Gi for E-6, restored at the end) and "Yes, run case 3" (partition).
# Valkey at the E-2d recommendation (limits.cpu 2, io-threads 1) + memory 3Gi, maxmemory 1536mb (ConfigMap, so a replacement pod
# keeps it). STT x3 synthetic at 6Gi, audio trim OFF (0: the verifier needs every entry), entitlement 600, hope-api 3/3 with
# REQUIRED anti-affinity, durability replica as deployed. Cases (e6-case.sh): podkill, vmstop, partition; 300 x 100 s, kill +45 s.
# Before each case: trim / and /data on 620-623, gate local-lvm < 86.5 %. After: that run's closed synthetic sessions UNLINKed,
# recordings deleted. STOP: local-lvm >= 88 % (quiet.sh), primary used_memory >= 80 % of maxmemory (kills the probe).
# EXIT trap restores everything (ConfigMap 512mb + limits cpu 1 / memory 1Gi in one rollout, only once used_memory < 400 MB).
set -uo pipefail
CASES=${*:-podkill vmstop partition}
L=/root/e6/e6-chain-r3.log; mkdir -p /root/e6; log() { echo "$(date -u +%T) $*" | tee -a $L; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2'
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit' || true; }
trim() { for v in 620 621 622 623; do echo "fstrim -v /; fstrim -v /data" | /root/gx.sh $v 300 | grep -v '^\[exit' | tr '\n' ' ' | sed "s/^/trim $v: /"; echo; done | tee -a $L; log "local-lvm after trim $(lvs --noheadings -o data_percent pve/data | tr -d ' ')%"; }
vmem() { kc "p=\$(bash /root/e6/e6-prim.sh | cut -d' ' -f1); kubectl -n \$N exec \$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning info memory' </dev/null | tr -d '\r' | awk -F: '/^used_memory:/{u=\$2} /^maxmemory:/{m=\$2} END{printf \"%d %d %d\", u/1e6, m/1e6, (m>0?u*100/m:0)}'" 60 | tail -1; }
CMP() { kc "kubectl -n \$N get cm hope-valkey-config -o json | jq -c --arg m \"$1\" '.data[\"valkey.conf\"] |= sub(\"maxmemory [0-9a-z]+\"; \"maxmemory \"+\$m)' | kubectl apply -f - >/dev/null && kubectl -n \$N get cm hope-valkey-config -o jsonpath='{.data.valkey\\.conf}' | grep '^maxmemory '" 60; }
UP='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"2"},{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/memory","value":"3Gi"}]'
DOWN='[{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/cpu","value":"1"},{"op":"replace","path":"/spec/template/spec/containers/0/resources/limits/memory","value":"1Gi"}]'
RESTORED=0
restore() { [ $RESTORED = 1 ] && return; RESTORED=1; log "restore start"
  [ -n "${WDPID:-}" ] && kill $WDPID 2>/dev/null
  echo "pkill -f 'e4-probe-e9.mjs.*e6-' && echo probe-killed" | /root/gx.sh 630 30 | grep -v '^\[exit' | tee -a $L
  kc "kubectl -n \$N get networkchaos -o name 2>/dev/null | grep '/e6-' | xargs -r kubectl -n \$N delete | grep -c deleted; systemctl stop e6watch 2>/dev/null; echo chaos+watch-cleared" 60 | tee -a $L
  for i in $(seq 1 30); do m=$(vmem); set -- $m; [ -n "${1:-}" ] && [ "$1" -lt 400 ] && break; log "restore waits: primary used_memory ${1:-?} MB >= 400 (would not fit 512mb)"; sleep 20; done
  log "restore: used_memory ${1:-?} MB"; CMP 512mb | sed 's/^/cm: /' | tee -a $L
  kc "bash /root/e2d/e2d-failwatch.sh restore-e6 '$DOWN'" 1500 | tee -a $L
  kc "for p in 0 1 2; do echo \"hope-valkey-\$p \$(kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get maxmemory' </dev/null | tail -1) \$(kubectl -n \$N get pod hope-valkey-\$p -o jsonpath='{.spec.containers[0].resources.limits}')\"; done" 120 | tee -a $L
  kc "bash /root/lab-entitlement.sh clear 2>&1 | tail -1; bash /root/lab-settings.sh set stt.streaming.audioTrimIntervalS 30 2>&1 | tail -1
    kubectl -n \$N patch deploy hope-stt --type json -p '[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/resources/limits/memory\",\"value\":\"4Gi\"}]' >/dev/null && echo stt-mem-4Gi
    kubectl apply -f /root/e6-hpa-stt.saved.json 2>&1 | tail -1; kubectl apply -f /root/e6-hpa-api.saved.json 2>&1 | tail -1
    kubectl -n \$N scale deploy/hope-stt --replicas=2; kubectl -n \$N rollout restart deploy/hope-api >/dev/null
    kubectl -n \$N rollout status deploy/hope-stt --timeout=900s | tail -1; kubectl -n \$N rollout status deploy/hope-api --timeout=600s | tail -1
    kubectl -n \$N patch deploy hope-api --type json -p \"[{\\\"op\\\":\\\"replace\\\",\\\"path\\\":\\\"/spec/template/spec/affinity\\\",\\\"value\\\":\$(cat /root/e6-api-affinity.saved.json)}]\" >/dev/null && echo api-affinity-restored; kubectl -n \$N get hpa hope-stt hope-api --no-headers; kubectl -n \$N get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].resources.limits}'" 1500 | tee -a $L
  trim; log "restore done"; }
trap restore EXIT
log "E-6 r3 start; cases: $CASES"
while pgrep -f "e6-case.sh e6-podkill" >/dev/null; do sleep 5; done
t0=$(awk '/probe-started/{print int($1)}' /root/e6/e6-podkill/events.log | tail -1); t1=$(date +%s)
kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys e6-podkill (r2): /" | tee -a $L
kc "bash /root/e2d/e2d-silo-clean.sh" 300 | sed "s/^/recordings e6-podkill (r2): /" | tee -a $L
mv /root/e6/e6-podkill /root/e6/e6-podkill-r2
c=$(kc "for p in 0 1 2; do kubectl -n \$N exec hope-valkey-\$p -c valkey -- sh -c 'REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get maxmemory; REDISCLI_AUTH=\$(cat /valkey-users-secret/default) valkey-cli --no-auth-warning config get io-threads' </dev/null | tr '\n' ' '; kubectl -n \$N get pod hope-valkey-\$p -o jsonpath='{.spec.containers[0].resources.limits.cpu}'; echo; done
  echo stt=\$(kubectl -n \$N get pod -l app=hope-stt --no-headers | grep -c Running) api=\$(kubectl -n \$N get deploy hope-api -o jsonpath='{.status.readyReplicas}') ent=\$(bash /root/lab-entitlement.sh show 2>&1 | grep -o '\"maxConcurrentSessions\": [0-9]*' | grep -o '[0-9]*\$')" 120)
echo "$c" | sed 's/^/prep: /' | tee -a $L
[ $(echo "$c" | grep -c "1610612736 io-threads 1 2$") = 3 ] && echo "$c" | grep -q 'stt=3 api=3 ent=600' || { log "ERROR prep not in place: restoring"; exit 1; }
( while true; do m=$(vmem); set -- $m; if [ -n "${3:-}" ] && [ "$3" -ge 80 ]; then log "STOP Valkey $3 % >= 80: killing the probe"; echo "pkill -f 'e4-probe-e9.mjs.*e6-'" | /root/gx.sh 630 30 >/dev/null; touch /root/e6/stop; fi; sleep 10; done ) & WDPID=$!
for c in $CASES; do R=e6-$c
  trim; LVM_ONLY=1 LVM_STOP=86.5 /root/quiet.sh >/dev/null || { log "HOLD local-lvm >= 86.5 % before $R: ending"; exit 1; }
  log "valkey before $R: $(vmem) (used MB, max MB, %)"; log "run $R"
  STAGGER=450 bash /root/e6/e6-case.sh $R $c 300 110 115 300 >> $L 2>&1 || log "run $R exit $?"
  t0=$(awk '/probe-started/{print int($1)}' /root/e6/$R/events.log | tail -1); t1=$(awk '/ done$/{print int($1)}' /root/e6/$R/events.log | tail -1)
  log "valkey after $R (before cleanup): $(vmem)"
  kc "bash /root/e2d/e2d-keyclean.sh $((t0-300))-$((t1+60)) --delete" 900 | sed "s/^/valkey keys $R: /" | tee -a $L
  kc "bash /root/e2d/e2d-silo-clean.sh" 300 | sed "s/^/recordings $R: /" | tee -a $L
  [ -f /root/e6/stop ] && { log "STOP rule hit in $R: ending"; rm -f /root/e6/stop; break; }
done
log "E6-CASES-DONE"
