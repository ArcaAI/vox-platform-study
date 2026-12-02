#!/bin/bash
# TASK-1184 E-8 partition gateway <-> Valkey (AC-6, plan row E-8, + the E-19 §5.3 readiness gap), 2026-11-24. Runs on pve-node1.
# AC-6: while Redis stalls the gateway keeps receiving audio, its memory stays bounded, and a session sheds explicitly (close code
# + client replay), never silently.
# Per run D in (30 120 300) s:
#   hope-api x2 (hpa 2/2); VICTIM = one gateway pod (by name), the other gateway stays healthy.
#   main probe: N=20 sessions x (60 + D + 120) s of speech-0.wav, e4-probe-e9.mjs --log-all, via e4-run.sh (kills 0), hold 60 s
#   +60 s: NetworkChaos partition VICTIM <-> app=hope-redis, direction both, duration D (Chaos Mesh recovers it on its own)
#   +60 + D/2 s: a second probe, N=6 x 20 s (hold 10): its creates and sockets land on both gateways, so a create routed to the
#   partitioned (still Ready?) gateway shows the readiness gap
#   e8-sampler.sh on lab-srv-1: Ready condition + cgroup memory of each gateway pod and Valkey memory/clients every 2 s
# After: the chaos object is deleted, gateway logs (shed / Redis errors) kept, verdict client-side (sent = acked, finals holes).
# r4 (2026-11-25, sha-6dee185f, check of 9732873c8 = the 96 s hand-over): e8-chain.sh + the victim's full log saved per run.
# usage: e8-chain.sh [D...]   (default 30 120 300)
set -euo pipefail
DS=${*:-30 120 300}; N=${N:-20}; PR=e4-probe-e9.mjs; SFX=${SFX:-}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e8-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
log "E-8 runs: D=$DS N=$N"
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a /root/e8-changes.log
for D in $DS; do
  NAME=e8$SFX-d$D; DIR=/root/e4/$NAME; mkdir -p $DIR; log "=== $NAME"
  LVM_ONLY=1 /root/quiet.sh
  kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-redis,hope-stt)' -o wide --no-headers | awk '{print \$1, \$6, \$7}'" 30 | tee $DIR/pods-before.txt | tee -a /root/e8-changes.log
  V=$(awk '/^hope-api/{print $1; exit}' $DIR/pods-before.txt); VIP=$(awk -v v=$V '$1==v{print $2}' $DIR/pods-before.txt)
  DUR=$(( 60 + D + 120 ))
  ( echo "## scripts (sha256)"; sha256sum /root/e8-chain.sh /root/e4-run.sh | sed 's#/root/##'; echo "e8-sampler.sh: $(echo 'sha256sum /root/e8-sampler.sh' | /root/gx.sh 610 20 | grep -v exit)"; echo "## run: N=$N audio_s=$DUR partition_s=$D at +60 victim=$V ($VIP)"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) > $DIR/setup.txt
  echo "systemctl reset-failed e8samp >/dev/null 2>&1; rm -f /root/$NAME-sampler.txt; systemd-run --quiet --collect --unit=e8samp /root/e8-sampler.sh /root/$NAME-sampler.txt $(( DUR + 200 ))" | /root/gx.sh 610 30 >/dev/null
  AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-all" HOLD=60 KILL_TARGET=none \
    /root/e4-run.sh $NAME force $N $DUR 0 90 120 > $DIR/e4-run.out 2>&1 &
  RP=$!; T0=$(date +%s); sleep 60
  cat > $DIR/chaos.yaml <<Y
apiVersion: chaos-mesh.org/v1alpha1
kind: NetworkChaos
metadata: {name: $NAME, namespace: hope-v2}
spec:
  action: partition
  mode: all
  selector: {pods: {hope-v2: [$V]}}
  direction: both
  target: {mode: all, selector: {namespaces: [hope-v2], labelSelectors: {app: hope-redis}}}
  duration: "${D}s"
Y
  /root/push.sh 610 /root/$NAME-chaos.yaml < $DIR/chaos.yaml >/dev/null
  TC=$(date +%s.%N | cut -c1-14); kc "kubectl apply -f /root/$NAME-chaos.yaml" 30 | tee -a /root/e8-changes.log; echo "$TC" > $DIR/chaos-start.txt
  log "$NAME partition $V ($VIP) <-> hope-redis for ${D}s at $TC"
  sleep $(( D / 2 ))
  echo "systemctl reset-failed e4probe-$NAME-mid >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$NAME-mid; systemd-run --quiet --collect --unit=e4probe-$NAME-mid --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; exec /opt/node/bin/node $PR --n 6 --duration-s 20 --hold-s 10 --log-all --out /opt/loadgen/results/e4-$NAME-mid --audio speech/speech-0.wav > /opt/loadgen/results/e4-$NAME-mid.log 2>&1'" | /root/gx.sh 630 30 >/dev/null
  log "$NAME mid-window probe (N=6 x 20 s) started"
  sleep $(( D - D / 2 + 5 ))
  kc "kubectl -n hope-v2 get networkchaos $NAME -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}'" 30 | sed "s/^/$NAME chaos after: /" | tee -a /root/e8-changes.log
  wait $RP || log "WARN e4-run exit $?"
  for i in $(seq 1 120); do echo "systemctl is-active -q e4probe-$NAME && echo run || echo done" | /root/gx.sh 630 15 | grep -q done && break; sleep 10; done
  kc "kubectl -n hope-v2 delete networkchaos $NAME --ignore-not-found" 30 | tee -a /root/e8-changes.log
  echo "systemctl stop e8samp; cat /root/$NAME-sampler.txt" | /root/gx.sh 610 60 | grep -v '^\[exit' > $DIR/sampler.txt
  for f in e4-$NAME e4-$NAME-mid; do echo "gzip -c /opt/loadgen/results/$f/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $DIR/$f-probe.json.gz 2>/dev/null || true; echo "cat /opt/loadgen/results/$f.log" | /root/gx.sh 630 30 | grep -v '^\[exit' > $DIR/$f-probe.log || true; done
  kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do echo \"== \$p\"; kubectl -n hope-v2 logs \$p --since=$(( $(date +%s) - T0 + 120 ))s 2>/dev/null | grep -E '\"level\":\"(warn|error)\"' | grep -oE '\"message\":\"[^\"]{0,100}\"' | sort | uniq -c | sort -rn | head -15; done" 120 > $DIR/gateway-warn-summary.txt || true
  kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=$(( $(date +%s) - T0 + 120 ))s 2>/dev/null | gzip > /tmp/x.gz; echo \"\${p#pod/} \$(zcat /tmp/x.gz | wc -l)\"; done" 120 > $DIR/gateway-log-lines.txt || true
  kc "kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers" 30 > $DIR/pods-after.txt
  # r4 (9732873c8 check): the victim's FULL log (info-level hand-over lines), fetched before the HPA restore removes the pod
  kc "kubectl -n hope-v2 logs $V -c api --since=$(( $(date +%s) - T0 + 120 ))s 2>/dev/null | gzip > /root/$NAME-victim-full.log.gz; ls -la /root/$NAME-victim-full.log.gz" 120 >> $DIR/gateway-log-lines.txt || true
  /root/gxfetch.sh 610 /root/$NAME-victim-full.log.gz $DIR/victim-full.log.gz >> $DIR/gateway-log-lines.txt 2>&1 || log "WARN fetch victim log"
  # E-8 r2 (OD-W7-45): the victim's readiness / Redis-reachability lines with timestamps, and its probe events
  kc "kubectl -n hope-v2 logs $V -c api --since=$(( $(date +%s) - T0 + 120 ))s 2>/dev/null | grep -i -E 'unreachable|readiness|ready|redis (is|link|connection)|fail.?fast|503' | cut -c1-400" 120 > $DIR/victim-readiness-lines.txt || true
  kc "kubectl -n hope-v2 get events --field-selector involvedObject.name=$V -o custom-columns=T:.lastTimestamp,F:.firstTimestamp,R:.reason,C:.count,M:.message --no-headers" 30 > $DIR/victim-events.txt || true
  log "$NAME main: $(tail -1 $DIR/e4-$NAME-probe.log 2>/dev/null | cut -c1-160)"
  log "$NAME mid:  $(tail -1 $DIR/e4-$NAME-mid-probe.log 2>/dev/null | cut -c1-160)"
  log "$NAME done"; sleep 30
done
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a /root/e8-changes.log
log "E8-DONE"
