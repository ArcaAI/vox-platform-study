#!/bin/bash
# Runs the lines of a step file through go.sh in order; stops at the first failure.
#   <name> <ctx_spike args...>              always run
#   @<json> <name> <ctx_spike args...>      run only if <json> reports "pending" > 0 (finishes a heat/time-stopped decode)
cd ~/task1176-ctx-spike || exit 1
while [ -n "$WAIT_PID" ] && kill -0 "$WAIT_PID" 2>/dev/null; do sleep 5; done
while read -r line; do
  [ -z "$line" ] && continue
  case "$line" in \#*) continue;; esac
  case "$line" in @*)
    f=${line%% *}; f=${f#@}; line=${line#* }
    p=$(python3 -c "import json;print(json.load(open('$f')).get('pending',0))" 2>/dev/null || echo 1)
    [ "$p" = 0 ] && continue;;
  esac
  ./go.sh $line || { echo "$(date -u +%T) QUEUE STOPPED at: ${line%% *}" | tee -a out/queue.log; exit 1; }
done < "$1"
echo "$(date -u +%T) QUEUE DONE $1" | tee -a out/queue.log
