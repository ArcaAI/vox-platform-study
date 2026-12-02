#!/bin/bash
# lab-srv-1: SILO write probe for one run: object e14-probe/<run>/<i> (hope-recordings-arcaai) every ~0.4 s through silo-ha-0's
# server (a cluster member, never a failure target), for <seconds>. Each line: "<epoch> <i> ok|fail". usage: <run> <seconds> <out>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c "i=0; e=\$((\$(date +%s)+$2)); while [ \$(date +%s) -lt \$e ]; do i=\$((i+1)); if echo e14-\$i | mc --insecure pipe n/hope-recordings-arcaai/e14-probe/$1/\$i >/dev/null 2>&1; then echo \$(date +%s) \$i ok; else echo \$(date +%s) \$i fail; fi; sleep 0.4; done" > $3 2>&1
