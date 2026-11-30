#!/bin/zsh
# After the main queue: complete what timeouts left unfinished, one model at a time.
until grep -q 'D1 DONE' logs/run_d1.log; do sleep 20; done
while [ "$(lms ps --json | python3 -c "import sys,json;print(sum(m.get('identifier','').startswith('gs7-') for m in json.load(sys.stdin)))")" != "0" ]; do sleep 10; done
fin() { K=$1; C=$2
  A=(--model $K --kind decision --latn 0)
  go() { for i in {1..12}; do python3 -I run_tasks.py "$@"; rc=$?; [ $rc -eq 3 -o $rc -eq 4 ] || return $rc; echo "[restart rc=$rc]"
    ./unload.sh $K; while [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "4" ]; do sleep 30; done; ./load.sh $K $C 20 || return 5; done; return 4; }
  python3 -I memwatch.py $K & MW=$!
  ./load.sh $K $C 20 || { kill $MW; echo "[LOAD FAILED] $K"; return 5; }
  for v in v1_noul_def v2_noul_short v3_choice; do go $A --conc 20 --padconc 20 --variant $v --only inj_w2000,inj_w600; done
  python3 -I devsel.py $K inj_w600 | tee logs/$K.devsel.txt
  SEL=$(awk '/SELECTED/{print $2}' logs/$K.devsel.txt)
  go $A --conc 20 --padconc 20 --variant $SEL --only pad_w600,safety; r1=$?
  go $A --conc 4 --padconc 4 --variant $SEL --only pad; r2=$?
  kill $MW 2>/dev/null; ./unload.sh $K
  echo "[FINISHED] $K sel=$SEL w600safety=$r1 pad=$r2"
}
fin d1-2b@q8_0 65536 > logs/fin.d1-2b@q8_0.log 2>&1; tail -1 logs/fin.d1-2b@q8_0.log
fin d1-3b@q4_k_m 32768 > logs/fin.d1-3b@q4_k_m.log 2>&1; tail -1 logs/fin.d1-3b@q4_k_m.log
fin d1-3b@q8_0 32768 > logs/fin.d1-3b@q8_0.log 2>&1; tail -1 logs/fin.d1-3b@q8_0.log
echo "[FIN DONE]"
