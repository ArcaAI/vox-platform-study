#!/usr/bin/env bash
# TASK-1181 §6 "BCMCH specialty agents (correction to §2.2)", items 1–2 — owner-run, BCMCH tenant
# (01a17699-5b71-…) on hope-v2-dev, through the admin API.
#
#   1. BCMCH output-language policy template 01a17699-5d65-…: v6 = v5 + the F1 English-only paragraph
#      (read verbatim from packages/database/src/prisma/db_main/seed/1181-english-only-wording.ts,
#      POLICY_ADDITION, joined with POLICY_ADDITION_SEPARATOR), then approve v6.
#   2. For each of the 8 active BCMCH specialty agents: branch a new version from the active one;
#      policy fragment key `output_language_policy` (fixes `output_langauge_policy`), pinned to policy
#      v6 (`promptVersionPolicy: pinned`); `parameters.generation.temperature: 0`, `maxTokens: 8192`
#      (other generation keys kept); validate; publish with activate=true.
#   3. TASK-1182 Phase C: activating an agent queues a cascade that republishes workflows whose node
#      FOLLOWS the active version (`follow-active`). Nodes with an authored pin (`pinned`) stay. So:
#      wait for the cascade on any follow-active node, then re-read BCMCH's active workflows and, for
#      any node still pinned to a superseded version of these 8 agents, branch, re-pin, validate,
#      publish and activate that workflow (as task-1181-republish-agents.ts phase 2 did). Each
#      workflow's path is printed: cascade | runner | already-current.
#
# Usage (run it yourself in a terminal; the password prompt needs a real TTY):
#   bcmch-english-only.sh             # dry run (default): GETs only, prints the full plan
#   bcmch-english-only.sh --apply     # performs it
# Env: HOPE_API_URL overrides the API base (used to test against a local mock);
#      HOPE_CASCADE_WAIT_SECS (default 120) bounds the wait for the Phase C cascade.
#
# Prints only ids, slugs, versions, statuses, finding codes and HTTP codes — never prompt text. The
# token never reaches argv or the screen: it lives in a mode-600 header file curl reads with `-H @file`.
set -euo pipefail
umask 077

BASE="${HOPE_API_URL:-https://api-dev.taphuynh.dev/api/v1}"
TENANT='01a17699-5b71-7087-83b1-2bb420751449'
POLICY_ID='01a17699-5d65-786b-9c48-d3e8d788f2b6'
POLICY_FROM=5            # the approved (and newest) policy version today
POLICY_TO=6              # what this runner creates and approves
CASCADE_WAIT="${HOPE_CASCADE_WAIT_SECS:-120}"
UA='curl/8.7.1'          # Cloudflare blocks some default user agents

# slug|active version|active id — read on dev 2026-11-18. Anything else aborts before a write.
EXPECT_AGENTS='gastro-new-visit|6|01a1d3f4-3862-73eb-823b-19c65ea8763e
gastro-revisit|5|01a1c9dd-1855-70c4-b4a2-313fb9c6aeda
general-medicine-new-visit|6|01a1ca56-32f9-77a1-9944-c7c4d17dcfdf
general-medicine-revisit|5|01a1ca56-aaeb-7db4-9dfc-98d24fed324c
hematology-new-visit-summary|8|01a1c9db-a502-7961-9de2-ab2cf284b13c
hematology-revisit|7|01a1c9da-ff83-7b36-a423-5b9217cbcaea
rheumatology-new-visit|4|01a1c9d9-6f28-7073-b184-b13da76cba23
rheumatology-revisit|3|01a1c9da-796e-7651-89f7-275996b4385b'
# Open drafts that already exist in these lineages (tenant work in progress). Left untouched; any
# OTHER open draft aborts the run.
KNOWN_DRAFTS='01a1c9db-6ec8-754b-9098-a2d537eb6d55 01a1c9da-2a9b-7353-8efb-ce104f10348b'

MODE=dry-run
case "${1:-}" in
  '' | --dry-run) MODE=dry-run ;;
  --apply) MODE=apply ;;
  *) echo "usage: $0 [--dry-run|--apply]" >&2; exit 2 ;;
esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORDING="$HERE/../../../../packages/database/src/prisma/db_main/seed/1181-english-only-wording.ts"
[[ -f "$WORDING" ]] || { echo "ABORT: cannot find $WORDING (run from a hope-v2 checkout)" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
AUTH="$WORK/auth.header"
RESP="$WORK/resp.json"
BODY="$WORK/body.json"
STATE="$WORK/state.json"
LIB="$WORK/lib.py"
echo '{}' >"$STATE"

die() { echo "ABORT: $*" >&2; exit 1; }

# ------------------------------------------------------------------------------------------------
# Python helpers. They read the saved responses, never print prompt text, and keep run state in
# $STATE (ids, versions, plan). `py CMD ARGS…` runs one.
cat >"$LIB" <<'PY'
import hashlib, json, re, sys

STATE = sys.argv[1]
CMD = sys.argv[2]
ARGS = sys.argv[3:]
LANG_KEYS = ("output_language_policy", "output_langauge_policy")
TARGET_KEY = "output_language_policy"

def load(path):
    with open(path) as fh:
        return json.load(fh)

def dump(obj, path):
    with open(path, "w") as fh:
        json.dump(obj, fh)

def st():
    return load(STATE)

def save(state):
    dump(state, STATE)

def fail(msg):
    print("ABORT: " + msg, file=sys.stderr)
    sys.exit(1)

def short(digest):
    return digest[:12]

def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def agent_refs(value, out):
    """Every agentRef dict anywhere under value (compiled stages or the authored graph)."""
    if isinstance(value, list):
        for item in value:
            agent_refs(item, out)
    elif isinstance(value, dict):
        for key, child in value.items():
            if key == "agentRef" and isinstance(child, dict) and isinstance(child.get("slug"), str):
                out.append(child)
            else:
                agent_refs(child, out)
    return out

def node_refs(container, id_key):
    """{node id: agentRef} for nodes that carry config.agentRef (graph: `id`, compiled: `nodeId`)."""
    found = {}
    def walk(value):
        if isinstance(value, list):
            for item in value:
                walk(item)
        elif isinstance(value, dict):
            cfg = value.get("config")
            if isinstance(cfg, dict) and isinstance(cfg.get("agentRef"), dict) and isinstance(value.get(id_key), str):
                found[value[id_key]] = cfg["agentRef"]
            for child in value.values():
                walk(child)
    walk(container)
    return found

def authored_policy(ref):
    declared = ref.get("versionPolicy")
    if declared in ("pinned", "follow-active"):
        return declared
    return "pinned" if isinstance(ref.get("versionNumber"), int) else "follow-active"

# ---------------------------------------------------------------- the F1 paragraph, from the seed
if CMD == "addition":
    src, out = ARGS
    text = open(src).read()
    m = re.search(r"export const POLICY_ADDITION =\s*'((?:[^'\\]|\\.)*)';", text)
    s = re.search(r"export const POLICY_ADDITION_SEPARATOR =\s*'((?:[^'\\]|\\.)*)';", text)
    if not m or not s:
        fail("POLICY_ADDITION / POLICY_ADDITION_SEPARATOR not found in the seed wording module")
    unescape = lambda v: v.encode("utf-8").decode("unicode_escape")
    addition, separator = unescape(m.group(1)), unescape(s.group(1))
    if separator != "\n\n" or len(addition) < 100:
        fail("unexpected F1 wording shape in the seed module")
    dump({"addition": addition, "separator": separator}, out)
    print(f"  F1 addition from seed: {len(addition)} chars, sha256 {short(sha(addition))}")

# ---------------------------------------------------------------- policy template pre-read
elif CMD == "check-policy":
    tpl_path, versions_path, v_from_path, f1_path, tenant, policy_id, v_from, base_out, v_to_path, phase_out = ARGS
    tpl, versions, snap, f1 = load(tpl_path), load(versions_path), load(v_from_path), load(f1_path)
    v_from = int(v_from)
    v_to = v_from + 1
    if tpl.get("id") != policy_id or tpl.get("tenantId") != tenant:
        fail("policy template id/tenant mismatch")
    if tpl.get("status") != "APPROVED":
        fail(f"policy template status is {tpl.get('status')}, expected APPROVED")
    numbers = sorted(v.get("versionNumber") for v in versions if isinstance(v, dict))
    if snap.get("versionNumber") != v_from:
        fail("policy version read-back mismatch")
    base = snap.get("content") or ""
    if f1["addition"] in base:
        fail("policy v5 already carries the F1 paragraph (already applied?)")
    new = base + f1["separator"] + f1["addition"]
    # Phase — resumable after a partial apply (2026-11-18: the approve hit a guardrail outage, 503):
    #   fresh    newest is v_from, approved v_from, live content = v_from  -> write + approve
    #   written  newest is v_to and IS the planned text, approved v_from    -> approve only
    #   approved newest is v_to and IS the planned text, approved v_to      -> neither
    # Anything else (an unplanned v6, a v7, a different approved version) aborts.
    approved = tpl.get("approvedVersionNumber")
    if numbers and numbers[-1] == v_from:
        if approved != v_from:
            fail(f"policy approvedVersionNumber is {approved}, expected {v_from}")
        if base != (tpl.get("content") or ""):
            fail(f"policy live content differs from its v{v_from} snapshot")
        phase = "fresh"
    elif numbers and numbers[-1] == v_to:
        snap_to = load(v_to_path)
        if snap_to.get("versionNumber") != v_to or sha(snap_to.get("content") or "") != sha(new):
            fail(f"policy v{v_to} exists but is NOT the planned v{v_from} + F1 text; refusing to resume")
        if approved == v_from:
            phase = "written"
        elif approved == v_to:
            phase = "approved"
        else:
            fail(f"policy approvedVersionNumber is {approved}, expected {v_from} or {v_to}")
    else:
        fail(f"policy newest version is v{numbers[-1] if numbers else '?'}, expected v{v_from} (or a planned v{v_to} to resume)")
    with open(base_out, "w") as fh:
        fh.write(new)
    with open(phase_out, "w") as fh:
        fh.write(phase)
    state = st()
    state["policy"] = {"version": tpl.get("version"), "templateLocked": tpl.get("templateLocked"), "newSha": sha(new), "baseSha": sha(base), "phase": phase}
    save(state)
    print(f"  policy {policy_id} {tpl.get('status')} approved v{approved} (newest v{numbers[-1]}), _version {tpl.get('version')}, templateLocked={tpl.get('templateLocked')}, phase {phase}")
    print(f"  v{v_from} content sha256 {short(sha(base))} -> v{v_to} sha256 {short(sha(new))} ({len(base)} -> {len(new)} chars)")

elif CMD == "policy-body":
    new_path, reason, version, out = ARGS
    content = open(new_path).read()
    dump({"content": content, "changeReason": reason, "expectedVersion": int(version)}, out)

elif CMD == "check-policy-after-patch":
    resp, versions_path, v_to_path, v_from, v_to = ARGS
    tpl, versions, snap = load(resp), load(versions_path), load(v_to_path)
    numbers = sorted(v.get("versionNumber") for v in versions if isinstance(v, dict))
    if numbers[-1] != int(v_to):
        fail(f"after the edit the newest policy version is v{numbers[-1]}, expected v{v_to}")
    if tpl.get("approvedVersionNumber") != int(v_from):
        fail("the edit moved approvedVersionNumber; expected it unchanged until approval")
    if sha(snap.get("content") or "") != st()["policy"]["newSha"]:
        fail(f"policy v{v_to} content is not the planned text")
    print(f"  policy v{v_to} written (sha256 {short(st()['policy']['newSha'])}), _version {tpl.get('version')}, still serving v{v_from}", file=sys.stderr)
    print(tpl.get("version"))

elif CMD == "cascade-summary":
    tpl = load(ARGS[0])
    cascade = tpl.get("cascade")
    if not cascade:
        print("  approve cascade: none reported")
    else:
        safe = {k: v for k, v in cascade.items() if isinstance(v, (int, str, bool)) and k not in ("message",)}
        print("  approve cascade: " + json.dumps(safe, sort_keys=True))

# ---------------------------------------------------------------- agents pre-read + plan
elif CMD == "check-agents":
    agents_path, expect_spec, known_drafts, policy_id, v_to = ARGS
    rows = load(agents_path)
    if isinstance(rows, dict) and isinstance(rows.get("data"), list):
        rows = rows["data"]
    known = set(known_drafts.split())
    state = st()
    plan = []
    for line in expect_spec.strip().splitlines():
        slug, want_v, want_id = line.split("|")
        lineage = [r for r in rows if r.get("slug") == slug]
        active = [r for r in lineage if r.get("isActive") is True and r.get("status") == "PUBLISHED"]
        if len(active) != 1:
            fail(f"{slug}: {len(active)} active PUBLISHED versions, expected 1")
        a = active[0]
        if a.get("id") != want_id or a.get("versionNumber") != int(want_v):
            fail(f"{slug}: active is v{a.get('versionNumber')} {a.get('id')}, expected v{want_v} {want_id} (moved since 2026-11-18; re-read and update EXPECT_AGENTS)")
        drafts = [r for r in lineage if r.get("status") in ("DRAFT", "VALIDATED")]
        unknown = [d for d in drafts if d.get("id") not in known]
        if unknown:
            fail(f"{slug}: unexpected open draft(s) " + ", ".join(f"v{d.get('versionNumber')} {d.get('id')}" for d in unknown))
        frags = (a.get("instruction") or {}).get("fragments")
        if not isinstance(frags, list):
            fail(f"{slug}: active instruction is not a fragment composite")
        pol = [f for f in frags if isinstance(f, dict) and f.get("promptTemplateId") == policy_id]
        if len(pol) != 1:
            fail(f"{slug}: {len(pol)} fragments bind the policy template, expected 1")
        p = pol[0]
        if p.get("key") not in LANG_KEYS:
            fail(f"{slug}: policy fragment key is {p.get('key')!r}")
        if any(f.get("key") == TARGET_KEY for f in frags if f is not p):
            fail(f"{slug}: another fragment already uses key {TARGET_KEY}")
        pol_policy = p.get("promptVersionPolicy") or ("pinned" if isinstance(p.get("promptVersionNumber"), int) else "latest-approved")
        if pol_policy != "pinned":
            fail(f"{slug}: policy fragment is {pol_policy}; approving v{v_to} would move it by cascade first")
        gen = ((a.get("parameters") or {}).get("generation") or {})
        nxt = max(r.get("versionNumber", 0) for r in lineage) + 1
        entry = {
            "slug": slug, "activeId": a["id"], "activeVersion": a["versionNumber"], "_version": a.get("version"),
            "nextVersion": nxt, "policyKey": p.get("key"), "policyPin": p.get("promptVersionNumber"),
            "temperature": gen.get("temperature"), "maxTokens": gen.get("maxTokens"),
            "drafts": [f"v{d.get('versionNumber')}" for d in drafts],
        }
        plan.append(entry)
        print(f"  {slug:<29} active v{entry['activeVersion']} {entry['activeId']} _version {entry['_version']}; "
              f"policy key {entry['policyKey']} pinned v{entry['policyPin']}; temperature={entry['temperature']} maxTokens={entry['maxTokens']}"
              + (f"; open drafts {','.join(entry['drafts'])} (left as is)" if entry["drafts"] else ""))
    state["agents"] = plan
    save(state)

elif CMD == "agent-field":
    slug, field = ARGS
    for a in st()["agents"]:
        if a["slug"] == slug:
            print(a[field])
            break
    else:
        fail(f"no plan entry for {slug}")

elif CMD == "agent-slugs":
    print(" ".join(a["slug"] for a in st()["agents"]))

elif CMD == "agent-body":
    draft_path, policy_id, v_to, out = ARGS
    d = load(draft_path)
    instruction = json.loads(json.dumps(d.get("instruction") or {}))
    hit = 0
    for f in instruction.get("fragments") or []:
        if isinstance(f, dict) and f.get("promptTemplateId") == policy_id:
            f["key"] = TARGET_KEY
            f["promptVersionNumber"] = int(v_to)
            f["promptVersionPolicy"] = "pinned"
            hit += 1
    if hit != 1:
        fail(f"draft {d.get('id')}: {hit} policy fragments, expected 1")
    parameters = json.loads(json.dumps(d.get("parameters") or {}))
    gen = dict(parameters.get("generation") or {})
    gen["temperature"] = 0
    gen["maxTokens"] = 8192
    parameters["generation"] = gen
    dump({"instruction": instruction, "parameters": parameters, "expectedVersion": d["version"]}, out)

elif CMD == "check-agent-patched":
    resp, policy_id, v_to = ARGS
    r = load(resp)
    frags = (r.get("instruction") or {}).get("fragments") or []
    pol = [f for f in frags if f.get("promptTemplateId") == policy_id]
    gen = (r.get("parameters") or {}).get("generation") or {}
    ok = (len(pol) == 1 and pol[0].get("key") == TARGET_KEY and pol[0].get("promptVersionNumber") == int(v_to)
          and gen.get("temperature") == 0 and gen.get("maxTokens") == 8192)
    if not ok:
        fail(f"draft {r.get('id')}: the edit did not take")

elif CMD == "findings":
    r = load(ARGS[0])
    report = r.get("validationReport") or {}
    fs = report.get("findings") or []
    codes = sorted({str(f.get("code")) for f in fs if isinstance(f, dict) and f.get("severity") in ("ERROR", "BLOCKING", None)})
    print(",".join(codes) or "-")

# ---------------------------------------------------------------- workflows
elif CMD == "scan-workflows":
    # ARGS: list-page files…, then '--', then full workflow files (GET :id) for the candidates.
    sep = ARGS.index("--")
    full = [load(p) for p in ARGS[sep + 1:]]
    state = st()
    targets = {a["slug"]: a for a in state["agents"]}
    phase = state.get("wfPhase", "pre")
    out = []
    for w in full:
        if not (w.get("status") == "PUBLISHED" and w.get("isActive") is True):
            continue
        compiled = node_refs(w.get("compiledConfig") or {}, "nodeId")
        authored = node_refs(w.get("graph") or {}, "id")
        nodes = []
        for node_id, cref in sorted(compiled.items()):
            slug = cref.get("slug")
            if slug not in targets:
                continue
            aref = authored.get(node_id, {})
            want = targets[slug]["activeVersion"] if phase == "pre" else targets[slug]["newVersion"]
            nodes.append({"nodeId": node_id, "slug": slug, "compiledPin": cref.get("versionNumber"),
                          "policy": authored_policy(aref), "authoredPin": aref.get("versionNumber"), "want": want})
        if nodes:
            out.append({"id": w["id"], "slug": w.get("slug"), "versionNumber": w.get("versionNumber"), "_version": w.get("version"), "nodes": nodes})
    state["workflows_" + phase] = out
    save(state)
    for w in out:
        print(f"  workflow {w['slug']} v{w['versionNumber']} {w['id']} _version {w['_version']}")
        for n in w["nodes"]:
            mark = "current" if n["compiledPin"] == n["want"] else f"behind (want v{n['want']})"
            print(f"    {n['nodeId']:<20} {n['slug']:<29} {n['policy']:<13} compiled pin v{n['compiledPin']} — {mark}")

elif CMD == "wf-list-candidates":
    # Active PUBLISHED rows from list pages, plus every open draft id per lineage slug.
    rows = []
    for p in ARGS:
        page = load(p)
        rows.extend(page.get("data") if isinstance(page, dict) else page)
    state = st()
    state["wfOpenDrafts"] = sorted({r.get("slug") for r in rows if r.get("status") in ("DRAFT", "VALIDATED")})
    save(state)
    print(" ".join(r["id"] for r in rows if r.get("status") == "PUBLISHED" and r.get("isActive") is True))

elif CMD == "page-info":
    page = load(ARGS[0])
    data = page.get("data") if isinstance(page, dict) else page
    count = page.get("count", len(data)) if isinstance(page, dict) else len(data)
    print(f"{len(data)} {count}")

elif CMD == "wf-guard-drafts":
    state = st()
    slugs = {w["slug"] for w in state.get("workflows_pre", [])}
    clash = sorted(slugs & set(state.get("wfOpenDrafts", [])))
    if clash:
        fail("open workflow draft(s) in " + ", ".join(clash) + " — createDraft would refuse (OPEN_DRAFT_EXISTS)")

elif CMD == "set-new-versions":
    # After the agents: every target's new active version = its planned next version.
    state = st()
    for a in state["agents"]:
        a["newVersion"] = a.get("publishedVersion", a["nextVersion"])
    state["wfPhase"] = "post"
    save(state)

elif CMD == "record-published":
    slug, version, new_id = ARGS
    state = st()
    for a in state["agents"]:
        if a["slug"] == slug:
            a["publishedVersion"] = int(version)
            a["newId"] = new_id
    save(state)

elif CMD == "wf-stale":
    # Print `<id> <policyclass>` per active workflow still behind: `follow` if any stale node follows
    # the active version, else `pinned`.
    for w in st().get("workflows_post", []):
        stale = [n for n in w["nodes"] if n["compiledPin"] != n["want"]]
        if not stale:
            continue
        cls = "follow" if any(n["policy"] == "follow-active" for n in stale) else "pinned"
        print(f"{w['id']} {cls}")

elif CMD == "wf-body":
    draft_path, out = ARGS
    d = load(draft_path)
    targets = {a["slug"]: a["newVersion"] for a in st()["agents"]}
    graph = json.loads(json.dumps(d.get("graph") or {}))
    moved = 0
    for ref in agent_refs(graph, []):
        slug = ref.get("slug")
        if slug in targets and isinstance(ref.get("versionNumber"), int) and ref["versionNumber"] != targets[slug]:
            ref["versionNumber"] = targets[slug]
            moved += 1
    if moved == 0:
        fail(f"workflow draft {d.get('id')}: no authored pin to move")
    dump({"graph": graph, "expectedVersion": d["version"]}, out)
    print(moved)

elif CMD == "wf-pins":
    r = load(ARGS[0])
    targets = {a["slug"]: a["newVersion"] for a in st()["agents"]}
    bad = []
    for node_id, ref in sorted(node_refs(r.get("compiledConfig") or {}, "nodeId").items()):
        if ref.get("slug") in targets:
            ok = ref.get("versionNumber") == targets[ref["slug"]]
            print(f"    {node_id:<20} {ref['slug']:<29} pin v{ref.get('versionNumber')} {'ok' if ok else 'BEHIND'}")
            if not ok:
                bad.append(node_id)
    if bad:
        sys.exit(3)

else:
    fail("unknown helper " + CMD)
PY
py() { python3 "$LIB" "$STATE" "$@"; }

# api METHOD PATH [BODY_FILE] [IF_MATCH_VERSION] [OUT_FILE] -> prints the HTTP code; body lands in OUT ($RESP).
api() {
  local method="$1" path="$2" body="${3:-}" ifmatch="${4:-}" out="${5:-$RESP}"
  local -a args=(-sS -A "$UA" -o "$out" -w '%{http_code}' -X "$method"
    -H "@$AUTH" -H "x-tenant-id: $TENANT" -H 'Accept: application/json')
  if [[ -n "$body" ]]; then args+=(-H 'Content-Type: application/json' --data-binary "@$body"); fi
  if [[ -n "$ifmatch" ]]; then args+=(-H "If-Match: \"$ifmatch\""); fi
  curl "${args[@]}" "$BASE/$path" || true
}

# jget EXPR [FILE]: evaluate a python expression over a saved response (`r`), print the result.
jget() { python3 -c 'import json,sys; r=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "${2:-$RESP}" "$1"; }

# Error summary: HTTP code, the error `code`, finding codes. Never the message or a body.
errsum() {
  python3 - "${1:-$RESP}" <<'PY' 2>/dev/null || true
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

expect() { # expect WANT GOT STEP [FILE]
  [[ "$2" == "$1" ]] || { echo "  HTTP $2 (expected $1) at: $3" >&2; errsum "${4:-$RESP}" >&2; die "$3"; }
  echo "  HTTP $2  $3"
}

ROLLBACK=()

# ------------------------------------------------------------------------------------------------
# login — either a BCMCH service account (HOPE_SVC_ENV=<file with HOPE_SVC_CLIENT_ID/SECRET>,
# exchanged at POST auth/service-token, no prompt) or an interactive user login below.
if [[ -n "${HOPE_SVC_ENV:-}" ]]; then
  python3 - "$HOPE_SVC_ENV" "$WORK/svc.json" "$TENANT" <<'PY'
import json, sys
env = dict(l.split("=", 1) for l in open(sys.argv[1]).read().splitlines() if "=" in l)
json.dump({"clientId": env["HOPE_SVC_CLIENT_ID"], "clientSecret": env["HOPE_SVC_CLIENT_SECRET"], "workingTenantId": sys.argv[3]}, open(sys.argv[2], "w"))
PY
  code=$(curl -sS -A "$UA" -o "$RESP" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    --data-binary "@$WORK/svc.json" "$BASE/auth/service-token" || true)
  rm -f "$WORK/svc.json"
  [[ "$code" == 200 || "$code" == 201 ]] || { echo "  service-token HTTP $code" >&2; errsum >&2; die 'service-account login failed'; }
  python3 -c '
import json, sys
r = json.load(open(sys.argv[1])); r = r.get("data", r)
token = r.get("accessToken") or r.get("token")
if not token: sys.exit("no accessToken in the service-token response")
# A service-account token rides its own header (unified-auth.guard.ts SERVICE_ACCOUNT_TOKEN_HEADER).
open(sys.argv[2], "w").write("X-Service-Account-Token: " + token + "\n")' "$RESP" "$AUTH"
  : >"$RESP"
  echo "  HTTP $code  service-account login (token stored mode 600, not shown)"
else
read -rp 'HOPE dev username: ' HOPE_USER
read -rsp 'HOPE dev password: ' HOPE_PASS; echo
[[ -n "$HOPE_PASS" ]] || die 'empty password (run this in a real terminal, not through a chat prompt)'
read -rp 'Tenant key (blank for super_admin; a BCMCH tenant admin uses bcmch-pilot): ' HOPE_TENANT_KEY
# The body is built in python from stdin (printf is a builtin: nothing on argv).
printf '%s\n%s\n%s\n' "$HOPE_USER" "$HOPE_PASS" "$HOPE_TENANT_KEY" | python3 -c '
import json, sys
user, password, tenant_key = (sys.stdin.read().split("\n") + ["", "", ""])[:3]
body = {"username": user, "password": password}
if tenant_key.strip():
    body["tenantKey"] = tenant_key.strip()
json.dump(body, open(sys.argv[1], "w"))' "$WORK/login.json"
unset HOPE_PASS
code=$(curl -sS -A "$UA" -o "$RESP" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "x-tenant-id: $TENANT" \
  --data-binary "@$WORK/login.json" "$BASE/auth/login" || true)
rm -f "$WORK/login.json"
[[ "$code" == 200 || "$code" == 201 ]] || { echo "  login HTTP $code" >&2; errsum >&2; die 'login failed'; }
python3 -c '
import json, sys
token = json.load(open(sys.argv[1])).get("token")
if not token: sys.exit("no token field in the login response")
open(sys.argv[2], "w").write("Authorization: Bearer " + token + "\n")' "$RESP" "$AUTH"
: >"$RESP"
echo "  HTTP $code  login (token stored mode 600, not shown)"
fi

# ------------------------------------------------------------------------------------------------
echo "== pre-reads (tenant $TENANT, $BASE, mode $MODE)"
py addition "$WORDING" "$WORK/f1.json"

# 1. policy template
expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID" '' '' "$WORK/tpl.json")" "GET policy template" "$WORK/tpl.json"
expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID/versions" '' '' "$WORK/tplv.json")" "GET policy versions" "$WORK/tplv.json"
expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID/versions/$POLICY_FROM" '' '' "$WORK/tplv5.json")" "GET policy v$POLICY_FROM" "$WORK/tplv5.json"
echo '{}' >"$WORK/tplv6-pre.json"
if [[ "$(jget "any(isinstance(v, dict) and v.get('versionNumber') == $POLICY_TO for v in r)" "$WORK/tplv.json")" == True ]]; then
  expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID/versions/$POLICY_TO" '' '' "$WORK/tplv6-pre.json")" "GET policy v$POLICY_TO (resume)" "$WORK/tplv6-pre.json"
fi
py check-policy "$WORK/tpl.json" "$WORK/tplv.json" "$WORK/tplv5.json" "$WORK/f1.json" "$TENANT" "$POLICY_ID" "$POLICY_FROM" "$WORK/policy-new.txt" "$WORK/tplv6-pre.json" "$WORK/policy-phase.txt"
POLICY_PHASE="$(cat "$WORK/policy-phase.txt")"
POLICY_VER="$(jget 'r["version"]' "$WORK/tpl.json")"

# 2. agents
expect 200 "$(api GET 'admin/agents' '' '' "$WORK/agents.json")" "GET agents (all versions)" "$WORK/agents.json"
py check-agents "$WORK/agents.json" "$EXPECT_AGENTS" "$KNOWN_DRAFTS" "$POLICY_ID" "$POLICY_TO"

# 3. workflows: list every page, then GET each active one in full
list_workflows() { # -> candidate ids in $WORK/wfids.txt; page files in $WORK/wfpage-*.json (no subshell: die must exit)
  local page=0 got=0 total=1 files=()
  rm -f "$WORK"/wfpage-*.json
  while (( got < total )); do
    local f="$WORK/wfpage-$page.json"
    local c; c="$(api GET "admin/workflow-definitions?page=$page&limit=50" '' '' "$f")"
    [[ "$c" == 200 ]] || { echo "  HTTP $c at: GET workflow page $page" >&2; errsum "$f" >&2; die "GET workflow page $page"; }
    read -r n total <<<"$(py page-info "$f")"
    files+=("$f"); got=$(( got + n )); page=$(( page + 1 ))
    (( n > 0 )) || break
    (( page < 40 )) || die 'workflow listing did not end after 40 pages'
  done
  py wf-list-candidates "${files[@]}" >"$WORK/wfids.txt"
}
scan_workflows() { # fetch every active candidate in full, then classify
  list_workflows
  local files=() i=0
  for id in $(cat "$WORK/wfids.txt"); do
    local f="$WORK/wf-$i.json"
    local c; c="$(api GET "admin/workflow-definitions/$id" '' '' "$f")"
    [[ "$c" == 200 ]] || { echo "  HTTP $c at: GET workflow $id" >&2; errsum "$f" >&2; die "GET workflow $id"; }
    files+=("$f"); i=$(( i + 1 ))
  done
  py scan-workflows -- "${files[@]}"
}
echo "  workflows referencing these agents (active, published):"
scan_workflows
py wf-guard-drafts

# ------------------------------------------------------------------------------------------------
echo "== plan"
echo "  1. PATCH admin/prompt-templates/$POLICY_ID (If-Match \"$POLICY_VER\" + expectedVersion, changeReason) -> v$POLICY_TO = v$POLICY_FROM + F1 paragraph"
echo "  2. POST admin/prompt-templates/$POLICY_ID/approve (If-Match + expectedVersion, reason) -> approved v$POLICY_TO"
echo "     (BCMCH bindings are pinned, OD-6: the approve cascade moves no agent; the guard above refused any latest-approved one)"
n=3
for slug in $(py agent-slugs); do
  echo "  $n. $slug: POST admin/agents/$(py agent-field "$slug" activeId)/versions -> v$(py agent-field "$slug" nextVersion) DRAFT;" \
       "PATCH (If-Match + expectedVersion): key $(py agent-field "$slug" policyKey) -> output_language_policy, policy v$(py agent-field "$slug" policyPin) -> v$POLICY_TO pinned," \
       "temperature $(py agent-field "$slug" temperature) -> 0, maxTokens $(py agent-field "$slug" maxTokens) -> 8192; validate; publish {activate:true}"
  n=$(( n + 1 ))
done
echo "  $n. wait up to ${CASCADE_WAIT}s for the Phase C cascade on any follow-active node; then, per active workflow still pinned behind:"
echo "     POST admin/workflow-definitions/<active>/draft; PATCH graph pins (If-Match + expectedVersion); validate; publish {activate:true}"
echo "  $(( n + 1 )). re-read and print: policy approved version; each agent's active version and policy pin; each workflow's path and pins"

if [[ "$MODE" != apply ]]; then
  echo "== dry run: nothing written. Re-run with --apply to perform the plan."
  exit 0
fi

# ------------------------------------------------------------------------------------------------
echo "== apply"

# 1–2. policy v6 + approve (each skipped when the pre-read found it already done: phase written / approved)
if [[ "$POLICY_PHASE" == fresh ]]; then
  py policy-body "$WORK/policy-new.txt" "TASK-1181 F1: English-only wording added to BCMCH output-language policy (owner-run runner)" "$POLICY_VER" "$BODY"
  expect 200 "$(api PATCH "admin/prompt-templates/$POLICY_ID" "$BODY" "$POLICY_VER")" "1. write policy v$POLICY_TO"
  cp "$RESP" "$WORK/tpl-after.json"
  expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID/versions" '' '' "$WORK/tplv.json")" "re-read policy versions" "$WORK/tplv.json"
  expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID/versions/$POLICY_TO" '' '' "$WORK/tplv6.json")" "re-read policy v$POLICY_TO" "$WORK/tplv6.json"
  POLICY_VER2="$(py check-policy-after-patch "$WORK/tpl-after.json" "$WORK/tplv.json" "$WORK/tplv6.json" "$POLICY_FROM" "$POLICY_TO")"
  [[ "$POLICY_VER2" =~ ^[0-9]+$ ]] || die 'policy re-read after the edit failed'
  # (a failed check inside $(...) exits only the subshell; the regex above catches it.)
else
  echo "  1. write policy v$POLICY_TO: already done (phase $POLICY_PHASE), skipped"
  POLICY_VER2="$POLICY_VER"
fi
if [[ "$POLICY_PHASE" != approved ]]; then
  python3 -c 'import json,sys; json.dump({"reason": sys.argv[1], "expectedVersion": int(sys.argv[2])}, open(sys.argv[3], "w"))' \
    "TASK-1181 F1: approve BCMCH output-language policy v6 (owner-run runner)" "$POLICY_VER2" "$BODY"
  expect 200 "$(api POST "admin/prompt-templates/$POLICY_ID/approve" "$BODY" "$POLICY_VER2")" "2. approve policy v$POLICY_TO"
  [[ "$(jget 'r.get("approvedVersionNumber")')" == "$POLICY_TO" ]] || die "policy approvedVersionNumber is $(jget 'r.get("approvedVersionNumber")') after approve"
  py cascade-summary "$RESP"
else
  echo "  2. approve policy v$POLICY_TO: already approved, skipped"
fi

# 3. agents
for slug in $(py agent-slugs); do
  ACTIVE_ID="$(py agent-field "$slug" activeId)"
  NEXT="$(py agent-field "$slug" nextVersion)"
  echo '{}' >"$BODY"
  expect 201 "$(api POST "admin/agents/$ACTIVE_ID/versions" "$BODY")" "$slug: branch v$(py agent-field "$slug" activeVersion)"
  DRAFT_ID="$(jget 'r["id"]')"
  [[ "$(jget 'r["versionNumber"]')" == "$NEXT" && "$(jget 'r["status"]')" == DRAFT ]] || die "$slug: branch gave v$(jget 'r["versionNumber"]') $(jget 'r["status"]') (expected v$NEXT DRAFT; draft $DRAFT_ID left in place)"
  DRAFT_VER="$(jget 'r["version"]')"
  cp "$RESP" "$WORK/draft.json"
  py agent-body "$WORK/draft.json" "$POLICY_ID" "$POLICY_TO" "$BODY"
  expect 200 "$(api PATCH "admin/agents/$DRAFT_ID" "$BODY" "$DRAFT_VER")" "$slug: edit v$NEXT $DRAFT_ID"
  py check-agent-patched "$RESP" "$POLICY_ID" "$POLICY_TO"
  expect 200 "$(api POST "admin/agents/$DRAFT_ID/validate")" "$slug: validate v$NEXT"
  [[ "$(jget 'r["status"]')" == VALIDATED ]] || die "$slug: v$NEXT stayed $(jget 'r["status"]'), findings $(py findings "$RESP") (draft $DRAFT_ID left in place)"
  echo '{"activate":true}' >"$BODY"
  expect 200 "$(api POST "admin/agents/$DRAFT_ID/publish" "$BODY")" "$slug: publish + activate v$NEXT"
  [[ "$(jget 'r["status"]')" == PUBLISHED && "$(jget 'r["isActive"]')" == True ]] || die "$slug: v$NEXT is not PUBLISHED and active"
  py record-published "$slug" "$(jget 'r["versionNumber"]')" "$DRAFT_ID"
  ROLLBACK+=("POST admin/agents/$ACTIVE_ID/activate   # $slug back to v$(py agent-field "$slug" activeVersion)")
done
py set-new-versions

# 4. workflows: wait for the cascade on follow-active nodes, then re-pin what is still pinned behind
echo "== workflows"
deadline=$(( SECONDS + CASCADE_WAIT ))
while :; do
  scan_workflows >"$WORK/scan.txt"
  stale="$(py wf-stale)"
  if ! grep -q ' follow$' <<<"$stale" || (( SECONDS >= deadline )); then break; fi
  echo "  waiting for the Phase C cascade on follow-active node(s)…"
  sleep 5
done
cat "$WORK/scan.txt"
if grep -q ' follow$' <<<"$stale"; then
  echo "  WARNING: follow-active node(s) still behind after ${CASCADE_WAIT}s: $(grep ' follow$' <<<"$stale" | cut -d' ' -f1 | tr '\n' ' ')" >&2
fi

# Path per workflow: compare the pre-run active ids with the current ones.
python3 - "$STATE" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
now = {w["slug"]: w for w in s.get("workflows_post", [])}
for w in s.get("workflows_pre", []):
    cur = now.get(w["slug"])
    if cur is None:
        print(f"  path {w['slug']}: no longer active (check by hand)")
        continue
    stale = [n for n in cur["nodes"] if n["compiledPin"] != n["want"]]
    if cur["id"] != w["id"] and not stale:
        print(f"  path {w['slug']}: cascade (v{w['versionNumber']} -> v{cur['versionNumber']} {cur['id']})")
    elif not stale:
        print(f"  path {w['slug']}: already-current")
    else:
        print(f"  path {w['slug']}: runner (v{cur['versionNumber']} {cur['id']} still pins behind)")
PY

FAILED_WF=0
while read -r WF_ID WF_CLASS; do
  [[ -n "$WF_ID" ]] || continue
  if [[ "$WF_CLASS" == follow ]]; then
    echo "  SKIP $WF_ID: a follow-active node is still behind; the cascade owns it (re-run later or republish by hand)" >&2
    FAILED_WF=1; continue
  fi
  expect 200 "$(api GET "admin/workflow-definitions/$WF_ID" '' '' "$WORK/wfa.json")" "re-read workflow $WF_ID" "$WORK/wfa.json"
  WF_SLUG="$(jget 'r["slug"]' "$WORK/wfa.json")"; WF_V="$(jget 'r["versionNumber"]' "$WORK/wfa.json")"
  c="$(api POST "admin/workflow-definitions/$WF_ID/draft")"
  tries=0
  while [[ "$c" == 409 ]] && (( tries < 6 )); do # a cascade job may hold a draft open briefly
    echo "  HTTP 409 on draft ($(errsum | tr -d '\n')), retrying in 5s"; sleep 5; tries=$(( tries + 1 ))
    c="$(api POST "admin/workflow-definitions/$WF_ID/draft")"
  done
  expect 201 "$c" "$WF_SLUG: branch v$WF_V"
  WD_ID="$(jget 'r["id"]')"; WD_V="$(jget 'r["versionNumber"]')"
  cp "$RESP" "$WORK/wfd.json"
  moved="$(py wf-body "$WORK/wfd.json" "$BODY")"
  expect 200 "$(api PATCH "admin/workflow-definitions/$WD_ID" "$BODY" "$(jget 'r["version"]' "$WORK/wfd.json")")" "$WF_SLUG: re-pin $moved node(s) in v$WD_V $WD_ID"
  expect 200 "$(api POST "admin/workflow-definitions/$WD_ID/validate")" "$WF_SLUG: validate v$WD_V"
  [[ "$(jget 'r["status"]')" == VALIDATED ]] || die "$WF_SLUG: v$WD_V stayed $(jget 'r["status"]'), findings $(py findings "$RESP") (draft $WD_ID left in place)"
  echo '{"activate":true}' >"$BODY"
  expect 200 "$(api POST "admin/workflow-definitions/$WD_ID/publish" "$BODY")" "$WF_SLUG: publish + activate v$WD_V"
  ROLLBACK+=("POST admin/workflow-definitions/$WF_ID/activate   # $WF_SLUG back to v$WF_V")
done <<<"$(py wf-stale)"

# ------------------------------------------------------------------------------------------------
echo "== verify"
expect 200 "$(api GET "admin/prompt-templates/$POLICY_ID")" "re-read policy"
echo "  policy $POLICY_ID $(jget 'r["status"]') approved v$(jget 'r.get("approvedVersionNumber")')"
expect 200 "$(api GET 'admin/agents' '' '' "$WORK/agents2.json")" "re-read agents" "$WORK/agents2.json"
python3 - "$WORK/agents2.json" "$STATE" "$POLICY_ID" <<'PY'
import json, sys
rows = json.load(open(sys.argv[1]))
rows = rows.get("data", rows) if isinstance(rows, dict) else rows
state = json.load(open(sys.argv[2]))
bad = 0
for a in state["agents"]:
    act = [r for r in rows if r.get("slug") == a["slug"] and r.get("isActive") is True]
    r = act[0] if act else {}
    pol = [f for f in (r.get("instruction") or {}).get("fragments") or [] if f.get("promptTemplateId") == sys.argv[3]]
    gen = (r.get("parameters") or {}).get("generation") or {}
    line = (f"  {a['slug']:<29} active v{r.get('versionNumber')} {r.get('id')}; "
            f"{pol[0].get('key') if pol else '?'} v{pol[0].get('promptVersionNumber') if pol else '?'}; "
            f"temperature={gen.get('temperature')} maxTokens={gen.get('maxTokens')}")
    ok = r.get("versionNumber") == a.get("newVersion") and pol and pol[0].get("key") == "output_language_policy"
    print(line + ("" if ok else "  <-- UNEXPECTED"))
    bad += 0 if ok else 1
sys.exit(1 if bad else 0)
PY
scan_workflows
if [[ -n "$(py wf-stale)" ]]; then FAILED_WF=1; echo "  some workflow node is still behind (see above)" >&2; fi

echo "== rollback (one call each, newest first; not run)"
for (( i=${#ROLLBACK[@]}-1; i>=0; i-- )); do echo "  ${ROLLBACK[$i]}"; done
echo "  policy: approval cannot be undone by this runner; agents pinned to v$POLICY_FROM keep serving v$POLICY_FROM."
(( FAILED_WF == 0 )) || die 'finished with workflow(s) not current'
echo "== done"
