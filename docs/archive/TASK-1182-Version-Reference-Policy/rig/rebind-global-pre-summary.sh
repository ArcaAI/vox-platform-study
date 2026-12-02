#!/usr/bin/env bash
# TASK-1182 follow-up: re-point the Global tenant's `case-notes-pre-summary` at Global's OWN
# pre-summary template on hope-v2-dev, through the admin API (owner approval 2026-11-18).
#
# Global's agent v1 binds SYSTEM template 71000000-…0040, which Global cannot read, so the agent
# cannot be validated or republished (TEMPLATE_NOT_FOUND). Global already owns the phase-26 clone
# 14baeb2c-…. This runner:
#   1. branches agent v1 -> v2 (DRAFT), re-binds v2 to the clone (If-Match + expectedVersion),
#      validates and publishes it with activate=true;
#   2. branches the Global `general-medicine-consultation` workflow v1 -> v2 and publishes it with
#      activate=true. Its authored n_presummary agentRef is unpinned, so publish freezes the ACTIVE
#      agent version (v2) and that version's prompt (the clone) into the compiled artifact.
#
# Usage (run it yourself in a terminal; the password prompt needs a real TTY):
#   rebind-global-pre-summary.sh             # dry run (default): GETs only, prints the plan
#   rebind-global-pre-summary.sh --apply     # performs it
# HOPE_API_URL overrides the API base (used to test against a local echo server).
#
# Prints only ids, slugs, versions, statuses and HTTP codes. The token never reaches argv or the
# screen: it lives in a mode-600 header file that curl reads with `-H @file`.
set -euo pipefail
umask 077

BASE="${HOPE_API_URL:-https://api-dev.taphuynh.dev/api/v1}"
TENANT='50000000-0000-0000-0000-000000000000'
AGENT_SLUG='case-notes-pre-summary'
AGENT_V1_ID='9c000000-0000-0000-0002-000000000006'
SYSTEM_TEMPLATE_ID='71000000-0000-0000-0000-000000000040'
CLONE_TEMPLATE_ID='14baeb2c-ff93-88d0-89c7-38f3cb99a9a8'
WORKFLOW_SLUG='general-medicine-consultation'
WORKFLOW_V1_ID='99000000-0000-0000-0002-000000000002'
NODE_ID='n_presummary'

MODE=dry-run
case "${1:-}" in
  '' | --dry-run) MODE=dry-run ;;
  --apply) MODE=apply ;;
  *) echo "usage: $0 [--dry-run|--apply]" >&2; exit 2 ;;
esac

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
AUTH="$WORK/auth.header"
RESP="$WORK/resp.json"
BODY="$WORK/body.json"

die() { echo "ABORT: $*" >&2; exit 1; }

# api METHOD PATH [BODY_FILE] [IF_MATCH_VERSION] -> prints the HTTP code; body lands in $RESP.
api() {
  local method="$1" path="$2" body="${3:-}" ifmatch="${4:-}"
  local -a args=(-sS -o "$RESP" -w '%{http_code}' -X "$method"
    -H "@$AUTH" -H "x-tenant-id: $TENANT" -H 'Accept: application/json')
  if [[ -n "$body" ]]; then args+=(-H 'Content-Type: application/json' --data-binary "@$body"); fi
  if [[ -n "$ifmatch" ]]; then args+=(-H "If-Match: \"$ifmatch\""); fi
  curl "${args[@]}" "$BASE/$path" || true
}

# jget EXPR: evaluate a python expression over the last response (`r`), print the result.
jget() { python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$RESP" "$1"; }

# Error summary: HTTP code, the error `code`, and finding codes. Never the message or a body.
errsum() {
  python3 - "$RESP" <<'PY' 2>/dev/null || true
import json, sys
try:
    r = json.load(open(sys.argv[1]))
except Exception:
    print("  (no JSON body)"); sys.exit()
code = r.get("code") if isinstance(r, dict) else None
fs = (r.get("findings") if isinstance(r, dict) else None) or []
print("  code:", code, "| findings:", ",".join(sorted({str(f.get("code")) for f in fs if isinstance(f, dict)})) or "-")
PY
}

expect() { # expect WANT GOT STEP
  [[ "$2" == "$1" ]] || { echo "  HTTP $2 (expected $1) at: $3" >&2; errsum >&2; die "$3"; }
  echo "  HTTP $2  $3"
}

# --- login --------------------------------------------------------------------------------------
read -rp 'HOPE dev username: ' HOPE_USER
read -rsp 'HOPE dev password: ' HOPE_PASS; echo
[[ -n "$HOPE_PASS" ]] || die 'empty password (run this in a real terminal, not through a chat prompt)'
# The body is built in python from stdin (printf is a builtin: nothing on argv).
printf '%s\n%s\n' "$HOPE_USER" "$HOPE_PASS" | python3 -c '
import json, sys
user, password = sys.stdin.read().split("\n")[:2]
json.dump({"username": user, "password": password}, open(sys.argv[1], "w"))' "$WORK/login.json"
unset HOPE_PASS
code=$(curl -sS -o "$RESP" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "x-tenant-id: $TENANT" \
  --data-binary "@$WORK/login.json" "$BASE/auth/login" || true)
rm -f "$WORK/login.json"
[[ "$code" == 200 ]] || { echo "  login HTTP $code" >&2; errsum >&2; die 'login failed'; }
python3 -c '
import json, sys
token = json.load(open(sys.argv[1])).get("token")
if not token: sys.exit("no token field in the login response")
open(sys.argv[2], "w").write("Authorization: Bearer " + token + "\n")' "$RESP" "$AUTH"
: >"$RESP"
echo "  HTTP 200  login (token stored mode 600, not shown)"

# --- pre-reads (both modes) ---------------------------------------------------------------------
echo "== pre-reads (tenant $TENANT, $BASE)"

expect 200 "$(api GET "admin/agents/$AGENT_V1_ID")" "GET agent $AGENT_V1_ID"
[[ "$(jget 'r["tenantId"]')" == "$TENANT" ]] || die 'agent v1 is not owned by Global'
[[ "$(jget 'r["slug"]')" == "$AGENT_SLUG" ]] || die 'agent slug mismatch'
[[ "$(jget 'r["versionNumber"]')" == 1 ]] || die 'agent is not v1'
[[ "$(jget 'r["status"]')" == PUBLISHED ]] || die 'agent v1 is not PUBLISHED'
[[ "$(jget 'r["isActive"]')" == True ]] || die 'agent v1 is not the active version'
[[ "$(jget '(r.get("instruction") or {}).get("promptTemplateId")')" == "$SYSTEM_TEMPLATE_ID" ]] || die "agent v1 no longer binds $SYSTEM_TEMPLATE_ID (already fixed?)"
[[ "$(jget '"fragments" in (r.get("instruction") or {})')" == False ]] || die 'agent v1 instruction is a composite; this runner handles the single-template form only'
echo "  agent $AGENT_SLUG v1 $AGENT_V1_ID PUBLISHED active, binds $SYSTEM_TEMPLATE_ID v$(jget '(r.get("instruction") or {}).get("promptVersionNumber")')"

expect 200 "$(api GET "admin/agents/$AGENT_V1_ID/versions")" "GET agent versions"
[[ "$(jget 'len(r)')" == 1 ]] || die "agent lineage has $(jget 'len(r)') versions, expected exactly 1 (a leftover draft from an earlier run?)"

expect 200 "$(api GET "admin/prompt-templates/$CLONE_TEMPLATE_ID")" "GET template $CLONE_TEMPLATE_ID (visible to Global)"
[[ "$(jget 'r.get("tenantId")')" == "$TENANT" ]] || die 'clone is not owned by Global'
[[ "$(jget 'r.get("status")')" == APPROVED ]] || die 'clone is not APPROVED'
CLONE_VERSION="$(jget 'r.get("approvedVersionNumber")')"
[[ "$CLONE_VERSION" == 1 ]] || die "clone approved version is $CLONE_VERSION, expected 1"
echo "  template $CLONE_TEMPLATE_ID Global-owned APPROVED v$CLONE_VERSION"

expect 200 "$(api GET "admin/workflow-definitions/$WORKFLOW_V1_ID")" "GET workflow $WORKFLOW_V1_ID"
[[ "$(jget 'r["tenantId"]')" == "$TENANT" ]] || die 'workflow v1 is not owned by Global'
[[ "$(jget 'r["slug"]')" == "$WORKFLOW_SLUG" ]] || die 'workflow slug mismatch'
[[ "$(jget 'r["versionNumber"]')" == 1 ]] || die 'workflow is not v1'
[[ "$(jget 'r["status"]')" == PUBLISHED ]] || die 'workflow v1 is not PUBLISHED'
[[ "$(jget 'r["isActive"]')" == True ]] || die 'workflow v1 is not active'
GRAPH_REF_PINNED="$(jget '"versionNumber" in next(n for n in r["graph"]["nodes"] if n["id"]=="'"$NODE_ID"'")["config"]["agentRef"]')"
[[ "$GRAPH_REF_PINNED" == False ]] || die "authored $NODE_ID agentRef carries a versionNumber; republish would not move it"
WF_PIN="$(jget 'next(n for s in r["compiledConfig"]["stages"] for n in s["nodes"] if n["nodeId"]=="'"$NODE_ID"'")["config"]["agentRef"].get("versionNumber")')"
WF_TPL="$(jget 'next((x["templateId"] for x in r["compiledConfig"]["policyBindings"]["promptTemplateRefs"] if x["nodeId"]=="'"$NODE_ID"'"), None)')"
[[ "$WF_PIN" == 1 ]] || die "workflow v1 compiled $NODE_ID pin is $WF_PIN, expected 1"
[[ "$WF_TPL" == "$SYSTEM_TEMPLATE_ID" ]] || die "workflow v1 $NODE_ID prompt ref is $WF_TPL, expected $SYSTEM_TEMPLATE_ID"
echo "  workflow $WORKFLOW_SLUG v1 $WORKFLOW_V1_ID PUBLISHED active; $NODE_ID authored unpinned, compiled pin v$WF_PIN, prompt ref $WF_TPL"

expect 200 "$(api GET "admin/workflow-definitions/$WORKFLOW_V1_ID/versions")" "GET workflow versions"
[[ "$(jget 'len(r)')" == 1 ]] || die "workflow lineage has $(jget 'len(r)') versions, expected exactly 1 (open draft?)"

cat <<PLAN
== plan
  1. POST admin/agents/$AGENT_V1_ID/versions            -> agent $AGENT_SLUG v2 DRAFT (copy of v1)
  2. PATCH admin/agents/<v2> (If-Match + expectedVersion) -> instruction.promptTemplateId $SYSTEM_TEMPLATE_ID -> $CLONE_TEMPLATE_ID, promptVersionNumber $CLONE_VERSION
  3. POST admin/agents/<v2>/validate                     -> VALIDATED
  4. POST admin/agents/<v2>/publish {activate:true}      -> v2 PUBLISHED + active (v1 stays PUBLISHED, inactive)
  5. POST admin/workflow-definitions/$WORKFLOW_V1_ID/draft -> workflow $WORKFLOW_SLUG v2 draft
  6. POST admin/workflow-definitions/<v2>/validate       -> VALIDATED
  7. POST admin/workflow-definitions/<v2>/publish {activate:true} -> v2 active; $NODE_ID pin -> agent v2, prompt ref -> $CLONE_TEMPLATE_ID
  8. re-read and print agent v2 binding and workflow active version + pin
PLAN

if [[ "$MODE" != apply ]]; then
  echo "== dry run: nothing written. Re-run with --apply to perform the plan."
  exit 0
fi

# --- apply --------------------------------------------------------------------------------------
echo "== apply"
echo '{}' >"$BODY"
expect 201 "$(api POST "admin/agents/$AGENT_V1_ID/versions" "$BODY")" "1. branch agent v1"
AGENT_V2_ID="$(jget 'r["id"]')"
[[ "$(jget 'r["versionNumber"]')" == 2 && "$(jget 'r["status"]')" == DRAFT ]] || die "branch did not produce a v2 DRAFT (id $AGENT_V2_ID)"
AGENT_V2_VER="$(jget 'r["version"]')"
echo "  agent v2 $AGENT_V2_ID DRAFT _version $AGENT_V2_VER"

# Keep every other instruction key (variables included) exactly as branched; change the binding only.
python3 - "$RESP" "$BODY" "$CLONE_TEMPLATE_ID" "$CLONE_VERSION" "$AGENT_V2_VER" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
instruction = dict(r["instruction"])
instruction["promptTemplateId"] = sys.argv[3]
instruction["promptVersionNumber"] = int(sys.argv[4])
json.dump({"instruction": instruction, "expectedVersion": int(sys.argv[5])}, open(sys.argv[2], "w"))
PY
expect 200 "$(api PATCH "admin/agents/$AGENT_V2_ID" "$BODY" "$AGENT_V2_VER")" "2. re-bind agent v2"
[[ "$(jget 'r["instruction"]["promptTemplateId"]')" == "$CLONE_TEMPLATE_ID" ]] || die 'patch did not take'

expect 200 "$(api POST "admin/agents/$AGENT_V2_ID/validate")" "3. validate agent v2"
if [[ "$(jget 'r["status"]')" != VALIDATED ]]; then
  echo "  findings: $(jget '",".join(sorted({f.get("code","?") for f in ((r.get("validationReport") or {}).get("findings") or []) if f.get("severity")=="ERROR"}))')" >&2
  die "agent v2 stayed $(jget 'r["status"]') (draft $AGENT_V2_ID left in place)"
fi

echo '{"activate":true}' >"$BODY"
expect 200 "$(api POST "admin/agents/$AGENT_V2_ID/publish" "$BODY")" "4. publish + activate agent v2"
[[ "$(jget 'r["status"]')" == PUBLISHED && "$(jget 'r["isActive"]')" == True ]] || die 'agent v2 is not PUBLISHED and active'

expect 201 "$(api POST "admin/workflow-definitions/$WORKFLOW_V1_ID/draft")" "5. branch workflow v1"
WORKFLOW_V2_ID="$(jget 'r["id"]')"
[[ "$(jget 'r["versionNumber"]')" == 2 ]] || die "workflow draft is not v2 (id $WORKFLOW_V2_ID)"
echo "  workflow v2 $WORKFLOW_V2_ID $(jget 'r["status"]')"

expect 200 "$(api POST "admin/workflow-definitions/$WORKFLOW_V2_ID/validate")" "6. validate workflow v2"
[[ "$(jget 'r["status"]')" == VALIDATED ]] || die "workflow v2 stayed $(jget 'r["status"]') (draft $WORKFLOW_V2_ID left in place)"

echo '{"activate":true}' >"$BODY"
expect 200 "$(api POST "admin/workflow-definitions/$WORKFLOW_V2_ID/publish" "$BODY")" "7. publish + activate workflow v2"

# --- verify -------------------------------------------------------------------------------------
echo "== verify"
expect 200 "$(api GET "admin/agents/$AGENT_V2_ID")" "re-read agent v2"
echo "  agent $(jget 'r["slug"]') v$(jget 'r["versionNumber"]') $AGENT_V2_ID $(jget 'r["status"]') active=$(jget 'r["isActive"]') binds $(jget 'r["instruction"]["promptTemplateId"]') v$(jget 'r["instruction"].get("promptVersionNumber")')"
expect 200 "$(api GET "admin/agents/$AGENT_V1_ID")" "re-read agent v1"
echo "  agent v1 $AGENT_V1_ID $(jget 'r["status"]') active=$(jget 'r["isActive"]')"
expect 200 "$(api GET "admin/workflow-definitions/$WORKFLOW_V2_ID")" "re-read workflow v2"
echo "  workflow $(jget 'r["slug"]') v$(jget 'r["versionNumber"]') $WORKFLOW_V2_ID $(jget 'r["status"]') active=$(jget 'r["isActive"]')"
echo "  $NODE_ID pin v$(jget 'next(n for s in r["compiledConfig"]["stages"] for n in s["nodes"] if n["nodeId"]=="'"$NODE_ID"'")["config"]["agentRef"].get("versionNumber")'), prompt ref $(jget 'next((x["templateId"] for x in r["compiledConfig"]["policyBindings"]["promptTemplateRefs"] if x["nodeId"]=="'"$NODE_ID"'"), None)')"
echo "== done"
