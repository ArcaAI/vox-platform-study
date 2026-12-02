#!/bin/bash
# TASK-1184 E-5 v3b caveat #90 (2026-11-23): like e5v3-dup.sh, but each kill is a SIGKILL of the victim gateway pod's api
# process FROM ITS NODE (crictl inspect -> host pid -> kill -9), so a request Traefik already forwarded is broken mid-request
# (v3a showed a --force --grace-period=0 pod delete lets NestJS drain it). The driver (e5-dup.py, KILL=external) holds 4 slow
# POSTs half-sent per round, writes /tmp/e5d-ready-<r> (victim name); this script kills and writes /tmp/e5d-killed-<r>.
# Runs on pve-node1. usage: e5v3-dup-k9.sh   env ROUNDS (3) SLOW (4) HOLD (1.0)
set -euo pipefail
O=/root/e5v3/dupk9; mkdir -p $O; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; R=${ROUNDS:-3}
log() { echo "$(date -u +%T.%3N) $*" | tee -a $O/dup.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
vmid() { case $1 in lab-cpu-1) echo 620;; lab-cpu-2) echo 621;; lab-cpu-3) echo 622;; lab-cpu-4) echo 623;; *) echo "";; esac; }
( sha256sum /root/e5v3-dup-k9.sh | sed 's#/root/##'; echo "e5-dup.py: $(echo 'sha256sum /root/e5-dup.py' | /root/gx.sh 610 20 | grep -v exit)"; kc "kubectl -n hope-v2 get middleware hope-api-retry -o jsonpath='{.spec}'; echo" 30 ) > $O/setup.txt
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers | awk '{print \$1, \$6, \$7}'" 660 | tee -a $O/dup.log
echo "systemctl stop e5tlog 2>/dev/null; systemctl reset-failed e5tlog e5dup >/dev/null 2>&1; systemd-run --quiet --collect --unit=e5tlog --setenv=OUT=/root/e5v3-dupk9-traefik.jsonl /root/e5-tlog.sh; rm -f /root/e5v3-dupk9.jsonl /tmp/e5d-ready-* /tmp/e5d-killed-*; systemd-run --quiet --collect --unit=e5dup --setenv=KILL=external /bin/bash -c 'python3 /root/e5-dup.py /root/e5v3-dupk9.jsonl $R ${SLOW:-4} ${HOLD:-1.0} 1 0.8 > /root/e5v3-dupk9.out 2>&1'; sleep 2; systemctl is-active e5tlog e5dup | tr '\n' ' '" | /root/gx.sh 610 30 | grep -v exit | sed 's/^/started (traefik capture, driver): /' | tee -a $O/dup.log
for r in $(seq 1 $R); do
  V=""; for i in $(seq 1 120); do V=$(echo "cat /tmp/e5d-ready-$r 2>/dev/null; true" | /root/gx.sh 610 15 | grep -v "^\[exit" | head -1 || true); [ -n "$V" ] && break; sleep 0.5; done
  [ -n "$V" ] || { log "ERROR round $r: driver never ready"; break; }
  N=$(kc "kubectl -n hope-v2 get pod $V -o jsonpath='{.spec.nodeName} {.status.podIP}'" 20 | head -1 || true); NODE=${N% *}; IP=${N#* }; VM=$(vmid $NODE)
  [ -n "$VM" ] || { log "ERROR round $r: victim $V on unexpected node $NODE"; echo "echo noop > /tmp/e5d-killed-$r" | /root/gx.sh 610 15 >/dev/null; continue; }
  OUT=$(echo "export HOME=/root; P=\$(k3s crictl pods --name $V -q | head -1); C=\$(k3s crictl ps -q --pod \$P --name api | head -1); PID=\$(k3s crictl inspect -o go-template --template '{{.info.pid}}' \$C); kill -9 \$PID && echo \"pod=$V node=$NODE ip=$IP container=\${C:0:12} hostpid=\$PID SIGKILL at \$(date -u +%T.%3N)\"" | /root/gx.sh $VM 30 | grep -v '^\[exit' | head -1 || true)
  log "round $r kill: $OUT"
  echo "echo '$OUT' > /tmp/e5d-killed-$r" | /root/gx.sh 610 15 >/dev/null
done
for i in $(seq 1 120); do echo "systemctl is-active -q e5dup && echo run || echo done" | /root/gx.sh 610 15 | grep -q done && break; sleep 5; done
echo "sleep 5; systemctl stop e5tlog; cat /root/e5v3-dupk9.out" | /root/gx.sh 610 30 | grep -v '^\[exit' | tee -a $O/dup.log
echo "cat /root/e5v3-dupk9.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $O/posts.jsonl
echo "gzip -c /root/e5v3-dupk9-traefik.jsonl | base64 -w0" | /root/gx.sh 610 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $O/traefik-post-access.jsonl.gz
kc "kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers" 30 > $O/pods-after.txt
kc "kubectl -n hope-v2 exec -i hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -F'|' <<'SQL'
select slug, count(*), to_char(min(\"createdAt\"),'HH24:MI:SS.MS') from core.\"ConsultationContextSchema\" where \"tenantId\"='50000000-0000-0000-0000-000000000001' and slug like 'e5d\\_%' group by 1 order by 1;
SQL" 120 > $O/rows-per-slug.txt
log "rows (all e5d_* incl. v3a): slugs with a row $(grep -c '|' $O/rows-per-slug.txt), slugs with >1 row $(awk -F'|' '$2>1' $O/rows-per-slug.txt | wc -l)"
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a $O/dup.log
log "DUPK9-DONE"
