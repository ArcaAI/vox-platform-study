#!/bin/bash
# TASK-1184 lab: roll a CI build onto the lab by digest (as done for 1754/1755). Resolves each image's digest for <tag> from
# the lab registry (10.10.1.80:5000, filled by CI's lab-image-sync), prunes unused images + fstrims every lab node first
# (local-lvm stop rule, caveat #64), runs `kubectl set image` by digest, waits for every rollout, prunes again, and prints the
# digests (pin them in lab-app / vllm-lab by hand, same commit as the run). 2026-11-26: trims / and /data only (never fstrim -a:
# it reaches /data-medisk on the external medisk storage, off-limits). KEEP="img ..." leaves those images on their
# current pin (e.g. not yet synced). Runs on pve-node1. usage: [KEEP=...] [DRY=1] deploy-build.sh <tag>
set -euo pipefail
TAG=${1:?tag, e.g. sha-19ddcb0e}; K='export KUBECONFIG=/etc/rancher/k3s/k3s.yaml'; R=registry.taphuynh.dev/arca/hope-v2
O=/root/deploy-$TAG; mkdir -p $O; log() { echo "$(date -u +%T) $*" | tee -a $O/deploy.log; }
prune() { for v in 610 611 612 620 621 622 623 624 625; do echo 'export HOME=/root; k3s crictl rmi --prune 2>/dev/null | grep -c Deleted; fstrim / >/dev/null 2>&1; fstrim /data >/dev/null 2>&1' | /root/gx.sh $v 240 | grep -v exit | tr '\n' ' ' | sed "s/^/$v pruned /"; echo; done | tee -a $O/deploy.log; log "local-lvm $(pvesm status | awk '$1=="local-lvm"{print $7}')"; }
IMGS="admin-console api database guardrail harness harness-worker nlp qdrant-init stt-ml-runtime stt-worker text tts vllm"
for n in $IMGS; do echo "for n in $n; do curl -sfI -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json' http://10.10.1.80:5000/v2/arca/hope-v2/\$n/manifests/$TAG | tr -d '\r' | awk -F': ' 'tolower(\$1)==\"docker-content-digest\"{print \"$n\", \$2}'; done"; done | /root/gx.sh 611 120 | grep sha256: > $O/digests.txt
for n in $IMGS; do if ! grep -q "^$n " $O/digests.txt; then case " ${KEEP:-} " in *" $n "*) log "keep $n on its current pin (not in registry for $TAG)";; *) log "ERROR no digest for $n:$TAG"; exit 1;; esac; fi; done
cat $O/digests.txt | tee -a $O/deploy.log
d() { awk -v n=$1 '$1==n{print $2}' $O/digests.txt; }
{ echo "$K"
  [ -n "$(d admin-console)" ] && echo "kubectl -n hope-v2 set image deployment/hope-admin-console admin-console=$R/admin-console@$(d admin-console)"
  [ -n "$(d api)" ] && echo "kubectl -n hope-v2 set image deployment/hope-api api=$R/api@$(d api)"
  [ -n "$(d api)" ] && echo "kubectl -n hope-v2 set image deployment/hope-checkpoint-worker checkpoint-worker=$R/api@$(d api)"
  [ -n "$(d guardrail)" ] && echo "kubectl -n hope-v2 set image deployment/hope-guardrail guardrail=$R/guardrail@$(d guardrail)"
  [ -n "$(d harness)" ] && echo "kubectl -n hope-v2 set image deployment/hope-harness harness=$R/harness@$(d harness)"
  [ -n "$(d harness-worker)" ] && echo "kubectl -n hope-v2 set image deployment/hope-harness-worker harness-worker=$R/harness-worker@$(d harness-worker)"
  [ -n "$(d api)" ] && echo "kubectl -n hope-v2 set image deployment/hope-model-publisher publisher=$R/api@$(d api)"
  [ -n "$(d nlp)" ] && echo "kubectl -n hope-v2 set image deployment/hope-nlp nlp=$R/nlp@$(d nlp)"
  [ -n "$(d stt-ml-runtime)" ] && echo "kubectl -n hope-v2 set image deployment/hope-stt stt=$R/stt-ml-runtime@$(d stt-ml-runtime)"
  [ -n "$(d stt-worker)" ] && echo "kubectl -n hope-v2 set image deployment/hope-stt-worker worker=$R/stt-worker@$(d stt-worker)"
  [ -n "$(d text)" ] && echo "kubectl -n hope-v2 set image deployment/hope-text text=$R/text@$(d text)"
  [ -n "$(d tts)" ] && echo "kubectl -n hope-v2 set image deployment/hope-tts tts=$R/tts@$(d tts)"
  [ -n "$(d vllm)" ] && echo "kubectl -n hope-v2 set image deployment/hope-vllm-asr-gpu0 vllm=$R/vllm@$(d vllm)"
  [ -n "$(d vllm)" ] && echo "kubectl -n hope-v2 set image deployment/hope-vllm-asr-gpu1 vllm=$R/vllm@$(d vllm)"
  cat <<'X'
for x in hope-admin-console hope-api hope-checkpoint-worker hope-guardrail hope-harness hope-harness-worker hope-model-publisher hope-nlp hope-stt hope-text hope-tts hope-vllm-asr-gpu0 hope-vllm-asr-gpu1; do kubectl -n hope-v2 rollout status deploy/$x --timeout=900s | tail -1; done
kubectl -n hope-v2 get pod --no-headers -o custom-columns=N:.metadata.name,P:.status.phase,I:.status.containerStatuses[*].imageID | grep -E '^hope-(stt|api|vllm)' | sed -E 's/(sha256:.{8})[0-9a-f]*/\1/g; s#[^ ,]*@##g'
X
} > $O/setimage.sh
[ "${DRY:-0}" = 1 ] && { log "DRY: setimage.sh written, nothing applied"; exit 0; }
log "pre-prune"; prune; LVM_ONLY=1 /root/quiet.sh
log "rollout $TAG"; /root/gx.sh 610 1800 < $O/setimage.sh | grep -v '^\[exit' | tee -a $O/deploy.log
log "post-prune"; prune
log "DEPLOY-DONE $TAG"
