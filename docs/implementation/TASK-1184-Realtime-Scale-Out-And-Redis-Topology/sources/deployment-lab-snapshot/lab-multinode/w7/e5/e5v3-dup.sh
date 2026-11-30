#!/bin/bash
# TASK-1184 E-5 v3 caveat #90 run (2026-11-23). Runs on pve-node1.
#  hope-api x2 (hpa 2/2) -> Traefik POST access log streamed live (/root/e5-tlog.sh, OUT file) -> e5-dup.py on lab-srv-1
#  (paced keep-alive POSTs + 3 kill rounds with slow POSTs mid-request) -> rows per slug (read-only) -> hpa hope-api 1/1.
# usage: e5v3-dup.sh   env ROUNDS (3) SLOW (4) HOLD (1.5)
set -euo pipefail
O=/root/e5v3/dup; mkdir -p $O; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'
log() { echo "$(date -u +%T) $*" | tee -a $O/dup.log; }
kc() { echo "$K; $1" | /root/gx.sh 610 ${2:-120} | grep -v '^\[exit'; }
( sha256sum /root/e5v3-dup.sh | sed 's#/root/##'; echo "e5-dup.py: $(echo 'sha256sum /root/e5-dup.py' | /root/gx.sh 610 20 | grep -v exit)"; kc "kubectl -n hope-v2 get middleware hope-api-retry -o jsonpath='{.spec}'; echo; kubectl -n hope-v2 get deploy hope-api -o jsonpath='{.spec.template.spec.containers[0].image}'" 30 ) > $O/setup.txt
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":2,\"maxReplicas\":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1; kubectl -n hope-v2 get pod -l app=hope-api -o wide --no-headers | awk '{print \$1, \$6, \$7}'" 660 | tee -a $O/dup.log
echo "sed -i 's#> /root/e5r-kill-traefik-live.jsonl#> \${OUT:-/root/e5r-kill-traefik-live.jsonl}#' /root/e5-tlog.sh; systemctl stop e5tlog 2>/dev/null; systemctl reset-failed e5tlog >/dev/null 2>&1; systemd-run --quiet --collect --unit=e5tlog --setenv=OUT=/root/e5v3-dup-traefik.jsonl /root/e5-tlog.sh; rm -f /root/e5v3-dup.jsonl; sleep 3; systemctl is-active e5tlog" | /root/gx.sh 610 30 | grep -v exit | sed 's/^/traefik capture: /' | tee -a $O/dup.log
log "e5-dup.py start rounds=${ROUNDS:-3} slow=${SLOW:-4} hold=${HOLD:-1.5}"
echo "python3 /root/e5-dup.py /root/e5v3-dup.jsonl ${ROUNDS:-3} ${SLOW:-4} ${HOLD:-1.5} 1 0.8" | /root/gx.sh 610 900 | grep -v '^\[exit' | tee -a $O/dup.log
echo "sleep 5; systemctl stop e5tlog" | /root/gx.sh 610 30 >/dev/null
echo "cat /root/e5v3-dup.jsonl" | /root/gx.sh 610 60 | grep -v '^\[exit' > $O/posts.jsonl
echo "gzip -c /root/e5v3-dup-traefik.jsonl | base64 -w0" | /root/gx.sh 610 120 | grep -v '^\[exit' | tr -d '\n' | base64 -d > $O/traefik-post-access.jsonl.gz
kc "kubectl -n hope-v2 exec -i hope-postgres-0 -c postgres -- psql -U postgres -d hope -XAt -F'|' <<'SQL'
select slug, count(*), to_char(min(\"createdAt\"),'HH24:MI:SS.MS') from core.\"ConsultationContextSchema\" where \"tenantId\"='50000000-0000-0000-0000-000000000001' and slug like 'e5d\\_%' group by 1 order by 1;
SQL" 120 > $O/rows-per-slug.txt
kc "for p in \$(kubectl -n hope-v2 get pod -l app=hope-api -o name); do kubectl -n hope-v2 logs \$p --since=15m 2>/dev/null | grep consultation-context-schemas | gzip > /tmp/x.gz; echo \"\$p \$(zcat /tmp/x.gz | wc -l)\"; done" 120 > $O/gateway-post-lines.txt || true
log "posts $(grep -c slug $O/posts.jsonl), slugs with a row $(grep -c '|' $O/rows-per-slug.txt), slugs with >1 row $(awk -F'|' '$2>1' $O/rows-per-slug.txt | wc -l)"
kc "kubectl -n hope-v2 patch hpa hope-api --type merge -p '{\"spec\":{\"minReplicas\":1,\"maxReplicas\":1}}' >/dev/null; kubectl -n hope-v2 rollout status deploy/hope-api --timeout=600s | tail -1" 660 | tee -a $O/dup.log
log "DUP-DONE"
