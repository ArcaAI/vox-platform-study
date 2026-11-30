#!/bin/bash
# lab-srv-1: E-12's own synthetic recordings. Both prefixes for today (UTC) held 0 objects before E-12 (checked 2026-11-27 ~05:25Z),
# and no other experiment runs in the lab meanwhile, so what is under them now is E-12's. Prints before/after. DAY=YYYY/MM/DD overrides.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=${DAY:-$(date -u +%Y/%m/%d)}
kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c "for p in hope-recordings-arcaai/$D/ hope-audio/$D/; do du=\$(mc --insecure du n/\$p 2>/dev/null | tail -1); mc --insecure rm --recursive --force n/\$p >/dev/null 2>&1; echo \"\$p before: \$du; after: \$(mc --insecure du n/\$p 2>/dev/null | tail -1)\"; done" </dev/null
