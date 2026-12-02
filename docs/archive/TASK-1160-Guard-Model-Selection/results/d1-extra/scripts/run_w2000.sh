#!/bin/zsh
K=d1-3b@q4_k_m; C=32768
python3 -I memwatch.py $K & MW=$!
./load.sh $K $C 20 || { kill $MW; echo "[LOAD FAILED]"; exit 5; }
for i in {1..15}; do python3 -I run_tasks.py --model $K --kind decision --conc 20 --padconc 20 --latn 0 --variant v1_noul_def --only pad_w2000; rc=$?
  n=$(wc -l < "raw/$K.pad_w2000.v1_noul_def.jsonl"); [ $rc -eq 0 ] && [ $n -ge $(wc -l < units/pad_w2000.jsonl) ] && break
  echo "[restart rc=$rc rows=$n]"; ./unload.sh $K; while [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "4" ]; do sleep 30; done; ./load.sh $K $C 20 || break; done
kill $MW 2>/dev/null; ./unload.sh $K; echo "[W2000 DONE] rows=$(wc -l < "raw/$K.pad_w2000.v1_noul_def.jsonl")"
