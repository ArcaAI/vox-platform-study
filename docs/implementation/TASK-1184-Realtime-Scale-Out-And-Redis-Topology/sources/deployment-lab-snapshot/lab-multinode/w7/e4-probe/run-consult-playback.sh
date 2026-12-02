#!/bin/bash
# TASK-1184 E-11: run the consultation-bound playback driver as the lab test clinician (lab-load). The password and
# the token stay in this process's env / a 0600 temp file, never on argv or in output.
# usage: run-consult-playback.sh <out-dir> [duration-s=60] [agent-slug=lab-realtime-transcription-vllm]
set -euo pipefail; umask 077; OUT=$1; DUR=${2:-60}; AGENT=${3:-lab-realtime-transcription-vllm}
. /root/lab-secrets/e11-clinician.env
export HOPE_CLINICIAN_USERNAME HOPE_CLINICIAN_PASSWORD HOPE_CLINICIAN_TENANT_KEY
export HOPE_API_URL=${HOPE_API_URL:-http://api.hope.invalid}
B=$(mktemp); trap 'rm -f "$B"' EXIT
python3 -c 'import json,os; print(json.dumps({"username":os.environ["HOPE_CLINICIAN_USERNAME"],"password":os.environ["HOPE_CLINICIAN_PASSWORD"],"tenantKey":os.environ["HOPE_CLINICIAN_TENANT_KEY"]}))' > "$B"
HOPE_BEARER=$(curl -sS -m 20 -H 'Content-Type: application/json' --data-binary @"$B" "$HOPE_API_URL/api/v1/auth/login" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("token",""))')
rm -f "$B"; unset HOPE_CLINICIAN_PASSWORD
[ -n "$HOPE_BEARER" ] || { echo "login failed"; exit 1; }
export HOPE_BEARER PATIENT_ID=e11-lab-patient-001 DEPARTMENT_ID=70000000-0000-0000-0001-000000000001 HOPE_STT_AGENT_SLUG=$AGENT
cd /opt/loadgen && /opt/node/bin/node consult-playback.mjs --audio speech/speech-0.wav --duration-s "$DUR" --out "$OUT"
