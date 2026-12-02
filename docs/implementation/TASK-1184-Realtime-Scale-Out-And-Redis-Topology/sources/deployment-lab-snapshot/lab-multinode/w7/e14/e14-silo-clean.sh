#!/bin/bash
# lab-srv-1 (user: "Yes, delete test data"): E-14's own SILO test data. Every prefix below held nothing before E-14 (checked
# 2026-11-26 ~12:20Z), so what is there now is E-14's: probe objects, synthetic recordings, batch uploads. Prints before/after.
# usage: e14-silo-clean.sh [run]   (run: only e14-probe/<run>/ of the probe prefix; default all of e14-probe/)
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
# r2 (2026-11-27): the day prefix is today's UTC date (DAY=YYYY/MM/DD to override); it was fixed at 2026/11/26.
D=${DAY:-$(date -u +%Y/%m/%d)}
kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c "for p in hope-recordings-arcaai/e14-probe/${1:+$1/} hope-recordings-arcaai/$D/ hope-recordings-arcaai/2026/11/jobs/ hope-audio/$D/ hope-audio-chunks/; do du=\$(mc --insecure du n/\$p 2>/dev/null | tail -1); mc --insecure rm --recursive --force n/\$p >/dev/null 2>&1; echo \"\$p before: \$du; after: \$(mc --insecure du n/\$p 2>/dev/null | tail -1)\"; done" </dev/null
