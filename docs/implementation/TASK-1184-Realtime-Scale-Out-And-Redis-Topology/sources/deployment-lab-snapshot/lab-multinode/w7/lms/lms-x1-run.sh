#!/bin/bash
# TASK-1184 W7 OD-W7-23 / OD-W7-24g (LM Studio tier, x1 only): capacity knee and pod-restart failover of LM Studio on
# lab-gpu-1, with real-ASR load alongside (vLLM gpu0 shares that GPU, gpu1 on lab-gpu-2 is the control).
#   ASR : e1-run.sh <run>-asr <ASR_N> <total>   (STT x1 real engine, both vLLM instances)
#   text: lms-textload.sh steps C = $STEPS, STEP_S each, then a failover phase at C=$FO_C for FO_S s with
#         `kubectl delete pod -l app=hope-lmstudio` at +FO_AT s (run as a systemd unit on lab-srv-1, steps.txt marks edges)
# Runs on pve-node1. usage: lms-x1-run.sh <run> [ASR_N=32]   env: STEPS="1 2 4 8 12 16" STEP_S=90 FO_C=8 FO_S=300 FO_AT=60
set -euo pipefail
R=$1; AN=${2:-32}; STEPS=${STEPS-1 2 4 8 12 16}; STEP_S=${STEP_S:-90}; FO_C=${FO_C:-8}; FO_S=${FO_S:-300}; FO_AT=${FO_AT:-60}
D=/root/lms/$R; rm -rf $D; mkdir -p $D; ev() { echo "$(date -u +%s) $*" | tee -a $D/events.log; }
LVM_ONLY=1 /root/quiet.sh | tee -a $D/events.log
NSTEP=$(echo $STEPS | wc -w); TEXT_S=$(( NSTEP * (STEP_S + 8) + FO_S + 30 )); TOTAL=$(( TEXT_S + 90 ))
ev "run=$R asr_n=$AN steps=[$STEPS] step_s=$STEP_S fo_c=$FO_C fo_s=$FO_S fo_at=$FO_AT text_s=$TEXT_S asr_total=$TOTAL"
echo 'export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 get deploy hope-lmstudio hope-vllm-asr-gpu0 hope-vllm-asr-gpu1 hope-stt --no-headers | awk "{print \$1, \$2}" | tr "\n" " "' | /root/gx.sh 611 30 | tee -a $D/events.log
# text driver on lab-srv-1, as a systemd unit (no long guest-agent exec, caveat #58)
cat > $D/steps.sh <<EOF
#!/bin/bash
O=/root/lms-$R; rm -rf \$O; mkdir -p \$O
for c in $STEPS; do echo "step \$c \$(date -u +%s)" >> \$O/steps.txt; /root/lms-textload.sh \$O/c\$c.jsonl \$c $STEP_S > \$O/c\$c.txt 2>&1 || true; echo "end \$c \$(date -u +%s)" >> \$O/steps.txt; done
echo "fo $FO_C \$(date -u +%s)" >> \$O/steps.txt
( sleep $FO_AT; echo "kill \$(date -u +%s)" >> \$O/steps.txt; KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl -n hope-v2 delete pod -l app=hope-lmstudio --wait=false >> \$O/steps.txt 2>&1 ) &
/root/lms-textload.sh \$O/fo.jsonl $FO_C $FO_S > \$O/fo.txt 2>&1 || true; wait
echo "end fo \$(date -u +%s)" >> \$O/steps.txt; echo DONE >> \$O/steps.txt
EOF
/root/push.sh 610 /root/lms-steps-$R.sh < $D/steps.sh > /dev/null
# ASR alongside (its own clean / HPA pin / state / quiet gate / prom / resources)
( /root/e1-run.sh $R-asr $AN $TOTAL 450 > $D/asr.log 2>&1; echo ASR-DONE >> $D/asr.log ) &
until grep -q load-start /root/e1/$R-asr/events.log 2>/dev/null; do sleep 5; done; sleep 45
ev "text-start"
echo "chmod +x /root/lms-steps-$R.sh; systemctl reset-failed lmsx1-$R >/dev/null 2>&1; systemd-run --quiet --collect --unit=lmsx1-$R /root/lms-steps-$R.sh" | /root/gx.sh 610 30 > /dev/null
until echo "grep -q DONE /root/lms-$R/steps.txt && echo y" | /root/gx.sh 610 20 2>/dev/null | grep -q '^y'; do sleep 20; done
ev "text-end"
( echo "cd /root/lms-$R && tar czf - . | base64 -w0" | /root/gx.sh 610 300 | grep -v '^\[exit' | base64 -d | tar xzf - -C $D ) || ev "fetch from lab-srv-1 failed: files stay in /root/lms-$R there"
until grep -q ASR-DONE $D/asr.log; do sleep 10; done
# per-step windows: vLLM e2e p95 by instance (gpu0 shares the GPU with LM Studio), GPU util by GPU, STT decode p95
V='service=~"hope-vllm-asr-gpu.*"'
while read -r kind c t; do
  [ "$kind" = end ] || continue; [ "$c" = fo ] && continue
  s=$(awk -v c=$c '$1=="step" && $2==c {print $3}' $D/steps.txt); w=$(( t - s ))
  echo "python3 /root/hope-prom.py --at $t 'histogram_quantile(0.95, sum by (le, service) (rate(vllm:e2e_request_latency_seconds_bucket{$V}[${w}s])))' 'avg by (Hostname, hostname) (avg_over_time(DCGM_FI_DEV_GPU_UTIL[${w}s]))' 'max by (Hostname, hostname) (max_over_time(DCGM_FI_DEV_FB_USED[${w}s]))' 'histogram_quantile(0.95, sum by (le) (rate(stt_streaming_inference_latency_seconds_bucket[${w}s])))'" | /root/gx.sh 610 120 | sed "s/^/[c$c] /" >> $D/prom-steps.txt 2>&1
done < $D/steps.txt
ev "done"
