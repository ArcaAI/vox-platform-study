#!/bin/bash
# TASK-1184 E-13 (F-E13-2: targeted apply, not `-k hope-m-valkey-cluster`), lab-srv-1. Lab only.
#   up   : apply ../../valkey-cluster/valkey-cluster.yaml (pushed as /root/e13/valkey-cluster.yaml), wait for NP (9) Ready pods, the create
#          Job and cluster_state:ok (r9, OD-W7-65: 3 primaries x 2 replicas); save the live platform ConfigMap; set REDIS_MODE=cluster
#          and the NP seeds in it; rollout-restart the Redis clients (NOT vLLM: owner, stays on Sentinel; NOT hope-stt-worker: 0 replicas, its
#          Dramatiq worker refuses cluster mode); wait for every rollout.
#   down : restore the saved ConfigMap data; rollout-restart the same clients; wait; then delete the Cluster objects and PVCs.
#   show : cluster nodes / info.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; D=/root/e13; mkdir -p $D
CM=$(kubectl -n $N get deploy hope-api -o json | jq -r '[.spec.template.spec.containers[0].envFrom[].configMapRef.name // empty | select(startswith("hope-platform-config"))][0]')
CLIENTS="hope-api hope-checkpoint-worker hope-model-publisher hope-stt hope-stt-batch-temporal hope-guardrail hope-harness-worker hope-nlp hope-text hope-tts"
NP=${NP:-9}
SEEDS=$(for i in $(seq 0 $((NP - 1))); do printf "hope-valkey-cluster-%s.hope-valkey-cluster-hl:6379," $i; done | sed "s/,$//")
t() { date -u +%T; }
show() { kubectl -n $N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info | grep -E "^cluster_(state|slots_assigned|size|known_nodes)"; valkey-cli --no-auth-warning cluster nodes' </dev/null | awk '{split($2,a,","); h=a[2]; sub(/\..*/,"",h); if (NF>=8) print substr($1,1,8), h, $3, substr($4,1,8), $8, $9, $10, $11; else print}'
  kubectl -n $N get pod -l app=hope-valkey-cluster -o wide --no-headers | awk '{print $1, $2, $3, $7}'; }
restart() { for d in $CLIENTS; do kubectl -n $N rollout restart deploy/$d >/dev/null && echo "$(t) restarted $d"; done
  for d in $CLIENTS; do echo "$(t) $d $(kubectl -n $N rollout status deploy/$d --timeout=900s 2>&1 | tail -1)"; done; }
case $1 in
up)
  echo "$(t) platform ConfigMap $CM"; kubectl -n $N get cm $CM -o json > $D/platform-cm.saved.json
  jq -r '.data | to_entries[] | select(.key|test("REDIS")) | "saved \(.key)=\(.value)"' $D/platform-cm.saved.json
  kubectl -n $N apply -f $D/valkey-cluster.yaml
  for i in $(seq 1 90); do r=$(kubectl -n $N get pod -l app=hope-valkey-cluster --no-headers 2>/dev/null | grep -c ' 1/1 '); [ "$r" = $NP ] && break; sleep 5; done; echo "$(t) cluster pods ready $r/$NP"
  kubectl -n $N wait --for=condition=complete job/hope-valkey-cluster-create --timeout=300s; kubectl -n $N logs job/hope-valkey-cluster-create | tail -8
  show; ok=$(kubectl -n $N exec hope-valkey-cluster-0 -c valkey -- sh -c 'valkey-cli --no-auth-warning cluster info' </dev/null | grep -c '^cluster_state:ok')
  [ "$ok" = 1 ] || { echo "$(t) ERROR cluster not ok: clients NOT switched"; exit 1; }
  kubectl -n $N patch cm $CM --type merge -p "{\"data\":{\"REDIS_MODE\":\"cluster\",\"REDIS_ENDPOINTS\":\"$SEEDS\"}}" >/dev/null && echo "$(t) $CM: REDIS_MODE=cluster, $NP seeds"
  restart ;;
down)
  [ -s $D/platform-cm.saved.json ] || { echo "ERROR no saved ConfigMap"; exit 1; }
  jq '{data: .data}' $D/platform-cm.saved.json > $D/cm-data.json
  kubectl -n $N patch cm $CM --type merge --patch-file $D/cm-data.json >/dev/null && echo "$(t) $CM data restored: $(kubectl -n $N get cm $CM -o json | jq -r '.data.REDIS_MODE')"
  restart
  [ "${KEEP_CLUSTER:-0}" = 1 ] && { echo "$(t) KEEP_CLUSTER=1: cluster objects kept"; exit 0; }
  kubectl -n $N delete job hope-valkey-cluster-create --ignore-not-found; kubectl -n $N delete sts hope-valkey-cluster --wait=true --ignore-not-found
  kubectl -n $N delete pdb hope-valkey-cluster --ignore-not-found; kubectl -n $N delete svc hope-valkey-cluster-hl --ignore-not-found; kubectl -n $N delete cm hope-valkey-cluster-conf --ignore-not-found
  for i in $(seq 0 8); do kubectl -n $N delete pvc data-hope-valkey-cluster-$i --ignore-not-found; done
  echo "$(t) left: $(kubectl -n $N get all,pvc,cm,pdb -l app=hope-valkey-cluster --no-headers 2>/dev/null | wc -l) objects; pvc $(kubectl -n $N get pvc --no-headers | grep -c valkey-cluster)" ;;
show) show ;;
esac
