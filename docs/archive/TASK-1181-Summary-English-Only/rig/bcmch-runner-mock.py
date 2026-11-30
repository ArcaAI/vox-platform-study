#!/usr/bin/env python3
"""Local mock of the admin API calls `bcmch-english-only.sh` makes — for testing the runner only.

State mirrors BCMCH on hope-v2-dev as read on 2026-11-18 (ids, versions, open drafts, pins). Prompt
text is placeholder. The mock enforces what the real gateway enforces for these calls: the
`curl/8.7.1` user agent, `x-tenant-id`, the bearer token, `If-Match` AND body `expectedVersion` on
updates/approve, a confirmation reason, OPEN_DRAFT_EXISTS on a workflow draft, and it runs the
TASK-1182 Phase C cascade (activating an agent republishes workflows whose node is follow-active),
after a short delay as the real queued job does.

Usage: bcmch-runner-mock.py PORT LOGFILE [SCENARIO]
Scenarios: dev (default) | follow | drift | applied | wfdraft | extradraft
"""
import copy
import json
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT, LOG = int(sys.argv[1]), sys.argv[2]
SCENARIO = sys.argv[3] if len(sys.argv) > 3 else "dev"
TENANT = "01a17699-5b71-7087-83b1-2bb420751449"
POLICY_ID = "01a17699-5d65-786b-9c48-d3e8d788f2b6"
TOKEN = "mock-token"


def _seed_addition():
    import os
    seed = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../packages/database/src/prisma/db_main/seed/1181-english-only-wording.ts")
    m = re.search(r"export const POLICY_ADDITION =\s*'((?:[^'\\]|\\.)*)';", open(seed).read())
    return m.group(1)


F1 = _seed_addition()
LOCK = threading.RLock()

ACTIVE = [  # slug, version, id, clinical template, clinical pin, policy key, policy pin
    ("gastro-new-visit", 6, "01a1d3f4-3862-73eb-823b-19c65ea8763e", "01a1c384-7ab0-7ced-9757-ad75640fe0a6", 3, "output_langauge_policy", 5),
    ("gastro-revisit", 5, "01a1c9dd-1855-70c4-b4a2-313fb9c6aeda", "01a1c384-f793-765a-abb3-23dc95dce0b4", 3, "output_language_policy", 5),
    ("general-medicine-new-visit", 6, "01a1ca56-32f9-77a1-9944-c7c4d17dcfdf", "01a1a58b-b193-7457-a96b-d03456713562", 5, "output_language_policy", 1),
    ("general-medicine-revisit", 5, "01a1ca56-aaeb-7db4-9dfc-98d24fed324c", "01a1a58c-7580-70fb-a0eb-46820d152800", 5, "output_language_policy", 1),
    ("hematology-new-visit-summary", 8, "01a1c9db-a502-7961-9de2-ab2cf284b13c", "01a1a0e6-8ba4-711d-8882-d14b02eb9ec0", 5, "output_langauge_policy", 3),
    ("hematology-revisit", 7, "01a1c9da-ff83-7b36-a423-5b9217cbcaea", "01a1a0e9-d428-77d3-842a-788c902c59b7", 5, "output_language_policy", 3),
    ("rheumatology-new-visit", 4, "01a1c9d9-6f28-7073-b184-b13da76cba23", "01a1a582-2fdd-755a-b9fc-750432151501", 5, "output_language_policy", 3),
    ("rheumatology-revisit", 3, "01a1c9da-796e-7651-89f7-275996b4385b", "01a1a583-e101-7ff6-b3ca-bf4e6ee44d17", 5, "output_language_policy", 3),
]
DRAFTS = [("hematology-revisit", 8, "01a1c9db-6ec8-754b-9098-a2d537eb6d55"), ("rheumatology-new-visit", 5, "01a1c9da-2a9b-7353-8efb-ce104f10348b")]
WORKFLOWS = [  # slug, version, id, new-visit slug, revisit slug
    ("bcmch_gastro_consulatation", 3, "01a1e9a6-f5ef-77b1-a9ef-9e9b50026cac", "gastro-new-visit", "gastro-revisit"),
    ("bcmch_gen_consultation", 2, "01a1e9a6-fad2-7dfc-9f7c-381d58ca1378", "general-medicine-new-visit", "general-medicine-revisit"),
    ("bcmch_heme_consultation", 6, "01a1e9a6-fde1-73d0-8b33-0d2cb112d096", "hematology-new-visit-summary", "hematology-revisit"),
    ("bcmch_rheum_consultation", 3, "01a1e9a7-018e-79c1-9f55-f1fe38f470b6", "rheumatology-new-visit", "rheumatology-revisit"),
]


def agent_row(slug, version, aid, ctpl, cpin, pkey, ppin, status="PUBLISHED", active=True):
    return {
        "id": aid, "tenantId": TENANT, "slug": slug, "versionNumber": version, "status": status, "isActive": active,
        "version": 2, "task": "TEXT_GENERATION",
        "instruction": {"fragments": [
            {"key": "clinical_note", "promptTemplateId": ctpl, "promptVersionNumber": cpin},
            {"key": pkey, "promptTemplateId": POLICY_ID, "promptVersionNumber": ppin},
        ], "documentTemplate": {"slug": slug + "-doc"}},
        "parameters": {"generation": {"reasoning": {"enabled": False}}},
    }


def compile_graph(graph):
    nodes = []
    for n in graph["nodes"]:
        ref = dict(n["config"]["agentRef"])
        if not isinstance(ref.get("versionNumber"), int):
            ref["versionNumber"] = active_version(ref["slug"])
        nodes.append({"nodeId": n["id"], "type": "core.agent", "config": {"agentRef": ref}})
    return {"stages": [{"nodes": nodes}], "policyBindings": {"promptTemplateRefs": []}}


def active_version(slug):
    for a in S["agents"]:
        if a["slug"] == slug and a["isActive"]:
            return a["versionNumber"]
    return None


def wf_row(slug, version, wid, new_slug, rev_slug, follow=False):
    def ref(s):
        return {"slug": s} if follow else {"slug": s, "versionNumber": active_version(s)}
    graph = {"nodes": [
        {"id": "n_summary_new", "type": "core.agent", "config": {"agentRef": ref(new_slug)}},
        {"id": "n_summary_revisit", "type": "core.agent", "config": {"agentRef": ref(rev_slug)}},
    ]}
    return {"id": wid, "tenantId": TENANT, "slug": slug, "versionNumber": version, "status": "PUBLISHED", "isActive": True,
            "version": 2, "graph": graph, "compiledConfig": compile_graph(graph)}


S = {"agents": [], "workflows": [], "versions": {}, "template": None}
for row in ACTIVE:
    S["agents"].append(agent_row(*row))
for slug, v, did in DRAFTS:
    base = next(r for r in ACTIVE if r[0] == slug)
    S["agents"].append(agent_row(slug, v, did, base[3], base[4], base[5], base[6], status="DRAFT", active=False))
if SCENARIO == "extradraft":
    base = ACTIVE[0]
    S["agents"].append(agent_row(base[0], 7, "draft-unknown-0001", base[3], base[4], base[5], base[6], status="DRAFT", active=False))
if SCENARIO == "drift":
    S["agents"][2]["versionNumber"] = 7  # general-medicine-new-visit moved on
for slug, v, wid, n1, n2 in WORKFLOWS:
    S["workflows"].append(wf_row(slug, v, wid, n1, n2, follow=(SCENARIO == "follow" and slug == "bcmch_gen_consultation")))
# Filler rows so the listing spans more than one page of 50.
for i in range(57):
    S["workflows"].append({"id": f"filler-{i:03d}", "tenantId": TENANT, "slug": f"filler-{i:03d}", "versionNumber": 1,
                           "status": "DEPRECATED", "isActive": False, "version": 1, "graph": {"nodes": []}, "compiledConfig": None})
S["workflows"].append({"id": "pds-draft", "tenantId": TENANT, "slug": "platform-default-summarization", "versionNumber": 1,
                       "status": "DRAFT", "isActive": False, "version": 1, "graph": {"nodes": []}, "compiledConfig": None})
if SCENARIO == "wfdraft":
    S["workflows"].append({"id": "rheum-open-draft", "tenantId": TENANT, "slug": "bcmch_rheum_consultation", "versionNumber": 4,
                           "status": "DRAFT", "isActive": False, "version": 1, "graph": {"nodes": []}, "compiledConfig": None})
for n in range(1, 6):
    S["versions"][n] = f"POLICY TEXT v{n} placeholder.\nWrite the note in English."
if SCENARIO == "applied":
    S["versions"][5] += "\n\n" + F1
S["template"] = {"id": POLICY_ID, "tenantId": TENANT, "name": "Output language policy", "status": "APPROVED", "version": 7,
                 "currentVersionNumber": 3, "approvedVersionNumber": 5, "templateLocked": True, "content": S["versions"][5]}


def log(line):
    with open(LOG, "a") as fh:
        fh.write(line + "\n")


def cascade_after_activation(slug, version):
    time.sleep(1.5)
    with LOCK:
        for w in list(S["workflows"]):
            if not (w["isActive"] and w["status"] == "PUBLISHED"):
                continue
            follows = [n for n in w["graph"]["nodes"] if n["config"]["agentRef"].get("slug") == slug and "versionNumber" not in n["config"]["agentRef"]]
            if not follows:
                continue
            new = copy.deepcopy(w)
            new["id"] = str(uuid.uuid4())
            new["versionNumber"] = max(x["versionNumber"] for x in S["workflows"] if x["slug"] == w["slug"]) + 1
            new["compiledConfig"] = compile_graph(new["graph"])
            new["provenance"] = {"cause": "agent-activated", "slug": slug, "versionNumber": version}
            new["version"] = 1
            for x in S["workflows"]:
                if x["slug"] == w["slug"]:
                    x["isActive"] = False
            S["workflows"].append(new)
            log(f"CASCADE workflow {w['slug']} -> v{new['versionNumber']} (agent-activated {slug} v{version})")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        log(f"{self.command} {self.path} {code}")

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def occ(self, row, body):
        im = self.headers.get("If-Match")
        if im is None:
            return 428, {"code": "PRECONDITION_REQUIRED"}
        if im.strip('"') != str(row["version"]) or body.get("expectedVersion") != row["version"]:
            return 412, {"code": "OPTIMISTIC_CONCURRENCY"}
        return None

    def handle_any(self):
        with LOCK:
            return self._handle()

    def _handle(self):
        if self.headers.get("User-Agent") != "curl/8.7.1":
            return self.send(403, {"code": "UA_BLOCKED"})
        if self.headers.get("x-tenant-id") != TENANT:
            return self.send(400, {"code": "TENANT_HEADER"})
        url = urlparse(self.path)
        parts = url.path.removeprefix("/api/v1/").strip("/").split("/")
        if parts == ["auth", "login"] and self.command == "POST":
            b = self.body()
            if not b.get("username") or not b.get("password") or set(b) - {"username", "password", "tenantKey"}:
                return self.send(400, {"code": "BAD_LOGIN_BODY"})
            log(f"LOGIN tenantKey={'set' if 'tenantKey' in b else 'absent'}")
            return self.send(200, {"token": TOKEN})
        if self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self.send(401, {"code": "UNAUTHORIZED"})
        m = self.command
        # ---------------------------------------------------------------- prompt template
        if parts[:2] == ["admin", "prompt-templates"] and parts[2] == POLICY_ID:
            t = S["template"]
            if m == "GET" and len(parts) == 3:
                return self.send(200, t)
            if m == "GET" and parts[3:] == ["versions"]:
                return self.send(200, [{"versionNumber": n, "content": c} for n, c in sorted(S["versions"].items())])
            if m == "GET" and len(parts) == 5 and parts[3] == "versions":
                n = int(parts[4])
                return self.send(200, {"versionNumber": n, "content": S["versions"][n]}) if n in S["versions"] else self.send(404, {"code": "NOT_FOUND"})
            if m == "PATCH" and len(parts) == 3:
                b = self.body()
                err = self.occ(t, b)
                if err:
                    return self.send(*err)
                if not b.get("changeReason"):
                    return self.send(400, {"code": "CONFIRMATION_REQUIRED"})
                if b.get("content") and b["content"] != t["content"]:
                    nxt = max(S["versions"]) + 1
                    S["versions"][nxt] = b["content"]
                    t["content"] = b["content"]
                t["version"] += 1
                return self.send(200, t)
            if m == "POST" and parts[3:] == ["approve"]:
                b = self.body()
                err = self.occ(t, b)
                if err:
                    return self.send(*err)
                if not b.get("reason"):
                    return self.send(400, {"code": "CONFIRMATION_REQUIRED"})
                t["approvedVersionNumber"] = max(S["versions"])
                t["version"] += 1
                return self.send(200, {**t, "cascade": {"jobId": "job-approve-1", "queued": True}})
        # ---------------------------------------------------------------- agents
        if parts[:2] == ["admin", "agents"]:
            if m == "GET" and len(parts) == 2:
                return self.send(200, S["agents"])
            row = next((a for a in S["agents"] if a["id"] == parts[2]), None) if len(parts) > 2 else None
            if row is None:
                return self.send(404, {"code": "NOT_FOUND"})
            if m == "POST" and parts[3:] == ["versions"]:
                new = copy.deepcopy(row)
                new.update(id=str(uuid.uuid4()), status="DRAFT", isActive=False, version=1,
                           versionNumber=max(a["versionNumber"] for a in S["agents"] if a["slug"] == row["slug"]) + 1)
                S["agents"].append(new)
                return self.send(201, new)
            if m == "PATCH" and len(parts) == 3:
                b = self.body()
                err = self.occ(row, b)
                if err:
                    return self.send(*err)
                if row["status"] not in ("DRAFT", "VALIDATED"):
                    return self.send(400, {"code": "AGENT_IMMUTABLE"})
                for k in ("instruction", "parameters"):
                    if k in b:
                        row[k] = b[k]
                row["status"], row["version"] = "DRAFT", row["version"] + 1
                return self.send(200, row)
            if m == "POST" and parts[3:] == ["validate"]:
                keys = [f.get("key") for f in row["instruction"]["fragments"]]
                if len(keys) != len(set(keys)):
                    row["validationReport"] = {"findings": [{"code": "FRAGMENT_KEY_DUPLICATE", "severity": "ERROR"}]}
                    return self.send(200, row)
                row["status"] = "VALIDATED"
                return self.send(200, row)
            if m == "POST" and parts[3:] == ["publish"]:
                b = self.body()
                row["status"] = "PUBLISHED"
                if b.get("activate"):
                    for a in S["agents"]:
                        if a["slug"] == row["slug"]:
                            a["isActive"] = False
                    row["isActive"] = True
                    threading.Thread(target=cascade_after_activation, args=(row["slug"], row["versionNumber"]), daemon=True).start()
                return self.send(200, row)
        # ---------------------------------------------------------------- workflows
        if parts[:2] == ["admin", "workflow-definitions"]:
            if m == "GET" and len(parts) == 2:
                q = parse_qs(url.query)
                page, limit = int(q.get("page", ["0"])[0]), int(q.get("limit", ["10"])[0])
                rows = S["workflows"]
                return self.send(200, {"count": len(rows), "page": page, "limit": limit, "data": rows[page * limit:(page + 1) * limit]})
            row = next((w for w in S["workflows"] if w["id"] == parts[2]), None)
            if row is None:
                return self.send(404, {"code": "NOT_FOUND"})
            if m == "GET" and len(parts) == 3:
                return self.send(200, row)
            if m == "POST" and parts[3:] == ["draft"]:
                if any(w["slug"] == row["slug"] and w["status"] in ("DRAFT", "VALIDATED") for w in S["workflows"]):
                    return self.send(409, {"code": "OPEN_DRAFT_EXISTS"})
                new = copy.deepcopy(row)
                new.update(id=str(uuid.uuid4()), status="DRAFT", isActive=False, version=1, compiledConfig=None,
                           versionNumber=max(w["versionNumber"] for w in S["workflows"] if w["slug"] == row["slug"]) + 1)
                S["workflows"].append(new)
                return self.send(201, new)
            if m == "PATCH" and len(parts) == 3:
                b = self.body()
                err = self.occ(row, b)
                if err:
                    return self.send(*err)
                row["graph"], row["status"], row["version"] = b["graph"], "DRAFT", row["version"] + 1
                return self.send(200, row)
            if m == "POST" and parts[3:] == ["validate"]:
                row["status"] = "VALIDATED"
                return self.send(200, row)
            if m == "POST" and parts[3:] == ["publish"]:
                b = self.body()
                row["status"], row["compiledConfig"] = "PUBLISHED", compile_graph(row["graph"])
                if b.get("activate"):
                    for w in S["workflows"]:
                        if w["slug"] == row["slug"]:
                            w["isActive"] = False
                    row["isActive"] = True
                return self.send(200, row)
        return self.send(404, {"code": "NO_ROUTE"})

    do_GET = do_POST = do_PATCH = handle_any


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
