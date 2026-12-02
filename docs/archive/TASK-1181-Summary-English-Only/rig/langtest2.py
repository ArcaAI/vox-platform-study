"""TASK-1181 language-compliance matrix (synthetic input only, no PHI). Runs in hope-postgres-0."""
import json, random, re, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

LMS = "http://hope-lmstudio:1234/v1/chat/completions"
MODEL = sys.argv[1] if len(sys.argv) > 1 else "gemma-4-e2b-it-qat"
N = int(sys.argv[2]) if len(sys.argv) > 2 else 8

def sql(q):
    return subprocess.run(["psql", "-U", "postgres", "-d", "hope", "-At", "-c", q], capture_output=True, text=True, check=True).stdout.rstrip("\n")
def prompt(tpl, tenant, ver):
    return sql(f"""select pv.content from core."PromptVersion" pv join core."Tenant" t on t.id=pv."tenantId" where pv."promptTemplateId"='{tpl}' and t.name='{tenant}' and to_jsonb(pv)->>'versionNumber'='{ver}' limit 1""")

GM = prompt("71000000-0000-0000-0004-000000000004", "System", "1")
POL = prompt("71000000-0000-0000-0004-000000000003", "System", "1")
BREN = prompt("71000000-0000-0000-0001-000000000022", "ArcaAI", "3")
POL_A = prompt("71000000-0000-0000-0001-000000000033", "ArcaAI", "1")
def fill(t):
    return re.sub(r"\{\{[^}]*\}\}", lambda m: {"current_department": "General Medicine", "visit_type": "new-visit"}.get(m.group(0).strip("{} ").split(".")[-1].split("|")[0].strip(), "not recorded"), t)
SYSTEMS = {"gm": fill(GM) + "\n\n" + POL, "bren": fill(BREN) + "\n\n" + POL_A}

POOL = [
 "[Patient] ഡോക്ടർ, മൂന്ന് ദിവസമായി പനിയും തലവേദനയും ഉണ്ട്.",
 "[Patient] രാത്രി ചുമ കൂടുതലാണ്, കഫം ഉണ്ട്.",
 "[Doctor] Vomiting ഉണ്ടോ? Loose motion?",
 "[Patient] രണ്ട് തവണ ഛർദ്ദിച്ചു. വയറുവേദന ഉണ്ട്.",
 "[Patient] Breast-ൽ ഒരു മുഴ ഉണ്ട്, രണ്ട് മാസമായി. വേദന ഇല്ല.",
 "[Doctor] Family-ൽ ആർക്കെങ്കിലും cancer ഉണ്ടായിരുന്നോ?",
 "[Patient] അമ്മയ്ക്ക് breast cancer ഉണ്ടായിരുന്നു.",
 "[Patient] ഷുഗർ ഉണ്ട്, Metformin 500 mg twice daily കഴിക്കുന്നു.",
 "[Patient] Thyroid-ന് Thyronorm 50 mcg രാവിലെ കഴിക്കുന്നു.",
 "[Patient] Penicillin allergy ഉണ്ട്, ചൊറിച്ചിൽ വരും.",
 "[Doctor] BP 140/90 ആണ്. Pulse 96.",
 "[Doctor] Right breast-ൽ 2 cm lump, mobile ആണ്. Axillary nodes palpable അല്ല.",
 "[Doctor] Mammogram and USG എടുക്കണം. FNAC വേണം.",
 "[Doctor] Paracetamol 650 mg SOS, ധാരാളം വെള്ളം കുടിക്കണം.",
 "[Doctor] Report വന്നിട്ട് ഒരാഴ്ച കഴിഞ്ഞ് വരണം.",
 "[Patient] ക്ഷീണം ഉണ്ട്, ഭക്ഷണം കഴിക്കാൻ തോന്നുന്നില്ല.",
 "[Patient] Weight കുറഞ്ഞു, ഏകദേശം 4 kg.",
]
DIRTY = ["(രാത്രി കൂടുതൽ)", "ശരീരവേദന", "(ഷുഗർ ഉണ്ട്)", "മുഴ", "ക്ഷീണം"]

def transcript(seed):
    r = random.Random(seed)
    lines = r.sample(POOL, 11)
    return "\n".join(f"[S{i+1} {ln[1:ln.index(']')]}]{ln[ln.index(']')+1:]}" for i, ln in enumerate(lines))
def prior(seed, dirty):
    r = random.Random(seed + 100)
    a, b = r.sample(DIRTY, 2) if dirty else ("", "")
    return (f"## Presenting Complaints\nFever and headache for 3 days, worse at night {a}. Vomited twice.\n"
            f"## Drug History\nMetformin 500 mg twice daily. {b}\n").replace("  ", " ")

FRAME = ("\n\nHOW TO PRODUCE THIS TURN:\n1. The transcript is PARTIAL and may be code-switched or not in English. Read it in whatever "
         "language it is in and understand it in English internally; never transcribe another language's words into the note untranslated.\n"
         "2. This is an UPDATE, not a fresh note. Keep everything the running note above already records, extend a section the new transcript "
         "adds to, and revise one only where the new transcript contradicts it.\n3. Use the document's headings exactly; omit a heading not yet reached.\n"
         "4. The consultation is still in progress. Write no closing summary.")
TAIL = ("\n\nFINAL CHECK before you answer: the note contains no Malayalam script and no romanised Malayalam — including anything carried "
        "over from the running note above. Translate every such word into English. Never add the original-language word in brackets.")
REPAIR = ("You receive a clinical note that must be entirely in English. Return the SAME note with every Malayalam word (Malayalam script "
          "or romanised Malayalam) replaced by its English meaning, and any bracketed Malayalam gloss removed. Change nothing else: keep every "
          "heading, drug name, dose, number, unit and date exactly as written. Output only the note.")

ML = re.compile(r"[ഀ-ൿ]")
def score(t):
    letters = sum(c.isalpha() for c in t) or 1
    return round(100 * len(ML.findall(t)) / letters, 2)

def chat(system, user, reasoning_off, max_tokens=3000):
    body = {"model": MODEL, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "temperature": 0, "max_tokens": max_tokens}
    if reasoning_off:
        body["reasoning_effort"] = "none"
    req = urllib.request.Request(LMS, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    out = json.load(urllib.request.urlopen(req, timeout=600))
    u = out.get("usage", {})
    return out["choices"][0]["message"].get("content") or "", (u.get("completion_tokens_details") or {}).get("reasoning_tokens", 0)

def job(arm, sysname, dirty, roff, tail, seed):
    user = f"RUNNING NOTE SO FAR:\n{prior(seed, dirty)}\nTRANSCRIPT:\n{transcript(seed)}{FRAME}" + (TAIL if tail else "")
    text, rtok = chat(SYSTEMS[sysname], user, roff)
    s = score(text)
    rec = {"arm": arm, "seed": seed, "ml_pct": s, "reasoned": rtok > 0, "empty": not text.strip()}
    if s > 0:
        fixed, _ = chat(REPAIR, text, True)
        rec["repaired_ml_pct"] = score(fixed)
        rec["excerpt"] = [ln[:140] for ln in text.splitlines() if ML.search(ln)][:2]
    return rec

ARMS = [  # name, system, dirty prior, reasoning off, tail rule
    ("gm_clean_roff", "gm", False, True, False),
    ("gm_dirty_roff", "gm", True, True, False),
    ("bren_clean_roff", "bren", False, True, False),
    ("bren_dirty_roff", "bren", True, True, False),
    ("bren_dirty_reason", "bren", True, False, False),
    ("bren_dirty_roff_tail", "bren", True, True, True),
    ("gm_dirty_roff_tail", "gm", True, True, True),
]
jobs = [(a, s, d, r, t, seed) for (a, s, d, r, t) in ARMS for seed in range(N)]
t0 = time.time()
with ThreadPoolExecutor(3) as ex:
    recs = list(ex.map(lambda j: job(*j), jobs))
summary = {}
for r in recs:
    a = summary.setdefault(r["arm"], {"n": 0, "mixed": 0, "max_ml_pct": 0, "reasoned": 0, "empty": 0, "repaired_clean": 0})
    a["n"] += 1; a["mixed"] += r["ml_pct"] > 0; a["max_ml_pct"] = max(a["max_ml_pct"], r["ml_pct"])
    a["reasoned"] += r["reasoned"]; a["empty"] += r["empty"]; a["repaired_clean"] += r.get("repaired_ml_pct", 1) == 0
print(json.dumps({"model": MODEL, "secs": round(time.time() - t0), "summary": summary,
                  "examples": [r for r in recs if r["ml_pct"] > 0][:6]}, ensure_ascii=False, indent=1))
