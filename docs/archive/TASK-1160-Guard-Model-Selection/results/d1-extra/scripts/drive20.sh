#!/bin/zsh
# One model at a time: load at parallel 20, run, unload, confirm. usage: drive20.sh <lms-key> <context>
K=$1; C=$2
A=(--model $K --kind decision --conc 20 --padconc 20 --latn 0)
go() { for i in 1 2 3 4 5 6; do python3 -I run_tasks.py "$@"; rc=$?; [ $rc -eq 3 -o $rc -eq 4 ] || return $rc; echo "[restart rc=$rc]"
  ./unload.sh $K; while [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "4" ]; do sleep 30; done; ./load.sh $K $C 20 || return 5; done; }
python3 -I memwatch.py $K & MW=$!
./load.sh $K $C 20 || { kill $MW; echo "[LOAD FAILED] $K"; exit 5; }
rc=0
for v in v1_noul_def v2_noul_short v3_choice; do go $A --variant $v --only inj_w2000,inj_w600 || rc=$?; done
python3 -I devsel.py $K inj_w600 | tee logs/$K.devsel.txt
SEL=$(awk '/SELECTED/{print $2}' logs/$K.devsel.txt)
go $A --variant $SEL --only pad,pad_w600,safety || rc=$?
kill $MW 2>/dev/null
./unload.sh $K || { echo "[UNLOAD CHECK FAILED] $K"; exit 6; }
echo "[FINISHED] $K rc=$rc sel=$SEL"
