#!/bin/bash
# TASK-1176 D-14 spike launcher, one engine per step, GPU 0 only.
# usage: go.sh <name> <ctx_spike.py args...>
#  1. refuses unless GPU 0 holds exactly the NLP and dev-pool processes at their recorded sizes, at 0 % util
#  2. cools GPU 0 to 50 C BEFORE the engine loads (no engine is held through a cool-down)
#  3. starts the step in its own process group and samples GPU 0 every 5 s (temp, util, memory, memory
#     per process) into out/<name>.mem
#  4. kills the whole group at once if the NLP or pool process changes size or disappears, or if free
#     memory on GPU 0 falls under 300 MiB (exit 4), and confirms GPU 0 is back to the two processes
cd ~/task1176-ctx-spike || exit 1
NLP=3694543; POOL=3703018; NLP_MIB=3966; POOL_MIB=5090; FREE_MIN=300
name=$1; shift
mem=out/$name.mem
apps() { nvidia-smi -i 0 --query-compute-apps=pid,used_memory --format=csv,noheader,nounits | tr -d ' '; }
size() { apps | awk -F, -v p="$1" '$1==p{print $2}'; }
q() { nvidia-smi -i 0 --query-gpu="$1" --format=csv,noheader,nounits | tr -d ' '; }

[ "$(size $NLP)" = "$NLP_MIB" ] && [ "$(size $POOL)" = "$POOL_MIB" ] || { echo "REFUSED: nlp=$(size $NLP) pool=$(size $POOL)"; exit 2; }
for i in $(seq 1 360); do t=$(q temperature.gpu); [ "$t" -le 50 ] && break; sleep 5; done
[ "$t" -le 50 ] || { echo "REFUSED: GPU 0 still $t C after 30 min"; exit 2; }
[ "$(apps | wc -l)" = 2 ] && [ "$(q utilization.gpu)" = 0 ] || { echo "REFUSED: GPU 0 not idle: $(apps | tr '\n' ' ') util $(q utilization.gpu)"; exit 2; }
[ "$(size $NLP)" = "$NLP_MIB" ] && [ "$(size $POOL)" = "$POOL_MIB" ] || { echo "REFUSED: nlp=$(size $NLP) pool=$(size $POOL)"; exit 2; }

export CUDA_VISIBLE_DEVICES=0 CUDA_HOME=/usr/local/cuda-13 PATH=$HOME/hope-vllm-033/apps/vllm/.venv/bin:$PATH
echo "$(date -u +%T) start $name temp=$t" | tee -a out/queue.log
setsid python -I ctx_spike.py "$@" > out/$name.log 2>&1 < /dev/null &
pg=$!
abort=""
# the leader pid first: the group exists only once setsid has run in the child
while kill -0 $pg 2>/dev/null || kill -0 -- -$pg 2>/dev/null; do
  line="$(date -u +%T) $(q temperature.gpu,utilization.gpu,memory.used,memory.free | tr ',' ' ') | $(apps | tr '\n' ' ')"
  echo "$line" >> "$mem"
  n=$(size $NLP); p=$(size $POOL); f=$(q memory.free)
  if [ "$n" != "$NLP_MIB" ] || [ "$p" != "$POOL_MIB" ]; then abort="process size changed: nlp=$n pool=$p"; fi
  if [ -n "$f" ] && [ "$f" -lt "$FREE_MIN" ]; then abort="free memory $f MiB < $FREE_MIN"; fi
  if [ -n "$abort" ]; then
    kill -TERM -- -$pg 2>/dev/null; sleep 8; kill -KILL -- -$pg 2>/dev/null
    break
  fi
  sleep 5
done
wait $pg 2>/dev/null; rc=$?
pkill -KILL -g $pg 2>/dev/null
for i in $(seq 1 12); do [ "$(apps | wc -l)" = 2 ] && break; sleep 5; done
after="$(apps | tr '\n' ' ')"
if [ -n "$abort" ]; then echo "$(date -u +%T) ABORT $name: $abort; GPU 0 now: $after" | tee -a out/queue.log; exit 4; fi
echo "$(date -u +%T) end $name rc=$rc; GPU 0 now: $after" | tee -a out/queue.log
[ "$(apps | wc -l)" = 2 ] || { echo "LEFTOVER on GPU 0" | tee -a out/queue.log; exit 5; }
exit $rc
