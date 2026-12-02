#!/bin/bash
# E-4 W2d: A) old SDK, ONE kill9 (Redis back fast, no crash-loop); B) W2d SDK, one kill9; C) W2d SDK, 5 kills
until grep -q CHAIN-DONE /root/e4-chain6.log; do sleep 30; done; echo "$(date -u +%T) chain6 done"
/root/gx.sh 610 900 < /root/e4prep7.sh
clean() { /root/gx.sh 610 300 < /root/e4clean.sh; }
pre() { /root/gx.sh 610 360 < /root/e4apirestart.sh; sleep 20; rm -rf /root/e4/pre-$1; HOLD=5 /root/e4-run.sh pre-$1 force 2 15 0 1 30 >/dev/null 2>&1
  c=$(grep -c '"code": 4401' /root/e4/pre-$1/probe.json); f=$(grep -o '"framesSent": [0-9]*' /root/e4/pre-$1/probe.json | head -1); echo "preflight $1 4401=$c $f"; [ "$c" = 0 ] && [ -n "$f" ]; }
post() { /root/gx.sh 610 60 < /root/e4post.sh | grep cache | sed "s/^/$1 /" | tee /root/e4/$1/gateway-counts.txt; echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 logs deploy/hope-api 2>/dev/null' | /root/gx.sh 610 120 | grep -E 'Shedding|reconnected within grace|grace window expired|resume' | gzip > /root/e4/$1/api-resume-trail.jsonl.gz; }
run1() { local name=$1 probe=$2 kills=$3; clean; /root/gx.sh 610 400 < /root/e4freshredis.sh | tee /root/e4-$name-redis.txt; pre $name && PROBE=$probe HOLD=240 /root/e4-run.sh $name kill9 50 200 $kills 30 30; post $name; sleep 60; }
run1 w2d-oldsdk-kill9x1 e4-probe.mjs 1
run1 w2d-sdk-kill9x1 e4-probe-w2d.mjs 1
run1 w2d-sdk-kill9 e4-probe-w2d.mjs 5
clean; /root/gx.sh 610 900 < /root/e4restore2.sh; echo CHAIN-DONE
