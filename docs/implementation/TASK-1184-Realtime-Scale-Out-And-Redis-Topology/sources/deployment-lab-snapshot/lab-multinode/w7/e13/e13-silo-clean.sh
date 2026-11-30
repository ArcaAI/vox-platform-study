#!/bin/bash
# lab-srv-1: E-13's own synthetic recordings (copy of e12-silo-clean.sh). e13chain.sh logs both prefixes with SHOW=1 before E-13
# starts; no other experiment runs in the lab meanwhile. Prints before/after. DAY=YYYY/MM/DD overrides; SHOW=1 lists only.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=${DAY:-$(date -u +%Y/%m/%d)}
kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c "for p in hope-recordings-arcaai/$D/ hope-audio/$D/; do du=\$(mc --insecure du n/\$p 2>/dev/null | tail -1); [ -n \"${SHOW:-}\" ] || mc --insecure rm --recursive --force n/\$p >/dev/null 2>&1; echo \"\$p before: \$du; after: \$(mc --insecure du n/\$p 2>/dev/null | tail -1)\"; done" </dev/null
