#!/bin/bash
quiet() { local ok=0; while [ $ok -lt 3 ]; do p=$(pgrep -f 'kvm -id 411 ' | head -1); c=$(top -bn2 -d5 -p $p | awk '/^ *'$p' /{v=$9} END{print int(v)}'); if [ "${c:-0}" -lt 150 ]; then ok=$((ok+1)); else ok=0; echo "$(date -u +%T) waiting: vm411 cpu=$c"; fi; sleep 20; done; }
# prep done separately (entitlement 400, trim 10 s, hope-stt x3); verify it with short agent calls before any run
for i in $(seq 1 40); do c=$(/root/gx.sh 610 120 < /root/e2check3.sh 2>/dev/null | grep stt=); echo "$(date -u +%T) $c"; echo "$c" | grep -q 'stt=3/3/3 ent="maxConcurrentSessions": 400' && break; sleep 20; done
echo "$c" | grep -q 'stt=3/3/3 ent="maxConcurrentSessions": 400' || { echo "ERROR prep not in place"; exit 1; }
for n in 100 200 300; do
  if [ $n = 100 ]; then st=100; du=180; else st=450; du=300; fi
  quiet; STAGGER=$st /root/e2-run.sh w2d-s-$n single - everysec $n $du
  quiet; STAGGER=$st /root/e2-run.sh w2d-a-$n autopipeline - everysec $n $du
  quiet; STAGGER=$st /root/e2-run.sh w2d-p4-$n pool 4 everysec $n $du
done
/root/e2-tail.sh w2d-s-100 w2d-a-100 w2d-p4-100 w2d-s-200 w2d-a-200 w2d-p4-200 w2d-s-300 w2d-a-300 w2d-p4-300
/root/gx.sh 610 1200 < /root/e2restore3.sh
/root/gx.sh 610 300 < /root/e4clean.sh
echo CHAIN-DONE
