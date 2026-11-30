#!/bin/bash
# TASK-1184 E-17 T2-R2 (lab-srv-1): give the lab hope-api the deployment main d2449d2 volume (/tmp emptyDir, sizeLimit 4Gi)
# for the F-T2R-2 upload spool. User's word in the L-LAB session 2026-11-29: "Yes, run T2-R2 (Recommended)".
# usage: e17t2r2-api-tmp.sh apply <outdir>    saves the Deployment to <outdir>/api-before.yaml, adds volume + mount, rolls out
#        e17t2r2-api-tmp.sh restore <outdir>  removes them again (the lab api had no volumes before)
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; NS=hope-v2; D=deploy/hope-api; O=$2; mkdir -p $O
case $1 in
  apply)
    [ -f $O/api-before.yaml ] || kubectl -n $NS get $D -o yaml > $O/api-before.yaml
    [ -z "$(kubectl -n $NS get $D -o jsonpath='{.spec.template.spec.volumes}')" ] || { echo "hope-api already has volumes: not patched"; exit 1; }
    kubectl -n $NS patch $D --type=json -p='[{"op":"add","path":"/spec/template/spec/volumes","value":[{"name":"tmp","emptyDir":{"sizeLimit":"4Gi"}}]},{"op":"add","path":"/spec/template/spec/containers/0/volumeMounts","value":[{"name":"tmp","mountPath":"/tmp"}]}]'
    kubectl -n $NS rollout status $D --timeout=600s | tail -1 ;;
  restore)
    kubectl -n $NS patch $D --type=json -p='[{"op":"remove","path":"/spec/template/spec/containers/0/volumeMounts"},{"op":"remove","path":"/spec/template/spec/volumes"}]'
    kubectl -n $NS rollout status $D --timeout=600s | tail -1 ;;
esac
kubectl -n $NS get $D -o jsonpath='image={.spec.template.spec.containers[0].image} vols={.spec.template.spec.volumes} mounts={.spec.template.spec.containers[0].volumeMounts}{"\n"}'
