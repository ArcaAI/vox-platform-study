#!/bin/bash
# TASK-1184 E-7 CPU half (2026-11-25, build sha-6dee185f) = e18n4-chain.sh (2bec0212) with: watcher e7-watch.sh on lab-srv-2 (+nlp, tts,
# qdrant, mlflow, stt-batch-temporal); LM Studio restored to LMS_END (default 1 = the state before the run) instead of 0.
# TASK-1184 E-18 on Profile S (orchestrator-confirmed 2026-11-22): inference serving scale-out/failover with the REAL
# engine. gateway x2 + STT x2, one of each on lab-cpu-2 and lab-cpu-4 (w7/e18/pin.json); vLLM x2 (cap 32 fleet-wide);
# text x2 -> LM Studio x1 under a LIGHT text load through Traefik (C=2). Three runs, failure at +90 s:
#   gw    the hope-api pod with the most live sessions, force-deleted
#   stt   the hope-stt pod with the most sessions, force-deleted (also the D3 + W8 recheck under mixed load)
#   node  qm stop 623 (lab-cpu-4: gateway#2, STT#2 + collateral), qm start 60 s later
# Trimming OFF for the 0-acked-lost verifier, gated on STT's own applied line (#83), restored the same way after.
# No Redis key deletion: each run waits for Redis < 200 MB (streams expire). Valkey used_memory sampled every ~5 s
# (redis-mem.txt, peak logged per run). Sizing: 48 x 180 s untrimmed ~ 320 MB of 512 MB (orchestrator, option a). Runs on pve-node1.
# usage: e18-chain.sh [runs...]  (default: gw stt node)   env N (48), DUR (180), HOLD (240), TEXT_C (2), PROBE (e4-probe-edc.mjs;
# the W8 E1 repeat uses e4-probe-e1.mjs = vox-node @ dev-2.3 435e11026 with the ack-stall timeout)
# e18n2 (W8 E2/E3 node repeat, 2026-11-23): copy of e18-chain.sh (b390fa26) plus: run name e18-<run>$TAG; per-pod gateway
# /metrics every 2 s (gwscrape.sh, Prometheus scrapes hope-api through the Service = one random pod per 15 s); Prometheus
# range export of stt_gateway_audio_* over the run (hope-prom-range.py); e18n3 (OD-W7-41): also the Traefik JSON access log
# since the run start (traefik-access.log.gz); e18n4 (OD-W7-43): LMS (LM Studio replicas during the run, default 1; 0 = every
# text request is a 503 POOL_UNHEALTHY, a 5xx storm on the REST route) and TEXT_BACKOFF (text-load backoff after a failure, default 5 s); count of the WARN 'Audio ack lag is high' per api log.
set -euo pipefail
RUNS=${*:-gw stt node}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; N=${N:-48}; DUR=${DUR:-180}; HOLD=${HOLD:-240}; TC=${TEXT_C:-2}; PR=${PROBE:-e4-probe-edc.mjs}
log() { echo "$(date -u +%T) $*" | tee -a /root/e18-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
rc() { kc "kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning $1'" 40; }
trim() { local T=$1 i v   # as e4-final.sh: write, wait until the gateway SERVES it, restart STT, require STT's applied line
  kc "kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$T', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" 60
  for i in $(seq 1 40); do
    v=$(kc "P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o name | head -1); kubectl -n hope-v2 exec \$P -c stt -- python -c 'import asyncio; from stt.core.effective_config import get_effective_config_client as g; print(\"SERVED\", asyncio.run(g().get()).raw[\"settings\"][\"stt.streaming.audioTrimIntervalS\"][\"value\"])' 2>/dev/null | grep SERVED" 60 | awk '/^SERVED/{print $2}')
    awk -v a="${v:-x}" -v b="$T" 'BEGIN{exit !(a+0==b+0 && a!="x")}' && break; sleep 15; done
  log "trim $T: gateway serves ${v:-?} after $(( (i-1)*15 )) s"
  kc "kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 700
  # e7r2 (orchestrator 2026-11-25): poll EVERY STT pod for the applied line, up to 180 s after the rollout; record seconds per pod
  local R0 P0 p ok el; R0=$(date +%s); : > /tmp/e18-trim.txt
  P0=$(kc "kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{end}}{{end}}'" 30)
  for p in $P0; do ok=0
    while [ "$T" != 30 ] && [ $(( $(date +%s) - R0 )) -le 180 ]; do
      [ "$(kc "kubectl -n hope-v2 logs pod/$p -c stt | grep stt.control_plane.applied | grep -c audioTrimIntervalS" 30 | tr -d '\n ')" -ge 1 ] 2>/dev/null && { ok=1; break; }; sleep 5; done
    el=$(( $(date +%s) - R0 )); st=$(kc "kubectl -n hope-v2 get pod $p -o jsonpath='{.spec.nodeName} {.status.containerStatuses[?(@.name==\"stt\")].state.running.startedAt}'" 20 | tr -d '\n')
    echo "pod/$p applied: $ok after_rollout_s: $el node/started: $st" | tee -a /tmp/e18-trim.txt
    [ $ok = 1 ] || [ "$T" = 30 ] || kc "kubectl -n hope-v2 logs pod/$p -c stt; echo ==== describe; kubectl -n hope-v2 describe pod $p" 60 > /root/e7r-noapply-$p.log
  done; log "trim $T applied check: $(tr '\n' ';' < /tmp/e18-trim.txt)"
  if [ "$T" != 30 ] && grep -q 'applied: 0' /tmp/e18-trim.txt; then log "ERROR STT did not apply audioTrimIntervalS=$T: restoring trim 30 + unpin, then exit 1"; trim 30; unpin; exit 1; fi; }
placement() { kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready --no-headers" 30; }
pin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type strategic -p '$(sed "s/APP/$app/" /root/e18/pin.json | tr -d '\n')' >/dev/null && echo $app pinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 patch hpa hope-stt --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 scale deploy/hope-stt --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "pinned hope-api x2 + hope-stt x2 to lab-cpu-2/lab-cpu-4 (w7/e18/pin.json); hpa hope-api 2/2, hope-stt 2/2"; placement | tee -a /root/e18-changes.log; }
unpin() { local app
  for app in hope-api hope-stt; do kc "kubectl -n hope-v2 patch deploy $app --type json -p '$(tr -d '\n' < /root/e18/unpin.json)' >/dev/null && echo $app unpinned" 30; done
  kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1" 660
  log "unpinned hope-api/hope-stt (w7/e18/unpin.json); hpa hope-api 1/1 (hope-stt stays 2/2, as before E-18)"; placement | tee -a /root/e18-changes.log; }
lms() { kc "kubectl -n hope-v2 scale deploy/hope-lmstudio --replicas=$1 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-lmstudio --timeout=900s | tail -1" 960; log "hope-lmstudio replicas=$1"; }
prom() { kc "python3 /root/hope-prom.py --at $2 'sum by (service) (increase(vllm:e2e_request_latency_seconds_count{service=~\"hope-vllm-asr-gpu.*\"}[${3}s]))' 'histogram_quantile(0.95, sum by (le, service) (rate(vllm:e2e_request_latency_seconds_bucket{service=~\"hope-vllm-asr-gpu.*\"}[${3}s])))' 'max by (service) (max_over_time(vllm:num_requests_running{service=~\"hope-vllm-asr-gpu.*\"}[${3}s]))' 'max by (service) (max_over_time(vllm:num_requests_waiting{service=~\"hope-vllm-asr-gpu.*\"}[${3}s]))' 'max by (pod) (max_over_time(hope_gateway_sessions_active{state=\"live\"}[${3}s]))' 'max by (pod) (max_over_time(stt_streaming_sessions_active[${3}s]))' 'max_over_time(redis_memory_used_bytes[${3}s])' 'sum(increase(redis_errorstat_total{errorstat=\"OOM\"}[${3}s]))'" 240 | sed "s/^/[$1] /"; }
log "E-18 runs: $RUNS  N=$N DUR=$DUR HOLD=$HOLD TEXT_C=$TC"
pin
lms ${LMS:-1}
trim 0
rc 'config set latency-monitor-threshold 10' >/dev/null
for run in $RUNS; do
  case $run in gw) KT=gateway;; stt) KT=stt;; node) KT=node;; *) log "unknown run $run"; continue;; esac
  NAME=e18-$run${TAG:-}; D=/root/e4/$NAME; mkdir -p $D; log "=== $NAME target=$KT"
  /root/quiet.sh
  for i in $(seq 1 90); do m=$(rc "info memory" | awk -F: '/^used_memory:/{print int($2/1048576)}'); [ "${m:-999}" -lt 200 ] && break; sleep 60; done; log "redis used ${m} MB"
  rc 'config set latency-monitor-threshold 10' >/dev/null
  /root/gx.sh 610 120 < /root/w8-setup.sh | grep -v '^\[exit' > $D/setup.txt || true
  ( echo "## scripts (sha256)"; sha256sum /root/e18-chain.sh /root/e4-run.sh /root/lms-textload.sh /root/e18/pin.json /root/e18/unpin.json /root/quiet.sh | sed 's#/root/##'; echo "## run: N=$N audio_s=$DUR hold_s=$HOLD trim_s=0 stt=x2 gateway=x2 target=$KT first_kill_s=90 text_c=$TC probe=$PR"; echo "## placement"; placement; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) >> $D/setup.txt
  echo "systemctl reset-failed e18watch w8samp >/dev/null 2>&1; rm -f /root/e18-watch-$NAME.txt; systemd-run --quiet --collect --unit=e18watch /root/e7-watch.sh /root/e18-watch-$NAME.txt $(( DUR + HOLD + 420 )); systemd-run --quiet --collect --unit=w8samp /root/w8-sampler.sh /root/w8-sampler-$NAME.log $(( DUR + HOLD + 240 ))" | /root/gx.sh 611 30 >/dev/null
  echo "systemctl reset-failed e18text >/dev/null 2>&1; systemd-run --quiet --collect --unit=e18text --setenv=API_BASE=http://10.10.1.65/api/v1 --setenv=API_HOST=api.hope.invalid --setenv=BACKOFF_S=${TEXT_BACKOFF:-5} /bin/bash -c '/root/lms-textload.sh /root/e18-text-$NAME.jsonl $TC $(( DUR + 120 )) > /root/e18-text-$NAME.log 2>&1'" | /root/gx.sh 610 30 >/dev/null
  echo "systemctl reset-failed gwscrape >/dev/null 2>&1; systemd-run --quiet --collect --unit=gwscrape /root/gwscrape.sh /root/gwscrape-$NAME $(( DUR + HOLD + 900 )) 2" | /root/gx.sh 610 30 >/dev/null
  log "gateway scraper started (per pod, 2 s)"
  log "text load started (C=$TC, $(( DUR + 120 )) s, via Traefik)"
  ( while :; do echo "$(date +%s) $(rc 'info memory' | awk -F: '/^used_memory:/{printf "%d", $2/1048576}')"; sleep 5; done ) > $D/redis-mem.txt 2>/dev/null & MP=$!   # used_memory MB every ~5 s (peak per run)
  T0=$(date +%s)
  KILL_TARGET=$KT NODE_VMID=623 DOWN_S=60 AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-finals" HOLD=$HOLD \
    /root/e4-run.sh $NAME force $N $DUR 1 90 120 || log "WARN e4-run exit $?"
  T1=$(date +%s); kill $MP 2>/dev/null || true
  log "$NAME valkey used_memory peak $(awk '$2!=""{if($2>m)m=$2} END{print m}' $D/redis-mem.txt) MB (samples $(wc -l < $D/redis-mem.txt))"
  for i in $(seq 1 60); do echo "systemctl is-active -q e18text && echo run || echo done" | /root/gx.sh 610 15 | grep -q done && break; sleep 10; done
  echo "cat /root/e18-text-$NAME.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $D/text.jsonl || true
  echo "cat /root/e18-text-$NAME.log" | /root/gx.sh 610 30 | grep -v '^\[exit' > $D/text.txt || true
  echo "systemctl stop e18watch w8samp >/dev/null 2>&1; cat /root/e18-watch-$NAME.txt" | /root/gx.sh 611 60 | grep -v '^\[exit' > $D/watch.txt || true
  echo "cat /root/w8-sampler-$NAME.log" | /root/gx.sh 611 120 | grep -v '^\[exit' > $D/sampler.log || true
  PS=$(awk '/probe-started/{print int($1)}' $D/events.log | tail -1); PV=$(awk '/verify-start/{print int($1)}' $D/events.log | tail -1)
  TK=$(awk '/kill-1/{print int($1)}' $D/events.log | tail -1)
  { prom pre $TK $(( TK - PS )); prom post $PV $(( PV - TK )); } > $D/prom.txt 2>&1 || true
  rc "latency latest" > $D/latency-latest.txt || true
  kc "systemctl stop gwscrape; for i in \$(seq 1 30); do systemctl is-active -q gwscrape || break; sleep 2; done; python3 /root/hope-prom-range.py $(( T0 - 60 )) $(( T1 + 60 )) 5 /root/gwprom-$NAME.json '{__name__=~\"stt_gateway_audio_.*\"}' 'hope_gateway_sessions_active'; gzip -f /root/gwprom-$NAME.json; ls -la /root/gwscrape-$NAME.tsv.gz /root/gwprom-$NAME.json.gz" 300 > $D/gwprom.txt 2>&1 || true
  for f in gwscrape-$NAME.tsv.gz gwprom-$NAME.json.gz; do /root/gxfetch.sh 610 /root/$f $D/${f/-$NAME/} >> $D/gwprom.txt 2>&1 || log "WARN fetch $f"; done
  kc "mkdir -p /root/w8-logs/$NAME; for p in \$(kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-text)' -o name); do kubectl -n hope-v2 logs \$p --since=$(( T1 - T0 + 300 ))s 2>/dev/null | gzip > /root/w8-logs/$NAME/\${p#pod/}.log.gz; done; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do kubectl -n hope-v2 logs \$p -c stt --since=$(( T1 - T0 + 300 ))s > /tmp/e18.log 2>/dev/null; gzip -c /tmp/e18.log > /root/w8-logs/$NAME/\${p#pod/}.log.gz; echo \"== \$p\"; for m in 'Background inference failed' stt.vllm.connect_retry stt.vllm.read_timeout_retry stt.stream.session_claimed 'Session recovered' STT_SESSION_UNRECOVERABLE stt.stream.tail_wait_timeout 'Cadence-Fast punctuation unavailable' stt.streaming.punctuation.stood_down '\"level\":\"error\"'; do echo \"  \$(grep -c \"\$m\" /tmp/e18.log) \$m\"; done; grep stt.vllm.connect_retry /tmp/e18.log | grep -o '\"retry\":[0-9]*' | sort | uniq -c | sed 's/^/  connect_retry /'; done; rm -f /tmp/e18.log" 300 > $D/stt-counts.txt || true
  kc "for f in /root/w8-logs/$NAME/hope-api-*.log.gz; do echo \"\${f##*/} \$(zcat \$f | grep -c 'Audio ack lag is high')\"; done" 60 | grep -v '^\[exit' > $D/acklag-warn.txt || true
  kc "P=\$(kubectl -n kube-system get pod -l app.kubernetes.io/name=traefik --field-selector=status.phase=Running -o name | head -1); kubectl -n kube-system logs \$P --since=$(( $(date +%s) - T0 + 120 ))s | gzip > /root/traefik-$NAME.log.gz; ls -la /root/traefik-$NAME.log.gz" 120 > $D/traefik-fetch.txt 2>&1 || true
  /root/gxfetch.sh 610 /root/traefik-$NAME.log.gz $D/traefik-access.log.gz >> $D/traefik-fetch.txt 2>&1 || log "WARN fetch traefik log"
  kc "kubectl -n hope-v2 get pod -o wide --no-headers | awk '{print \$1, \$2, \$3, \$4, \$7}'" 60 > $D/pods-after.txt || true
  python3 /root/e4-resume-report.py $D > $D/resume-report.md 2>&1 || true
  grep -h TOTAL $D/verify.err 2>/dev/null | tail -1 | sed "s/^/$NAME verify: /" || true
  tail -1 $D/text.txt | sed "s/^/$NAME text: /"
  log "$NAME done"
  sleep 30
done
trim 30
lms ${LMS_END:-1}
unpin
log "E18-DONE"
