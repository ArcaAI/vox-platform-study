#!/usr/bin/env bash
# Exercises bcmch-english-only.sh against bcmch-runner-mock.py, one mock per scenario. Local only.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER="$HERE/bcmch-english-only.sh"
MOCK="$HERE/bcmch-runner-mock.py"
OUT="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$OUT"' EXIT
PASS=0 FAIL=0

check() { # check NAME CONDITION-RESULT
  if [[ "$2" == 0 ]]; then echo "  ok   $1"; PASS=$((PASS + 1)); else echo "  FAIL $1"; FAIL=$((FAIL + 1)); fi
}

run() { # run SCENARIO MODE TENANTKEY -> sets RC, LOGF, OUTF
  local scenario="$1" mode="$2" key="${3:-}" port=$((20000 + RANDOM % 20000))
  LOGF="$OUT/$scenario-$mode.log"; OUTF="$OUT/$scenario-$mode.out"; : >"$LOGF"
  python3 "$MOCK" "$port" "$LOGF" "$scenario" & local pid=$!
  for _ in $(seq 50); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 0.1; done
  printf 'owner\nsecret\n%s\n' "$key" | HOPE_API_URL="http://127.0.0.1:$port/api/v1" HOPE_CASCADE_WAIT_SECS=20 \
    bash "$RUNNER" $mode >"$OUTF" 2>&1
  RC=$?
  sleep 2 # let a late cascade thread log
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
}

echo "== dev, dry run (super_admin, no tenant key)"
run dev --dry-run ''
check "exit 0" $([[ $RC == 0 ]]; echo $?)
check "no writes (only GETs + login)" $(! grep -vE '^(GET |POST /api/v1/auth/login |LOGIN )' "$LOGF" | grep -q .; echo $?)
check "no 4xx/5xx" $(! grep -E ' [45][0-9][0-9]$' "$LOGF" | grep -v '^GET / ' | grep -q .; echo $?)
check "login without tenantKey" $(grep -q 'LOGIN tenantKey=absent' "$LOGF"; echo $?)
check "listed workflow pages 0 and 1" $(grep -q 'page=1&limit=50' "$LOGF"; echo $?)
check "plan names v7 for gastro-new-visit" $(grep -q 'gastro-new-visit: POST admin/agents/01a1d3f4-3862-73eb-823b-19c65ea8763e/versions -> v7' "$OUTF"; echo $?)
check "plan names v9 for hematology-revisit (draft v8 exists)" $(grep -q 'hematology-revisit: .* -> v9 DRAFT' "$OUTF"; echo $?)
check "plan names v6 for rheumatology-new-visit (draft v5 exists)" $(grep -q 'rheumatology-new-visit: .* -> v6 DRAFT' "$OUTF"; echo $?)
check "no prompt text printed" $(! grep -qiE 'POLICY TEXT|Malayalam letters|speech recogniser' "$OUTF"; echo $?)
DRY="$OUTF"

echo "== dev, apply (BCMCH tenant admin key)"
run dev --apply 'bcmch-pilot'
check "exit 0" $([[ $RC == 0 ]]; echo $?)
check "login with tenantKey" $(grep -q 'LOGIN tenantKey=set' "$LOGF"; echo $?)
check "policy PATCH + approve 200" $(grep -q "PATCH /api/v1/admin/prompt-templates/01a17699-5d65-786b-9c48-d3e8d788f2b6 200" "$LOGF" && grep -q 'approve 200' "$LOGF"; echo $?)
check "8 agents branched (201)" $([[ $(grep -cE '^POST /api/v1/admin/agents/[^/]+/versions 201$' "$LOGF") == 8 ]]; echo $?)
check "8 agents published" $([[ $(grep -cE '^POST /api/v1/admin/agents/[^/]+/publish 200$' "$LOGF") == 8 ]]; echo $?)
check "4 workflows re-pinned by the runner" $([[ $(grep -cE '^POST /api/v1/admin/workflow-definitions/[^/]+/publish 200$' "$LOGF") == 4 ]]; echo $?)
check "no cascade (all pinned)" $(! grep -q CASCADE "$LOGF"; echo $?)
check "every workflow path = runner" $([[ $(grep -c 'path bcmch_.*: runner' "$OUTF") == 4 ]]; echo $?)
check "verify: all agents on output_language_policy v6" $([[ $(grep -cE 'output_language_policy v6; temperature=0 maxTokens=8192$' "$OUTF") == 8 ]]; echo $?)
check "no 4xx/5xx" $(! grep -E ' [45][0-9][0-9]$' "$LOGF" | grep -v '^GET / ' | grep -q .; echo $?)
check "rollback list printed" $(grep -q 'POST admin/agents/01a1d3f4-3862-73eb-823b-19c65ea8763e/activate' "$OUTF"; echo $?)
check "no prompt text printed" $(! grep -qiE 'POLICY TEXT|Malayalam letters|speech recogniser' "$OUTF"; echo $?)
APPLY="$OUTF"

echo "== follow: bcmch_gen nodes follow-active (cascade path)"
run follow --apply ''
check "exit 0" $([[ $RC == 0 ]]; echo $?)
check "cascade moved bcmch_gen" $(grep -q 'CASCADE workflow bcmch_gen_consultation' "$LOGF"; echo $?)
check "bcmch_gen path = cascade" $(grep -q 'path bcmch_gen_consultation: cascade' "$OUTF"; echo $?)
check "3 workflows re-pinned by the runner" $([[ $(grep -cE '^POST /api/v1/admin/workflow-definitions/[^/]+/publish 200$' "$LOGF") == 3 ]]; echo $?)

for scenario in drift applied wfdraft extradraft; do
  echo "== $scenario: guard aborts before any write (dry run AND apply)"
  for mode in --dry-run --apply; do
    run "$scenario" "$mode" ''
    check "$scenario $mode exits non-zero" $([[ $RC != 0 ]]; echo $?)
    check "$scenario $mode wrote nothing" $(! grep -vE '^(GET |POST /api/v1/auth/login |LOGIN )' "$LOGF" | grep -q .; echo $?)
    check "$scenario $mode says ABORT" $(grep -q '^ABORT:' "$OUTF"; echo $?)
  done
done

echo "== results: $PASS ok, $FAIL failed"
echo "-- dry-run output (dev):"; cat "$DRY"
echo "-- apply output (dev):"; cat "$APPLY"
[[ $FAIL == 0 ]]
