#!/bin/zsh
# Gate, then one load/run/unload. Writes nothing to the repo. Stops, loading nothing, if the lane failed or stalled.
GB=../guard-bench
stamp(){ echo "[$(date '+%F %T')] $*"; }
stamp "[gate] waiting"
while true; do
  grep -q '\[FAILED\]' $GB/run_extra3.log $GB/run_extra2.log && { stamp "[GATE STOP] FAILED in lane log"; grep -h '\[FAILED\]' $GB/run_extra*.log; exit 9; }
  busy=0; pgrep -f 'score_cls.py|score_pii.py|run_ref.py|latency.py' >/dev/null && busy=1
  if grep -q '\[EXTRA3 DONE\]' $GB/run_extra3.log && [ $busy = 0 ]; then stamp "[gate] open"; break; fi
  pgrep -f 'run_extra[23].sh' >/dev/null || { sleep 60; grep -q '\[EXTRA3 DONE\]' $GB/run_extra3.log || { stamp "[GATE STOP] lane scripts gone, no DONE"; exit 9; }; }
  newest=$(find $GB/run_extra2.log $GB/run_extra3.log $GB/raw $GB/ref $GB/fit -type f -print0 2>/dev/null | xargs -0 stat -f %m | sort -n | tail -1)
  age=$(( $(date +%s) - newest ))
  [ $age -gt 7200 ] && { stamp "[GATE STOP] no lane output for ${age}s"; exit 9; }
  sleep 60
done
lms ps
./drive.sh granite-guardian-4.1-8b window 65536 10 --conc 10 --latn 0; rc=$?
stamp "[orchestrate end] rc=$rc"; lms ps; exit $rc
