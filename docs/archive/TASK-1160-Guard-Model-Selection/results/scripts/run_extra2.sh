#!/bin/zsh
source ./env.sh
until grep -qE 'ALL DONE' run_all2.log; do sleep 30; done
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 VECLIB_MAXIMUM_THREADS=4
runr() { # resumable; the memory guard exits 3 under host pressure and progress stays on disk
  for i in {1..80}; do
    calm=0; while [ $calm -lt 4 ]; do [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "1" ] && calm=$((calm+1)) || calm=0; sleep 30; done
    conda run -n arcaenv --no-capture-output python "$@" 2>&1 | grep -E --line-buffered '^\[|Traceback|Error|ABORT' && [ ${pipestatus[1]} -eq 0 ] && return 0
    echo "[retry $i] $*"
  done; echo "[FAILED] $*"; return 1
}
# baseline window-size curve
runr score_cls.py --model joint --schema prod_in --input data/inj.jsonl --sets a,c2,b1 --win 1000 --ov 128 --out raw/cls/joint.prod_in.w1000.jsonl
runr score_cls.py --model joint --schema prod_in --input data/inj.jsonl --sets a,c2,b1 --win 600 --ov 96 --out raw/cls/joint.prod_in.w600.jsonl
# padding
for M in bi uni; do
  runr score_cls.py --model $M --schema hive3 --input data/pad.jsonl --out raw/cls/pad.$M.hive3.w2000.jsonl
  runr score_cls.py --model $M --schema hive3 --input data/pad.jsonl --win 600 --ov 96 --out raw/cls/pad.$M.hive3.w600.jsonl
done
runr score_cls.py --model joint --schema prod_in --input data/pad.jsonl --out raw/cls/pad.joint.prod_in.w2000.jsonl
# bench_response_flags
mkdir -p data/rf_safety data/rf_inj raw/rf; cp data/safety.jsonl data/rf_safety/safety.jsonl; cp data/sets/a.jsonl data/sets/c2.jsonl data/rf_inj/
for M in joint uni bi; do
  runr run_rf.py $M score --sets data/rf_safety --out raw/rf/$M.safety.jsonl --threads 4 --batch-size 1
  runr run_rf.py $M report --scores raw/rf/$M.safety.jsonl --out raw/rf/$M.safety.md
  runr run_rf.py $M score --sets data/rf_inj --out raw/rf/$M.a_c2.jsonl --threads 4 --batch-size 1
  runr run_rf.py $M report --scores raw/rf/$M.a_c2.jsonl --out raw/rf/$M.a_c2.md
done
# references
conda run -n arcaenv --no-capture-output python run_ref_guarded.py 2>&1 | grep -E --line-buffered '^\[ref|piguard load'
conda run -n arcaenv --no-capture-output python run_ref.py report --scores ref --out ref/report.json > ref/report.md 2>&1
# stock runtime checks and note PII probe
export OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 VECLIB_MAXIMUM_THREADS=2
mkdir -p fit
conda run -n arcaenv --no-capture-output python stock_load_check.py 2>&1 | grep -E '^(LOADED|FAILED|\{)' > fit/stock_load.txt
for p in "joint gliner2-guardrails-pii-multi 0.5" "uni hive 0.4" "bi hive 0.4" "privacy gliner2-privacy-filter-pii-multi 0.5"; do set -- ${=p}
  conda run -n arcaenv --no-capture-output python probe_pii.py $1 $2 $3 2>&1 | grep '^{"model' >> fit/note_pii.jsonl
done
# latency last, nothing else running, 2 threads, fresh process each
conda run -n arcaenv --no-capture-output python latency.py --model joint --schema prod_in --pii_labels gliner2-guardrails-pii-multi --out fit/latency.joint.json 2>&1 | tail -1
conda run -n arcaenv --no-capture-output python latency.py --model uni --schema hive3 --pii_labels hive --out fit/latency.uni.json 2>&1 | tail -1
conda run -n arcaenv --no-capture-output python latency.py --model bi --schema hive3 --pii_labels hive --out fit/latency.bi.json 2>&1 | tail -1
echo "[EXTRA DONE]"
