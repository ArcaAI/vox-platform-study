#!/bin/bash
# TASK-1184 E-17 T2-R (lab-srv-1): put the lab-only batch worker hope-stt-batch-temporal on the image hope-stt runs and add
# HF_MODULES_CACHE=/tmp/hf-modules (the e85e194 fix of base/stt-worker.yaml; the lab Deployment is a derived copy without it).
# usage: e17t2r-worker.sh apply <outdir>   saves the current Deployment to <outdir>/worker-before.yaml, sets image + env, rolls out
#        e17t2r-worker.sh restore <outdir> puts the saved image back and removes HF_MODULES_CACHE (the plan's restore)
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; D=deploy/hope-stt-batch-temporal; O=$2; mkdir -p $O
case $1 in
  apply)
    [ -f $O/worker-before.yaml ] || kubectl -n $NS get $D -o yaml > $O/worker-before.yaml
    OLD=$(kubectl -n $NS get $D -o jsonpath='{.spec.template.spec.containers[?(@.name=="worker")].image}'); echo "$OLD" > $O/worker-image-before.txt
    NEW=${NEW:-$(kubectl -n $NS get deploy hope-stt -o jsonpath='{.spec.template.spec.containers[0].image}')}  # T2-R2: NEW=<image> sets a given build
    echo "worker image $OLD -> $NEW"
    kubectl -n $NS set image $D worker=$NEW
    kubectl -n $NS set env $D -c worker HF_MODULES_CACHE=/tmp/hf-modules
    kubectl -n $NS rollout status $D --timeout=900s | tail -1
    kubectl -n $NS get $D -o jsonpath='image={.spec.template.spec.containers[?(@.name=="worker")].image} env={.spec.template.spec.containers[?(@.name=="worker")].env[?(@.name=="HF_MODULES_CACHE")].value}{"\n"}' ;;
  restore)
    OLD=$(cat $O/worker-image-before.txt)
    kubectl -n $NS set image $D worker=$OLD
    kubectl -n $NS set env $D -c worker HF_MODULES_CACHE-
    kubectl -n $NS rollout status $D --timeout=900s | tail -1
    kubectl -n $NS get $D -o jsonpath='image={.spec.template.spec.containers[?(@.name=="worker")].image} env_hf_modules={.spec.template.spec.containers[?(@.name=="worker")].env[?(@.name=="HF_MODULES_CACHE")].value}{"\n"}' ;;
esac
