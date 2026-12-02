export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
R=registry.taphuynh.dev/arca/hope-v2
API=$R/api@sha256:4628b4f8d78d52dce36a43fa5dfbe3a059cf19216e886daa4b8aa23899f8ea33
STT=$R/stt-ml-runtime@sha256:0839e2657e85708fcaf953b6e47e6f875d35fd7a1967d3dfd3e58e0432288e71
SW=$R/stt-worker@sha256:0674b17bd32e1e318cff0a318f82f2bcc87f986c0b2a11143cb2972174c5258b
N="-n hope-v2"
for d in hope-api hope-checkpoint-worker hope-model-publisher; do c=$(kubectl $N get deploy $d -o jsonpath='{.spec.template.spec.containers[0].name}'); kubectl $N set image deploy/$d $c=$API; done
for d in hope-stt hope-stt-batch-temporal; do c=$(kubectl $N get deploy $d -o jsonpath='{.spec.template.spec.containers[0].name}'); kubectl $N set image deploy/$d $c=$STT; done
c=$(kubectl $N get deploy hope-stt-worker -o jsonpath='{.spec.template.spec.containers[0].name}'); kubectl $N set image deploy/hope-stt-worker $c=$SW
for d in hope-api hope-checkpoint-worker hope-model-publisher hope-stt; do kubectl $N rollout status deploy/$d --timeout=420s; done
kubectl $N get pods -o wide | grep -E 'hope-api|checkpoint|model-pub|hope-stt' 
kubectl $N get deploy -o json | jq -r '.items[] | [.metadata.name, (.spec.replicas|tostring), ([.spec.template.spec.containers[].image]|join(","))] | join(" ")' | grep -E 'api@|stt'
