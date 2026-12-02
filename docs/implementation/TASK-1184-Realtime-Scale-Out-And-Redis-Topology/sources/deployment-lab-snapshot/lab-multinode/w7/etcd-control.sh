#!/bin/bash
# TASK-1184 W7 control metric for every lab experiment (D-E0-3, OD-W7-6). Runs on a lab server
# (via gx.sh), reads the lab kube-prometheus-stack through the API server service proxy.
# Prepend: Q_END=<run end, epoch s> Q_WIN=<run length, e.g. 12m>.
# Re-run rule (OD-W7-6): p99 > 50 ms on any member, or a leader change the run did not cause.
# promq.sh: prepend Q_END (epoch s) and Q_WIN (e.g. 15m); prints instance value pairs
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
P=/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query
q() { kubectl get --raw "$P?query=$(python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))' "$1")&time=$Q_END" | python3 -c 'import json,sys; [print(r["metric"].get("instance","-"), r["value"][1]) for r in json.load(sys.stdin)["data"]["result"]]'; }
echo "--- wal fsync p99 [$Q_WIN]"; q "histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[$Q_WIN])))"
echo "--- wal fsync p50 [$Q_WIN]"; q "histogram_quantile(0.5, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[$Q_WIN])))"
echo "--- backend commit p99 [$Q_WIN]"; q "histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_backend_commit_duration_seconds_bucket[$Q_WIN])))"
echo "--- leader changes [$Q_WIN]"; q "increase(etcd_server_leader_changes_seen_total[$Q_WIN])"
