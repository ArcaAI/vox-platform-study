#!/bin/zsh
source ./env.sh
until grep -qE 'EXTRA DONE' run_extra2.log; do sleep 30; done
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 VECLIB_MAXIMUM_THREADS=4
runr() { # resumable; the memory guard exits 3 under host pressure and progress stays on disk
  for i in {1..80}; do
    calm=0; while [ $calm -lt 4 ]; do [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "1" ] && calm=$((calm+1)) || calm=0; sleep 30; done
    conda run -n arcaenv --no-capture-output python "$@" 2>&1 | grep -E --line-buffered '^\[|Traceback|Error|ABORT' && [ ${pipestatus[1]} -eq 0 ] && return 0
    echo "[retry $i] $*"
  done; echo "[FAILED] $*"; return 1
}
runr score_cls.py --model gliguard --schema prod_in --input data/safety.jsonl --out raw/cls/gliguard.prod_in.safety.jsonl
runr score_cls.py --model gliguard --schema prod_out --input data/safety.jsonl --out raw/cls/gliguard.prod_out.safety.jsonl
export OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 VECLIB_MAXIMUM_THREADS=2
conda run -n arcaenv --no-capture-output python latency.py --model gliguard --schema prod_in --pii_labels gliner2-privacy-filter-pii-multi --out fit/latency.gliguard.json 2>&1 | tail -1
conda run -n arcaenv --no-capture-output python latency.py --model privacy --schema prod_in --pii_labels gliner2-privacy-filter-pii-multi --out fit/latency.privacy.json 2>&1 | tail -1
for m in prompt-guard-2-22m prompt-guard-2-86m protectai-deberta-v2; do
  conda run -n arcaenv --no-capture-output python run_ref.py latency --sets data/sets --model $m --threads 2 --n 100 --out fit/latency.$m.json 2>&1 | tail -1
done
echo "[EXTRA3 DONE]"
