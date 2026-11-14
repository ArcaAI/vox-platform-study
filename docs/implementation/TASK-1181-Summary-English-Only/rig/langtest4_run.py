"""TASK-1181 batch 4, step 2 of 2: send the jobs through the LIVE text service /generate.

Runs inside the hope-text pod (it reaches the service on localhost and authenticates with the
pod's own INTERNAL_ACCESS_TOKEN, which this script never prints):
    python3 langtest4_run.py /tmp/langtest4_jobs.json <tenant-id> [<model>]
<model> defaults to gemma-4-e2b-it-qat (OD-4 runs it again with gemma-4-e4b-it-qat).
Every request carries output_language {tag: en, enforce: true}, so the guard runs, repairs once
if needed, writes the metric and the `text.output_language.guard` log line. agent_slug is
`task-1181-rig` so these rows are easy to tell apart from real notes.
"""
import json, os, re, sys, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

JOBS = json.load(open(sys.argv[1]))
TENANT = sys.argv[2]
MODEL = sys.argv[3] if len(sys.argv) > 3 else "gemma-4-e2b-it-qat"
TOKEN = os.environ["INTERNAL_ACCESS_TOKEN"]
URL = "http://localhost:8862/api/v1/generate"
LMSTUDIO_URL = "http://hope-lmstudio:1234/v1"  # SYSTEM AiProviderConnection(llm, lm-studio).baseUrl
ML = re.compile(r"[ഀ-ൿ]")


def run(job):
    body = {"prompt": job["user"], "system_prompt": job["system"], "provider": "lm-studio",
            "model": MODEL, "reasoning": {"enabled": False},
            "agent_slug": "task-1181-rig", "output_language": {"tag": "en", "enforce": True},
            # The gateway resolves this per request (tenant -> SYSTEM) and injects it; a direct call
            # must carry it or text fails closed (503). Mirrors the SYSTEM lm-studio row: its baseUrl
            # and the keyless-local placeholder. Not a credential.
            "provider_overrides": {"lm-studio": {"api_key": "lm-studio", "base_url": LMSTUDIO_URL,
                                                 "funding": "platform"}}}
    if job["temperature"] is not None:
        body["temperature"] = job["temperature"]
    if job["max_tokens"] is not None:
        body["max_tokens"] = job["max_tokens"]
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers={
        "Content-Type": "application/json", "X-Service-Token": TOKEN, "X-Tenant-Id": TENANT})
    t0 = time.time()
    rec = {"arm": job["arm"], "seed": job["seed"]}
    try:
        out = json.load(urllib.request.urlopen(req, timeout=900))
    except urllib.error.HTTPError as e:
        rec.update(http=e.code, error=e.read()[:300].decode(errors="replace"))
        return rec
    except Exception as e:  # noqa: BLE001
        rec.update(error=type(e).__name__)
        return rec
    ol = (out.get("stats") or {}).get("output_language") or {}
    text = out.get("content") or ""
    rec.update(status=ol.get("status"), before=ol.get("indic_chars_before"),
               after=ol.get("indic_chars_after"), final_ml_chars=len(ML.findall(text)), chars=len(text),
               secs=round(time.time() - t0, 1))
    if rec["final_ml_chars"]:
        rec["excerpt"] = [ln[:150] for ln in text.splitlines() if ML.search(ln)][:2]
    return rec


t0 = time.time()
with ThreadPoolExecutor(3) as ex:
    recs = list(ex.map(run, JOBS))
summary = {}
for r in recs:
    a = summary.setdefault(r["arm"], {"n": 0, "clean": 0, "repaired": 0, "unresolved": 0,
                                       "skipped": 0, "error": 0, "mixed_before": 0, "mixed_delivered": 0,
                                       "empty": 0, "min_chars": None})
    a["n"] += 1
    if "error" in r:
        a["error"] += 1
        continue
    a[r["status"] or "error"] = a.get(r["status"] or "error", 0) + 1
    a["mixed_before"] += (r["before"] or 0) > 0
    a["mixed_delivered"] += r["final_ml_chars"] > 0
    a["empty"] += r["chars"] < 200
    a["min_chars"] = r["chars"] if a["min_chars"] is None else min(a["min_chars"], r["chars"])
print(json.dumps({"model": MODEL, "secs": round(time.time() - t0), "summary": summary,
                  "errors": [r for r in recs if "error" in r][:3],
                  "not_clean": [r for r in recs if r.get("status") not in ("clean", None)][:12]},
                 ensure_ascii=False, indent=1))
