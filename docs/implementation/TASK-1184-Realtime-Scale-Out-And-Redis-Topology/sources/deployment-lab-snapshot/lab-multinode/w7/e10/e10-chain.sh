#!/bin/bash
# TASK-1184 E-10 over capacity (AC-5, plan row E-10), 2026-11-23. Runs on pve-node1.
# AC-5: at capacity a new session is refused explicitly (HTTP 429 + Retry-After on create, or a defined WS close code) and
# admitted sessions keep their latency. Caps are the governed settings stt.capacity.maxStreams (fleet, SYSTEM) and
# stt.capacity.perTenantMaxStreams (tenant -> SYSTEM), written through PUT admin/settings/registry/:key (e10-setting.py),
# then hope-stt restarted (it stays pinned to lab-cpu-2/3) and each STT pod's stt.control_plane.applied lines for the keys listed
# (a fresh `kubectl exec python get_settings()` does not run the control-plane pull and always shows 0: E-10 §3).
#   base   : caps 0/0,  N=10 sessions x DUR, no refusal expected (latency baseline)
#   cap    : fleet cap 10, N=12 -> 2 refused; e10-check.py (3 direct creates) at +40 s while the fleet is full
#   tenant : fleet 0, per-tenant cap 6 (SYSTEM default), N=8 -> 2 refused; e10-check.py at +40 s
#   restore: caps 0/0
# Probe e4-probe-e9.mjs --log-all via e4-run.sh (kills=0), trim as deployed. usage: e10-chain.sh [runs...]  env DUR (120) HOLD (60)
set -euo pipefail
RUNS=${*:-base cap tenant}; DUR=${DUR:-120}; HOLD=${HOLD:-60}; PR=e4-probe-e9.mjs; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a /root/e10-changes.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
setcap() { local F=$1 T=$2
  echo "python3 /root/e10-setting.py stt.capacity.maxStreams $F; python3 /root/e10-setting.py stt.capacity.perTenantMaxStreams $T" | /root/gx.sh 610 90 | grep -v '^\[exit' | tee -a /root/e10-changes.log
  kc "kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; sleep 15; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{.spec.nodeName}}{{\"\\n\"}}{{end}}{{end}}' | awk '{print \$1\"@\"\$2}'); do echo \"\$p applied: \$(kubectl -n hope-v2 logs \${p%@*} -c stt 2>/dev/null | grep stt.control_plane.applied | grep -oE 'stt.capacity.(maxStreams|perTenantMaxStreams)' | sort | uniq -c | tr '\\n' ' ')\"; done" 700 | tee -a /root/e10-changes.log
  log "caps set: fleet=$F tenant=$T"; }
log "E-10 runs: $RUNS DUR=$DUR HOLD=$HOLD"
for run in $RUNS; do
  NAME=e10-$run; D=/root/e4/$NAME; mkdir -p $D; log "=== $NAME"
  LVM_ONLY=1 /root/quiet.sh
  case $run in base) F=0; T=0; N=10;; cap) F=10; T=0; N=12;; tenant) F=0; T=6; N=8;; *) log "unknown $run"; continue;; esac
  setcap $F $T
  ( echo "## scripts (sha256)"; sha256sum /root/e10-chain.sh /root/e4-run.sh | sed 's#/root/##'; echo "e10-check.py: $(echo 'sha256sum /root/e10-check.py' | /root/gx.sh 630 20 | grep -v exit)"; echo "e10-setting.py: $(echo 'sha256sum /root/e10-setting.py' | /root/gx.sh 610 20 | grep -v exit)"; echo "## run: N=$N fleet_cap=$F tenant_cap=$T audio_s=$DUR hold_s=$HOLD"; echo "## host: $(pvesm status | awk '$1=="local-lvm"{print "local-lvm", $7}')" ) > $D/setup.txt
  if [ "$run" != base ]; then
    echo "systemctl reset-failed e10chk >/dev/null 2>&1; rm -f /root/$NAME-check.jsonl; systemd-run --quiet --collect --unit=e10chk --working-directory=/root /bin/bash -c 'sleep 40; set -a; . /root/lab-secrets/loadgen.env; set +a; python3 /root/e10-check.py /root/$NAME-check.jsonl $run 3 > /root/$NAME-check.out 2>&1'" | /root/gx.sh 630 30 >/dev/null
  fi
  AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=$PR PROBE_ARGS="--log-all" HOLD=$HOLD KILL_TARGET=none \
    /root/e4-run.sh $NAME force $N $DUR 0 90 120 || log "WARN e4-run exit $?"
  # e4-run stops at verify-start when trim is on (the server read-back fails), before the probe ends: wait for the probe unit
  for i in $(seq 1 120); do echo "systemctl is-active -q e4probe-$NAME && echo run || echo done" | /root/gx.sh 630 15 | grep -q done && break; sleep 10; done
  echo "cat /root/$NAME-check.jsonl 2>/dev/null" | /root/gx.sh 630 30 | grep -v '^\[exit' > $D/check.jsonl || true
  echo "gzip -c /opt/loadgen/results/e4-$NAME/probe.json | base64 -w0" | /root/gx.sh 630 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $D/probe.json.gz 2>/dev/null || true
  kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=$(( DUR + HOLD + 300 ))s 2>/dev/null | grep -iE 'capacity|429|STT_CAPACITY|1013' | cut -c1-400 | tail -20; done" 120 > $D/gateway-capacity-lines.txt || true
  kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o name); do echo \"== \$p\"; kubectl -n hope-v2 logs \$p -c stt --since=$(( DUR + HOLD + 300 ))s 2>/dev/null | grep -iE 'admission|capacity' | cut -c1-400 | tail -20; done" 120 > $D/stt-admission-lines.txt || true
  log "$NAME check: $(grep -o '"status": [0-9]*' $D/check.jsonl | tr '\n' ' ')"
  log "$NAME done"; sleep 20
done
setcap 0 0
log "E10-DONE"
