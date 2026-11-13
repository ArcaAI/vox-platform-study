"""TASK-1181 batch 3: English words the ml-en ASR writes in Malayalam letters, plus the patched prompt.

Copy next to langtest2.py in hope-postgres-0 and run: python3 langtest3.py gemma-4-e2b-it-qat 8
Reuses langtest2.py's setup (everything before `ARMS = [`). Synthetic input only, no PHI.
"""
import sys, json, time, re
src = open('/tmp/langtest2.py').read().split('ARMS = [')[0]
exec(src)
TRANSLIT = [
 "[Doctor] മെറ്റ്ഫോർമിൻ ഫൈവ് ഹൺഡ്രഡ് മില്ലിഗ്രാം ട്വൈസ് ഡെയ്‌ലി തുടരുക.",
 "[Doctor] ഡോളോ സിക്സ് ഫിഫ്റ്റി എസ്ഒഎസ്.",
 "[Doctor] സിബിസി ആൻഡ് ഡെങ്കി എൻഎസ് വൺ ചെയ്യണം.",
 "[Patient] തൈറോനോം ഫിഫ്റ്റി രാവിലെ കഴിക്കുന്നു.",
 "[Doctor] ബിപി വൺ ഫോർട്ടി ബൈ നയന്റി.",
 "[Doctor] മാമോഗ്രാം ആൻഡ് അൾട്രാസൗണ്ട് എടുക്കണം.",
 "[Doctor] പാരസെറ്റമോൾ സിക്സ് ഫിഫ്റ്റി എംജി എസ്ഒഎസ്.",
]
POOL_ORIG = list(POOL)
def transcript_tl(seed):
    r = random.Random(seed)
    lines = r.sample(POOL_ORIG, 7) + r.sample(TRANSLIT, 5)
    r.shuffle(lines)
    return "\n".join(f"[S{i+1} {ln[1:ln.index(']')]}]{ln[ln.index(']')+1:]}" for i, ln in enumerate(lines))
POL_B = prompt("01a17699-5d65-786b-9c48-d3e8d788f2b6", "BCMCH", "5")
# Candidate fix F1: carry-forward exception + two policy sentences.
GM_FIX = fill(GM).replace("carry that note forward VERBATIM", "carry that note forward VERBATIM except for language: any word in it that is not English (Malayalam script, romanised Malayalam, or a bracketed gloss) is replaced by its English meaning")
assert GM_FIX != fill(GM)
POL_FIX = POL + ("\n\nThe speech recogniser sometimes writes English words it heard in Malayalam letters (a drug, a dose, a test, "
  "a unit). Write those in normal English spelling and numerals, never in Malayalam letters. Never put the original-language "
  "word in brackets beside its translation. The finished note contains no Malayalam script at all.")
SYSTEMS.update({"gm_bpol": fill(GM) + "\n\n" + POL_B, "gm_fix": GM_FIX + "\n\n" + POL_FIX})
def job3(arm, sysname, dirty, tl, seed):
    tx = transcript_tl(seed) if tl else transcript(seed)
    user = f"RUNNING NOTE SO FAR:\n{prior(seed, dirty)}\nTRANSCRIPT:\n{tx}{FRAME}"
    text, rtok = chat(SYSTEMS[sysname], user, True)
    s = score(text)
    rec = {"arm": arm, "seed": seed, "ml_pct": s}
    if s > 0:
        rec["excerpt"] = [ln[:150] for ln in text.splitlines() if ML.search(ln)][:2]
    rec["latin_drugs"] = sum(bool(re.search(p, text, re.I)) for p in (r"metformin", r"dolo|paracetamol", r"thyronorm", r"cbc|ns1|dengue", r"mammogra|ultrasound|usg"))
    return rec
ARMS3 = [("gm_translit", "gm", False, True), ("bren_translit", "bren", False, True), ("gm_bcmchpol_translit", "gm_bpol", False, True),
         ("gm_fix_translit", "gm_fix", False, True), ("gm_dirty", "gm", True, False), ("gm_fix_dirty", "gm_fix", True, False),
         ("gm_fix_dirty_translit", "gm_fix", True, True)]
jobs = [(a, s, d, t, seed) for (a, s, d, t) in ARMS3 for seed in range(N)]
t0 = time.time()
with ThreadPoolExecutor(3) as ex:
    recs = list(ex.map(lambda j: job3(*j), jobs))
summary = {}
for r in recs:
    a = summary.setdefault(r["arm"], {"n": 0, "mixed": 0, "max_ml_pct": 0, "mean_ml_pct": 0})
    a["n"] += 1; a["mixed"] += r["ml_pct"] > 0; a["max_ml_pct"] = max(a["max_ml_pct"], r["ml_pct"]); a["mean_ml_pct"] += r["ml_pct"] / N
for a in summary.values(): a["mean_ml_pct"] = round(a["mean_ml_pct"], 2)
print(json.dumps({"secs": round(time.time() - t0), "summary": summary, "examples": [r for r in recs if r["ml_pct"] > 0][:8]}, ensure_ascii=False, indent=1))
