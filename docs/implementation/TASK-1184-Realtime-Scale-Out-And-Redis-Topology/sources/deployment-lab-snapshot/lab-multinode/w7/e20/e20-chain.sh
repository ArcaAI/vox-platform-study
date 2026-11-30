#!/bin/bash
# TASK-1184 E-20 (OD-W7-42, 2026-11-23): client-side text-generation integrity across connection drop and restore.
# Runs on pve-node1. Driver /root/e20drv.py on lab-srv-1 (C workers, half streaming, agent lab-e20-qwen-text = LM Studio
# Qwen3.5-2B, no fallbacks). gateway x2 pinned to lab-cpu-2/lab-cpu-4 (w7/e18/pin.json) for the run set, so a gateway kill or
# the node loss leaves one gateway. One fault per run at +FIRST s:
#   base | clientkill (driver shuts its own in-flight sockets at +FIRST and +FIRST+40) | netdrop10 / netdrop30 (iptables DROP
#   lab-srv-1 <-> Traefik VIP, both ways) | gw (force-delete one hope-api pod) | text (force-delete one hope-text pod) |
#   lms (rollout restart hope-lmstudio; Qwen is then re-loaded through the residency API) | node (qm stop 623, start 60 s later)
#   | hang (no driver load: e20-hang.py once per text pod, killing it 4 s into one stream; W8 F4 check)
# After each run: AiInferenceAttempt rows (service text) per POST correlation id = the side-effect count.
# usage: e20-chain.sh [runs...]   env C (4) DUR (120) FIRST (40) TAG
set -euo pipefail
RUNS=${*:-base clientkill netdrop10 netdrop30 gw text lms node}; C=${C:-4}; DUR=${DUR:-120}; FIRST=${FIRST:-40}
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; O=/root/e20${TAG:-}; mkdir -p $O
log() { echo "$(date -u +%T) $*" | tee -a $O/chain.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
pin() { local app=hope-api
  kc "kubectl -n hope-v2 patch deploy $app --type strategic -p '$(sed "s/APP/$app/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo $app pinned" 30
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660
  kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-text,hope-lmstudio)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready --no-headers" 30 | tee -a $O/chain.log; }
unpin() { kc "kubectl -n hope-v2 patch deploy hope-api --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null; kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660; log "unpinned hope-api, hpa 1/1"; }
qwen_ready() {  # wait until the agent answers 200 (Qwen loaded and the text pool healthy)
  for i in $(seq 1 60); do s=$(echo "timeout 60 python3 /root/e20drv.py /tmp/e20probe.jsonl 1 1 >/dev/null 2>&1; python3 -c \"import json;print([json.loads(l).get('outcome') for l in open('/tmp/e20probe.jsonl') if 'rid' in l][-1])\"" | /root/gx.sh 610 90 | grep -v '^\[exit' | tail -1); [ "$s" = complete ] && { log "qwen ready ($i)"; return 0; }; sleep 10; done; log "WARN qwen not ready"; return 1; }
log "E-20 runs: $RUNS  C=$C DUR=$DUR FIRST=$FIRST"
( sha256sum /root/e20-chain.sh | sed 's#/root/##'; echo "e20drv: $(echo 'sha256sum /root/e20drv.py' | /root/gx.sh 610 20 | grep -v exit)" ) > $O/setup.txt
pin; qwen_ready
for run in $RUNS; do
  N=e20-$run${TAG:-}; D=$O/$run; mkdir -p $D; log "=== $N"
  KA=""; [ "$run" = clientkill ] && KA="--kill-at $FIRST,$(( FIRST + 40 ))"
  echo "systemctl reset-failed e20drv >/dev/null 2>&1; rm -f /root/e20-$run.jsonl; systemd-run --quiet --collect --unit=e20drv /bin/bash -c 'python3 /root/e20drv.py /root/e20-$run.jsonl $C $DUR $KA > /root/e20-$run.log 2>&1'" | /root/gx.sh 610 30 >/dev/null
  T0=$(date +%s); log "$N driver started"; sleep $FIRST
  case $run in
    netdrop10|netdrop30) DS=${run#netdrop}; log "fault netdrop ${DS}s lab-srv-1 <-> 10.10.1.65"
      echo "systemctl reset-failed e20drop >/dev/null 2>&1; systemd-run --quiet --collect --unit=e20drop /bin/bash -c 'iptables -I OUTPUT 1 -d 10.10.1.65 -p tcp -j DROP; iptables -I INPUT 1 -s 10.10.1.65 -p tcp -j DROP; sleep $DS; iptables -D OUTPUT -d 10.10.1.65 -p tcp -j DROP; iptables -D INPUT -s 10.10.1.65 -p tcp -j DROP'" | /root/gx.sh 610 30 >/dev/null
      sleep $(( DS + 2 )); log "netdrop end, rules left $(echo 'iptables -S | grep -c 10.10.1.65' | /root/gx.sh 610 20 | grep -v exit | head -1)";;
    gw) V=$(kc "kubectl -n hope-v2 get pod -l app=hope-api --field-selector spec.nodeName=lab-cpu-4 -o name | head -1" 30 | head -1); log "fault gateway force-delete $V"; kc "kubectl -n hope-v2 delete $V --grace-period=0 --force >/dev/null 2>&1; echo ok" 60 >/dev/null;;
    text) V=$(kc "kubectl -n hope-v2 get pod -l app=hope-text -o name | head -1" 30 | head -1); log "fault text force-delete $V"; kc "kubectl -n hope-v2 delete $V --grace-period=0 --force >/dev/null 2>&1; echo ok" 60 >/dev/null;;
    lms) log "fault lmstudio rollout restart"; kc "kubectl -n hope-v2 rollout restart deploy/hope-lmstudio >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-lmstudio --timeout=900s | tail -1" 960 | tee -a $O/chain.log
      log "lmstudio back; re-load Qwen (gemma unloaded first, as in setup)"
      echo "set -a; . /root/lab-secrets/values.env; set +a; timeout 90 python3 /root/e20-fit.py \"\$BOOTSTRAP_SUPER_ADMIN_USERNAME\" \"\$BOOTSTRAP_SUPER_ADMIN_PASSWORD\" unload-gemma; timeout 360 python3 /root/e20-fit.py \"\$BOOTSTRAP_SUPER_ADMIN_USERNAME\" \"\$BOOTSTRAP_SUPER_ADMIN_PASSWORD\" load" | /root/gx.sh 610 500 | grep -v '^\[exit' | tee -a $O/chain.log;;
    node) log "fault node qm stop 623"; qm stop 623 >/dev/null 2>&1; log "node stopped"; sleep 60; qm start 623 >/dev/null 2>&1; log "node started"
      for i in $(seq 1 120); do r=$(kc "kubectl get node lab-cpu-4 --no-headers | awk '{print \$2}'" 15 | head -1); [ "$r" = Ready ] && break; sleep 3; done; log "node $r";;
    base|clientkill) :;;
    hang) log "hang repro: one stream per text pod, kill that pod at +4 s, watch 60 s (W8 F4: expect GENERATION_PRODUCER_LOST)"
      for v in 0 1; do kc "kubectl -n hope-v2 rollout status deploy/hope-text --timeout=300s | tail -1" 330 >/dev/null; sleep 10
        echo "timeout 120 python3 /root/e20-hang.py 4 60 $v > /root/e20-hang-$v${TAG:-}.out 2>&1; grep -E 'killed|lines after|line kinds|stream ended' /root/e20-hang-$v${TAG:-}.out; grep -E 'event: (error|done)|data: \\{\"code' /root/e20-hang-$v${TAG:-}.out | head -4" | /root/gx.sh 610 150 | grep -v '^\[exit' | tee -a $O/chain.log; done;;
  esac
  for i in $(seq 1 120); do echo "systemctl is-active -q e20drv && echo run || echo done" | /root/gx.sh 610 15 | grep -q done && break; sleep 5; done
  echo "systemctl is-active -q e20drv && { systemctl stop e20drv; echo STOPPED-STILL-RUNNING; } || true" | /root/gx.sh 610 30 | grep STOPPED && log "WARN $N driver still running after the wait: stopped (a hung request has no record)" || true
  echo "cat /root/e20-$run.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $D/driver.jsonl; echo "cat /root/e20-$run.log" | /root/gx.sh 610 30 | grep -v '^\[exit' > $D/driver.log
  log "$N $(tail -1 $D/driver.log)"
  # side effects: text attempt rows per POST correlation id (the logical request)
  python3 - $D/driver.jsonl > $D/cids.txt <<'PY'
import json, sys
rows = []
for l in open(sys.argv[1]):
    try: rows.append(json.loads(l))
    except Exception: pass   # a partial last line from a stopped driver
print('\n'.join(r['cid'] for r in rows if r.get('cid')))
PY
  CIDS=$(awk 'NF{printf "%s'"'"'%s'"'"'", (n++?",":""), $1}' $D/cids.txt)
  kc "kubectl -n hope-v2 exec -i hope-postgres-0 -- sh -c 'psql -U \"\$POSTGRES_USER\" -d hope -At -F\"|\"' <<'SQL'
select \"requestId\", count(*), string_agg(status||'/'||operation||'/'||tier||'.'||attempt, ',' order by \"startedAt\") from core.\"AiInferenceAttempt\" where service='text' and \"requestId\" in ($CIDS) group by 1;
select 'window', count(*) from core.\"AiInferenceAttempt\" where service='text' and \"agentSlug\"='lab-e20-qwen-text' and \"startedAt\" >= to_timestamp($T0) and \"startedAt\" < to_timestamp($(date +%s));
SQL" 120 > $D/side-effects.txt 2>&1 || true
  kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-text,hope-lmstudio)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready,RS:.status.containerStatuses[0].restartCount --no-headers" 30 > $D/pods-after.txt
  [ "$run" = node ] || [ "$run" = gw ] && { kc "kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 >/dev/null; }
  qwen_ready || true
  log "$N done"; sleep 15
done
unpin
log "E20-DONE"
