#!/bin/bash
# TASK-1184 E-15 C2 (lab-srv-1): valkey-benchmark XADD (256 B field, 100 000 requests, 50 clients, loopback) in each e15-vk pod,
# appendfsync everysec then always (always = per-ack fsync proxy for WAITAOF 1 0), 2 runs each, class order rotated. Prints CSV.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; V=$(head -c 192 /dev/urandom | base64 -w0 | cut -c1-256)
echo "mode,run,class,test,rps,avg_ms,min_ms,p50_ms,p95_ms,p99_ms,max_ms"
for m in everysec always; do for r in 1 2; do
  [ $r = 1 ] && ord="local r2 r1" || ord="r1 r2 local"
  for k in $ord; do
    out=$(kubectl -n e15 exec e15-vk-$k -- sh -c "valkey-cli config set appendfsync $m >/dev/null; valkey-cli del e15:s >/dev/null; valkey-cli bgrewriteaof >/dev/null; sleep 5; valkey-benchmark -n 100000 -c 50 --csv XADD e15:s '*' f $V" </dev/null 2>&1 | tail -1)
    echo "$m,$r,$k,$out"; done; done; done
for k in local r2 r1; do kubectl -n e15 exec e15-vk-$k -- sh -c "valkey-cli del e15:s; valkey-cli bgrewriteaof; sleep 3; du -sh /d/vk" </dev/null 2>&1 | tr '\n' ' ' | sed "s/^/cleanup $k: /"; echo; done
