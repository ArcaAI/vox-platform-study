#!/bin/bash
# TASK-1184 W7 E-4: Redis kill/restart on Profile S with live sessions (AC-3: 0 acked frames lost).
# Runs on pve-node1. usage: e4-run.sh <run-name> <kill9|force|graceful> [n=50] [duration-s=600] [kills=5] [first-at=90] [every=120]
# env PROBE (bundle in /opt/loadgen, default e4-probe.mjs = SDK as of dev-2.3 5138a9af8; e4-probe-w2d.mjs = vox-node @ bdc8e55d7), HOLD (probe hold, s), PROBE_ARGS (e.g. "--client gated --max-resume 600"). Preconditions (set once, recorded in E-4's file): audioDurabilityLevel=local, appendfsync everysec,
# trimming OFF so Redis keeps every audio entry for the verifier. The SYSTEM key stt.streaming.audioTrimIntervalS
# is NOT enough (caveat #42: SessionManager caches it before the control-plane pull); set
# STREAMING_AUDIO_TRIM_INTERVAL_S__MOVED_TO_CONTROL_PLANE=0 on hope-stt for the run and remove it after.
# kill9 = SIGKILL valkey-server from the NODE (PID 1 ignores SIGKILL from inside its own namespace);
# force = pod delete --grace-period=0 --force (new pod, new IP); graceful = pod delete.
# W8 acceptance (2026-11-22): KILL_TARGET=stt applies force/graceful to the hope-stt pod holding the most sessions
# (worker hash `active`); AGENT / AUDIO select the engine and audio (real engine: lab-realtime-transcription-vllm,
# speech/speech-0.wav). kills=0 runs the probe with no failure (a control).
# E-18 (2026-11-22): KILL_TARGET=gateway force-deletes the hope-api pod with the most live sessions (Prometheus
# hope_gateway_sessions_active{state="live"}; fallback: the pod on NODE_FALLBACK, default lab-cpu-4); KILL_TARGET=node runs
# `qm stop NODE_VMID` (default 623 = lab-cpu-4), `qm start` DOWN_S (default 60) s later, and waits for the node Ready.
# E-5: KILL_TARGET=rollout runs `kubectl rollout restart deploy/$ROLLOUT_DEPLOY` (default hope-api) and records the rollout time.
# e4-run-e19 (TASK-1184 E-19, 2026-11-23): + KILL_TARGET=netdrop: on lab-load (630) a self-removing iptables DROP of all
# TCP to AND from the Traefik VIP (10.10.1.65) for DROP_S seconds (default 10) at each kill time: a client network partition.
set -euo pipefail
LVM_ONLY=1 /root/quiet.sh   # local-lvm stop rule (caveat #64): exits 3 at >= 88 %, before anything is touched
KT=${KILL_TARGET:-redis}; AGENT=${AGENT:-realtime-transcription-en}; AUDIO=${AUDIO:-audio/synthetic-0.wav}
R=$1; MODE=$2; NS=${3:-50}; DUR=${4:-600}; KILLS=${5:-5}; FIRST=${6:-90}; EVERY=${7:-120}
D=/root/e4/$R; mkdir -p $D; ev() { echo "$(date -u +%s.%N | cut -c1-14) $*" | tee -a $D/events.log; }
K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
ev "run=$R target=$KT agent=$AGENT audio=$AUDIO probe=${PROBE:-e4-probe.mjs} args=${PROBE_ARGS:-} mode=$MODE n=$NS duration=$DUR kills=$KILLS first=$FIRST every=$EVERY"
# The probe runs as its own transient unit: started through the guest agent it would sit in qemu-guest-agent's cgroup,
# and an agent restart (unattended-upgrades did one mid-run, 2026-11-21) kills it.
echo "systemctl reset-failed e4probe-$R >/dev/null 2>&1; rm -rf /opt/loadgen/results/e4-$R; systemd-run --quiet --collect --unit=e4probe-$R --working-directory=/opt/loadgen /bin/bash -c 'set -a; . /root/lab-secrets/loadgen.env; set +a; export HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=$AGENT; exec /opt/node/bin/node ${PROBE:-e4-probe.mjs} --n $NS --duration-s $DUR --hold-s ${HOLD:-420} ${PROBE_ARGS:-} --out /opt/loadgen/results/e4-$R --audio $AUDIO > /opt/loadgen/results/e4-$R.log 2>&1'" | /root/gx.sh 630 30 >/dev/null 2>&1
ev "probe-started"
T0=$(date +%s); sleep $FIRST
sttvictim() { echo "$K; kubectl -n hope-v2 exec hope-redis-0 -c redis -- sh -c 'for k in \$(valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning --scan --pattern \"stt:worker:*\"); do echo \"\$(valkey-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning hget \$k active) \$k\"; done'" | /root/gx.sh 610 30 2>/dev/null | grep 'stt:worker:' | sort -rn | head -1 | sed -E 's/.*stt:worker:stt-//'; }
gwvictim() { echo "python3 /root/hope-prom.py 'max by (pod) (hope_gateway_sessions_active{state=\"live\"})'" | /root/gx.sh 610 60 2>/dev/null | grep -o "'pod': 'hope-api-[^']*'} [0-9.]*" | sed -E "s/'pod': '([^']*)'} /\\1 /" | sort -k2 -rn | head -1 | awk '{print $1}'; }
for k in $(seq 1 $KILLS); do
  if [ "$KT" = rollout ]; then   # E-5: rolling restart of ROLLOUT_DEPLOY (default hope-api) with its own strategy
    RD=${ROLLOUT_DEPLOY:-hope-api}
    echo "$K; kubectl -n hope-v2 get deploy $RD -o jsonpath='{.spec.replicas} {.spec.strategy}'; echo; kubectl -n hope-v2 get pod -l app=$RD -o wide --no-headers" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' | sed 's/^/rollout-before: /' >> $D/events.log
    ev "kill-$k rollout restart deploy/$RD"; echo "$K; kubectl -n hope-v2 rollout restart deploy/$RD >/dev/null; kubectl -n hope-v2 rollout status deploy/$RD --timeout=900s | tail -1" | /root/gx.sh 610 960 2>/dev/null | grep -v '^\[exit' | sed 's/^/rollout: /' >> $D/events.log
    ev "rollout-done-$k $RD"
    echo "$K; kubectl -n hope-v2 get pod -l app=$RD -o wide --no-headers" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' | sed 's/^/rollout-after: /' >> $D/events.log; continue
  fi
  if [ "$KT" = netdrop ]; then
    DS=${DROP_S:-10}; ev "kill-$k netdrop ${DS}s lab-load <-> 10.10.1.65"
    echo "systemctl reset-failed e19drop >/dev/null 2>&1; systemd-run --quiet --collect --unit=e19drop /bin/bash -c 'iptables -I OUTPUT 1 -d 10.10.1.65 -p tcp -j DROP; iptables -I INPUT 1 -s 10.10.1.65 -p tcp -j DROP; sleep $DS; iptables -D OUTPUT -d 10.10.1.65 -p tcp -j DROP; iptables -D INPUT -s 10.10.1.65 -p tcp -j DROP'; echo ok" | /root/gx.sh 630 30 >/dev/null 2>&1
    sleep $(( DS + 1 )); r=$(echo "iptables -S | grep -c 10.10.1.65" | /root/gx.sh 630 15 2>/dev/null | head -1); ev "netdrop-end-$k rules-left=$r"
    [ $k -lt $KILLS ] && sleep $(( T0 + FIRST + k*EVERY - $(date +%s) > 0 ? T0 + FIRST + k*EVERY - $(date +%s) : 0 ))
    continue
  fi
  if [ "$KT" = gateway ]; then
    echo "$K; kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' | sed 's/^/gateway-before: /' | tee -a $D/events.log >/dev/null
    V=$(gwvictim); src=prometheus
    [ -n "$V" ] || { V=$(echo "$K; kubectl -n hope-v2 get pod -l app=hope-api --field-selector spec.nodeName=${NODE_FALLBACK:-lab-cpu-4} -o name | head -1" | /root/gx.sh 610 30 2>/dev/null | grep -o 'hope-api-[^ ]*' | head -1); src=fallback; }
    [ -n "$V" ] || { ev "ERROR no gateway victim"; exit 1; }
    ev "kill-$k gateway force pod=$V source=$src"; echo "$K; kubectl -n hope-v2 delete pod $V --grace-period=0 --force >/dev/null 2>&1; echo deleted" | /root/gx.sh 610 60 >/dev/null 2>&1
    for i in $(seq 1 180); do r=$(echo "$K; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.status.readyReplicas}/{.spec.replicas}'" | /root/gx.sh 610 15 2>/dev/null | head -1); [ "${r%/*}" = "${r#*/}" ] && break; sleep 2; done
    ev "gateway-back-$k ready=$r"; continue
  fi
  if [ "$KT" = node ]; then
    VM=${NODE_VMID:-623}; case $VM in 620) NN=lab-cpu-1;; 621) NN=lab-cpu-2;; 622) NN=lab-cpu-3;; 623) NN=lab-cpu-4;; *) ev "ERROR node kill allowed on 620-623 only (got $VM)"; exit 1;; esac
    [ "$VM" = 621 ] && { ev "ERROR lab-cpu-2 holds Valkey/Traefik/Vault: never the E-18 node kill"; exit 1; }
    echo "$K; kubectl get pod -A -o wide --field-selector spec.nodeName=$NN --no-headers" | /root/gx.sh 610 30 2>/dev/null | grep -v '^\[exit' | awk '{print "node-pods-before:", $1, $2, $3}' >> $D/events.log
    ev "kill-$k node qm-stop $VM ($NN)"; qm stop $VM >/dev/null 2>&1; ev "node-stopped $VM"
    sleep ${DOWN_S:-60}; ev "qm-start $VM"; qm start $VM >/dev/null 2>&1; ev "node-started $VM"
    for i in $(seq 1 180); do r=$(echo "$K; kubectl get node $NN --no-headers | awk '{print \$2}'" | /root/gx.sh 610 15 2>/dev/null | head -1); [ "$r" = Ready ] && break; sleep 3; done
    ev "node-ready-$k $NN=$r"; continue
  fi
  if [ "$KT" = stt ]; then
    V=$(sttvictim); [ -n "$V" ] || { ev "ERROR no stt victim"; exit 1; }
    if [ "$MODE" = force ]; then ev "kill-$k stt force pod=$V"; echo "$K; kubectl -n hope-v2 delete pod $V --grace-period=0 --force >/dev/null 2>&1; echo deleted" | /root/gx.sh 610 60 >/dev/null 2>&1
    else ev "kill-$k stt graceful pod=$V"; echo "$K; kubectl -n hope-v2 delete pod $V --wait=false >/dev/null 2>&1; echo deleted" | /root/gx.sh 610 60 >/dev/null 2>&1; fi
    for i in $(seq 1 180); do r=$(echo "$K; kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.status.readyReplicas}/{.spec.replicas}'" | /root/gx.sh 610 15 2>/dev/null | head -1); [ "${r%/*}" = "${r#*/}" ] && break; sleep 2; done
    ev "stt-back-$k ready=$r"
    [ $k -lt $KILLS ] && sleep $(( T0 + FIRST + k*EVERY - $(date +%s) > 0 ? T0 + FIRST + k*EVERY - $(date +%s) : 0 ))
    continue
  fi
  if [ "$MODE" = kill9 ]; then
    NODE=$(echo "$K; kubectl -n hope-v2 get pod hope-redis-0 -o jsonpath='{.spec.nodeName}'" | /root/gx.sh 610 30 2>/dev/null | head -1)
    case $NODE in lab-cpu-1) VM=620;; lab-cpu-2) VM=621;; lab-cpu-3) VM=622;; lab-cpu-4) VM=623;; *) ev "ERROR unknown node $NODE"; exit 1;; esac
    ev "kill-$k kill9 node=$NODE"; echo "pkill -9 -x valkey-server && echo killed" | /root/gx.sh $VM 30 >/dev/null 2>&1
  elif [ "$MODE" = force ]; then ev "kill-$k force"; echo "$K; kubectl -n hope-v2 delete pod hope-redis-0 --grace-period=0 --force >/dev/null 2>&1; echo deleted" | /root/gx.sh 610 60 >/dev/null 2>&1
  else ev "kill-$k graceful"; echo "$K; kubectl -n hope-v2 delete pod hope-redis-0 --wait=false >/dev/null 2>&1; echo deleted" | /root/gx.sh 610 60 >/dev/null 2>&1; fi
  for i in $(seq 1 120); do r=$(echo "$K; kubectl -n hope-v2 exec hope-redis-0 -- sh -c 'redis-cli -a \"\$REDIS_PASSWORD\" --no-auth-warning ping' 2>/dev/null" | /root/gx.sh 610 15 2>/dev/null); [ "$r" = PONG ] && break; sleep 1; done
  ev "redis-back-$k ping=$r"
  [ $k -lt $KILLS ] && sleep $(( T0 + FIRST + k*EVERY - $(date +%s) > 0 ? T0 + FIRST + k*EVERY - $(date +%s) : 0 ))
done
# all sessions streamed (stagger NS*0.1 s + flush) -> verify inside the probe hold (HOLD, default 420 s), before finalize
sleep $(( T0 + DUR + NS/10 + 30 - $(date +%s) > 0 ? T0 + DUR + NS/10 + 30 - $(date +%s) : 0 ))
ev "verify-start (sessions holding)"
echo "cat /opt/loadgen/results/e4-$R/probe.json" | /root/gx.sh 630 60 > $D/probe-pre.json 2>/dev/null
/root/push.sh 610 /root/e4-$R-probe.json < $D/probe-pre.json >/dev/null
echo "$K; python3 /root/e4-verify.py /root/e4-$R-probe.json" | /root/gx.sh 610 400 > $D/verify.json 2>$D/verify.err || true
ev "verify-end"
for i in $(seq 1 120); do echo "systemctl is-active -q e4probe-$R && echo run || echo done" | /root/gx.sh 630 15 2>/dev/null | grep -q done && break; sleep 10; done
ev "probe-done"
echo "tail -n 3 /opt/loadgen/results/e4-$R.log; cat /opt/loadgen/results/e4-$R/probe.json" | /root/gx.sh 630 60 > $D/probe-out.txt 2>/dev/null
echo "cat /opt/loadgen/results/e4-$R/probe.json" | /root/gx.sh 630 60 > $D/probe.json 2>/dev/null
T1=$(date +%s); (echo "Q_END=$T1 Q_WIN=$(( (T1-T0)/60 + 2 ))m"; cat /root/etcd-control.sh) | /root/gx.sh 611 60 > $D/etcd.txt 2>/dev/null
pvesm status | grep local-lvm > $D/local-lvm.txt
/root/resources-export.sh $D/resources $T0 $T1 | tee -a $D/events.log   # OD-W7-17
ev "done"
