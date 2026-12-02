#!/bin/bash
# TASK-1184 W7 §3 step 7, part 1 (lab, Profile S): the out-of-band Jobs in scripts/bootstrap-cluster.sh's
# order, without Argo. Runs on lab-srv-1 (via gx.sh) with the repo at /root/lab/repo. Idempotent: a Job that
# already succeeded is skipped. hope-models-publish is skipped on purpose (synthetic STT needs no weights).
set -uo pipefail; exec 2>&1
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; N=hope-v2; O=/root/lab/repo/deployment/k8s/out-of-band
job() { local j=$1 f=$2 t=${3:-600}
  if [ "$(kubectl -n $N get job $j -o jsonpath='{.status.succeeded}' 2>/dev/null)" = 1 ]; then echo "$j: already complete"; return 0; fi
  kubectl -n $N apply -f $O/$f >/dev/null && kubectl -n $N wait --for=condition=complete job/$j --timeout=${t}s >/dev/null 2>&1
  if [ "$(kubectl -n $N get job $j -o jsonpath='{.status.succeeded}' 2>/dev/null)" = 1 ]; then echo "$j: complete"; else echo "$j: NOT complete"; kubectl -n $N logs job/$j --all-containers --tail=15 2>&1 | cut -c1-220; return 1; fi; }
kubectl -n $N delete ds node-exporter --ignore-not-found >/dev/null && echo "base node-exporter removed"
kubectl -n $N rollout status sts/hope-postgres --timeout=600s >/dev/null && echo "hope-postgres Ready"
job hope-postgres-bootstrap postgres-bootstrap.yaml 600 || exit 1
kubectl -n $N rollout status sts/hope-silo --timeout=300s >/dev/null && echo "hope-silo Ready"
job hope-minio-bootstrap minio-bootstrap.yaml 600 || exit 1
if kubectl -n $N get secret hope-pgbackrest-s3 >/dev/null 2>&1; then echo "hope-pgbackrest-s3 exists: skip pgbackrest-bootstrap"
else job hope-pgbackrest-bootstrap pgbackrest-bootstrap.yaml 300 && kubectl -n $N rollout restart sts/hope-postgres >/dev/null && kubectl -n $N rollout status sts/hope-postgres --timeout=600s >/dev/null && echo "hope-postgres restarted for the archive credential"; fi
job hope-mlflow-migrate mlflow-migrate.yaml 300 || true
echo "secrets now: $(kubectl -n $N get secret -o name | sed 's#secret/##' | tr '\n' ' ')"
