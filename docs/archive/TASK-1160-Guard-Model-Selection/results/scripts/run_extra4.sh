#!/bin/zsh
source ./env.sh
until grep -qE 'EXTRA3 DONE' run_extra3.log; do sleep 30; done
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 VECLIB_MAXIMUM_THREADS=4
runr() { # resumable; the memory guard exits 3 under host pressure and progress stays on disk
  for i in {1..80}; do
    calm=0; while [ $calm -lt 4 ]; do [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "1" ] && calm=$((calm+1)) || calm=0; sleep 30; done
    conda run -n arcaenv --no-capture-output python "$@" 2>&1 | grep -E --line-buffered '^\[|Traceback|Error|ABORT' && [ ${pipestatus[1]} -eq 0 ] && return 0
    echo "[retry $i] $*"
  done; echo "[FAILED] $*"; return 1
}
runr score_cls.py --model gliguard --schema prod_in --input data/pad.jsonl --out raw/cls/pad.gliguard.prod_in.w2000.jsonl
for m in prompt-guard-2-22m prompt-guard-2-86m protectai-deberta-v2 piguard; do
  runr run_ref.py score --sets data/ref_pad --scores ref_pad --models $m --threads 4
done
echo "[EXTRA4 DONE]"
