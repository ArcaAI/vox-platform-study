#!/bin/bash
# TASK-1184 W8 E4/E5 hold tests (orchestrator, 2026-11-23), no failure injected. Runs on pve-node1.
#   A: 8 sessions, e4-probe-e4.mjs (vox-node 3b35a9546: audio held until `ready`), 20 s audio + 25 s hold
#   B: 4 sessions, e4-probe-e2.mjs (vox-node 99a32863a: connect() resolves on WS open, audio sent at once = old client)
# Trimming OFF (same trim() as e18n2-chain.sh) so verify sees every frame; verify runs inside the hold (~+32 s after the
# last session's first frame, after the 10 s ack-stall point, before finalize). Per-pod gateway /metrics (prehandshake +
# ack counters) snapshot before and after each test. Restores trim 30 at the end. usage: e4e5-hold.sh <out dir>
set -euo pipefail; O=$1; mkdir -p $O; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $O/hold.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
trim() { local T=$1 i v
  kc "kubectl -n hope-v2 exec hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -c \"update core.\\\"GlobalSetting\\\" set value='$T', \\\"updatedAt\\\"=now() where key='stt.streaming.audioTrimIntervalS' and \\\"tenantId\\\"='00000000-0000-0000-0000-000000000000' returning key, value\"" 60
  for i in $(seq 1 40); do
    v=$(kc "P=\$(kubectl -n hope-v2 get pod -l app=hope-stt -o name | head -1); kubectl -n hope-v2 exec \$P -c stt -- python -c 'import asyncio; from stt.core.effective_config import get_effective_config_client as g; print(\"SERVED\", asyncio.run(g().get()).raw[\"settings\"][\"stt.streaming.audioTrimIntervalS\"][\"value\"])' 2>/dev/null | grep SERVED" 60 | awk '/^SERVED/{print $2}')
    awk -v a="${v:-x}" -v b="$T" 'BEGIN{exit !(a+0==b+0 && a!="x")}' && break; sleep 15; done
  log "trim $T: served ${v:-?} after $(( (i-1)*15 )) s"
  kc "kubectl -n hope-v2 rollout restart deploy/hope-stt >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-stt --timeout=600s | tail -1; sleep 20; for p in \$(kubectl -n hope-v2 get pod -l app=hope-stt -o go-template=\"{{range .items}}{{if not .metadata.deletionTimestamp}}pod/{{.metadata.name}} {{end}}{{end}}\"); do echo \"\$p applied: \$(kubectl -n hope-v2 logs \$p -c stt | grep stt.control_plane.applied | grep -c audioTrimIntervalS)\"; done" 700 | tee -a $O/hold.log > /tmp/hold-trim.txt
  if [ "$T" != 30 ] && grep -q 'applied: 0' /tmp/hold-trim.txt; then log "ERROR STT did not apply audioTrimIntervalS=$T"; exit 1; fi; }
gwm() { kc "i=0; for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o go-template='{{range .items}}{{if not .metadata.deletionTimestamp}}{{.metadata.name}} {{end}}{{end}}'); do port=\$((19300+i)); i=\$((i+1)); kubectl -n hope-v2 port-forward pod/\$p \$port:8868 >/dev/null 2>&1 & pf=\$!; sleep 2; curl -s -m5 http://127.0.0.1:\$port/metrics | grep -E '^(stt_gateway_prehandshake_|stt_gateway_audio_ack_sent_total|stt_gateway_audio_ingest_dropped_total|hope_gateway_sessions_active)' | sed \"s/^/\$p /\"; kill \$pf; done" 60; }
trap 'log "EXIT trap: restoring trim 30"; trim 30 || true' EXIT
log "hold tests start; placement:"; kc "kubectl -n hope-v2 get pod -l 'app in (hope-api,hope-stt)' -o custom-columns=P:.metadata.name,N:.spec.nodeName,R:.status.containerStatuses[0].ready,I:.status.containerStatuses[0].imageID --no-headers | sed -E 's/(sha256:.{8})[0-9a-f]*/\1/; s#[^ ]*@##'" 30 | tee -a $O/hold.log
trim 0
for t in "A 8 e4-probe-e4.mjs" "B 4 e4-probe-e2.mjs"; do
  set -- $t; T=$1; NS=$2; PR=$3; D=$O/$T; mkdir -p $D
  gwm > $D/gw-before.txt; log "[$T] gw before: $(grep -c . $D/gw-before.txt) lines"
  echo "systemctl reset-failed holdp >/dev/null 2>&1; cd /opt/loadgen; rm -rf results/hold-$T; systemd-run --quiet --collect --unit=holdp --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=lab-realtime-transcription-vllm; exec /opt/node/bin/node $PR --n $NS --duration-s 20 --hold-s 25 --log-finals --out results/hold-$T --audio speech/speech-0.wav > results/hold-$T.log 2>&1'; sha256sum $PR | cut -c1-16" | /root/gx.sh 630 30 | grep -v '^\[exit' | sed "s/^/[$T] $PR sha256 /" | tee -a $O/hold.log
  T0=$(date +%s); log "[$T] probe started n=$NS"
  sleep $(( 20 + NS/10 + 12 + 5 ))
  log "[$T] verify-start (holding)"; echo "cat /opt/loadgen/results/hold-$T/probe.json" | /root/gx.sh 630 60 | grep -v '^\[exit' > $D/probe-pre.json
  /root/push.sh 610 /root/hold-$T-probe.json < $D/probe-pre.json >/dev/null
  echo "$K; python3 /root/e4-verify.py /root/hold-$T-probe.json" | /root/gx.sh 610 120 > $D/verify.json 2>$D/verify.err || true
  log "[$T] verify-end $(grep TOTAL $D/verify.err | tail -1)"
  for i in $(seq 1 40); do echo "systemctl is-active -q holdp && echo run || echo done" | /root/gx.sh 630 15 | grep -q done && break; sleep 5; done
  echo "tail -2 /opt/loadgen/results/hold-$T.log" | /root/gx.sh 630 30 | grep -v '^\[exit' | sed "s/^/[$T] probe: /" | tee -a $O/hold.log
  echo "cat /opt/loadgen/results/hold-$T/probe.json" | /root/gx.sh 630 60 | grep -v '^\[exit' > $D/probe.json
  gwm > $D/gw-after.txt; log "[$T] gw after: $(grep -c . $D/gw-after.txt) lines"
  python3 - $D/probe.json $T0 <<'PY' | tee -a $O/hold.log
import json, sys
P = json.load(open(sys.argv[1]))['sessions']; T = sys.argv[1].split('/')[-2]
lc = sum(len(s.get('localCloses') or []) for s in P); f4504 = sum(1 for s in P for c in (s.get('localCloses') or []) if c.get('code') == 4504)
sc = [c.get('code') for s in P for c in (s.get('sdkCloses') or [])]
print('[%s] sessions %d finished %d framesSent %d maxAck==framesSent %d/%d opens %d resumes %d local closes %d (4504: %d) sdk closes %s errors %d' % (
  T, len(P), sum(1 for s in P if s.get('finished')), sum(s['framesSent'] for s in P), sum(1 for s in P if s['maxAck'] == s['framesSent']), len(P),
  sum(len(s.get('opens') or []) for s in P), sum(len(s.get('resumes') or []) for s in P), lc, f4504, sc, sum(len(s.get('errors') or []) for s in P)))
PY
  rm -f /tmp/hold-trim.txt; echo "rm -rf /opt/loadgen/results/hold-$T /opt/loadgen/results/hold-$T.log" | /root/gx.sh 630 30 >/dev/null; echo "rm -f /root/hold-$T-probe.json" | /root/gx.sh 610 30 >/dev/null
  sleep 20
done
trap - EXIT; trim 30; log "HOLD-DONE"
