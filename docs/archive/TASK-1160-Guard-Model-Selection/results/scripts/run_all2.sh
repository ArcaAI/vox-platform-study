#!/bin/zsh
source ./env.sh
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 VECLIB_MAXIMUM_THREADS=4
runr() { # resumable; the memory guard exits 3 under host pressure and progress stays on disk
  for i in {1..80}; do
    calm=0; while [ $calm -lt 4 ]; do [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "1" ] && calm=$((calm+1)) || calm=0; sleep 30; done
    conda run -n arcaenv --no-capture-output python "$@" 2>&1 | grep -E --line-buffered '^\[|Traceback|Error|ABORT' && [ ${pipestatus[1]} -eq 0 ] && return 0
    echo "[retry $i] $*"
  done; echo "[FAILED] $*"; return 1
}
runr score_cls.py --model joint --schema prod_in --input data/cls.jsonl --out raw/cls/joint.prod_in.w2000.jsonl
runr score_cls.py --model joint --schema prod_out --input data/safety.jsonl --out raw/cls/joint.prod_out.safety.jsonl
for S in dev test; do runr score_pii.py --model joint --labels gliner2-guardrails-pii-multi --data data/pii --split $S --out raw/pii/joint.seed.$S.jsonl; done
runr score_cls.py --model gliguard --schema prod_in --input data/inj.jsonl --out raw/cls/gliguard.prod_in.w2000.jsonl
for S in dev test; do runr score_pii.py --model privacy --labels gliner2-privacy-filter-pii-multi --data data/pii --split $S --out raw/pii/privacy.seed.$S.jsonl; done
echo "[ALL DONE]"
