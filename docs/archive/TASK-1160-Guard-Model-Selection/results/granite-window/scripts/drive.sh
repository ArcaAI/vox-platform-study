#!/bin/zsh
# usage: drive.sh <lms-key> <kind> <context> [run_tasks args]. One model: load, all tasks, unload, confirm.
K=$1; KIND=$2; C=$3; PAR=$4; shift 4
for attempt in 1 2 3 4 5 6; do
  python3 -I memwatch.py $K & MW=$!
  ./load.sh $K $C $PAR || { kill $MW; echo "[LOAD FAILED] $K"; exit 5; }
  python3 -I run_window.py --model $K --kind $KIND "$@"; rc=$?
  kill $MW 2>/dev/null
  ./unload.sh $K || { echo "[UNLOAD CHECK FAILED] $K"; exit 6; }
  [ $rc -eq 3 ] || { echo "[FINISHED] $K rc=$rc"; exit $rc; }
  echo "[critical pressure] $K unloaded, waiting"
  while [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "4" ]; do sleep 30; done
done
