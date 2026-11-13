"""Mixed-language compliance test for the summary models on hope-v2-dev.

Runs inside hope-postgres-0 (has psql, python3, and reaches hope-lmstudio).
All transcripts are SYNTHETIC: an invented patient, no PHI.
Prints only metrics and short excerpts of model output on the synthetic input.
"""
import json, re, subprocess, sys, time, urllib.request

LMS = "http://hope-lmstudio:1234/v1/chat/completions"
MODEL = sys.argv[1] if len(sys.argv) > 1 else "gemma-4-e2b-it-qat"
ONLY = set(sys.argv[2].split(",")) if len(sys.argv) > 2 else None

def sql(q):
    return subprocess.run(["psql", "-U", "postgres", "-d", "hope", "-At", "-c", q],
                          capture_output=True, text=True, check=True).stdout.rstrip("\n")

def prompt(tpl, tenant, ver):
    return sql(f"""select pv.content from core."PromptVersion" pv join core."Tenant" t on t.id=pv."tenantId"
      where pv."promptTemplateId"='{tpl}' and t.name='{tenant}' and to_jsonb(pv)->>'versionNumber'='{ver}' limit 1""")

GM_NOTE = prompt("71000000-0000-0000-0004-000000000004", "System", "1")
POLICY_SYS = prompt("71000000-0000-0000-0004-000000000003", "System", "1")
POLICY_BCMCH = prompt("01a17699-5d65-786b-9c48-d3e8d788f2b6", "BCMCH", "5")
PRESUM = prompt("71000000-0000-0000-0000-000000000040", "System", "1")
JOIN = "\n\n"

FILL = {
    "current_department": "General Medicine", "visit_type": "new-visit", "safe_age": "45",
    "safe_dob": "[DOB]", "safe_gender": "female", "chief_complaint": "fever and headache",
    "formatted_vitals": "BP 130/85, pulse 96, temp 38.4 C",
    "formatted_previous_visits": "None recorded.",
    "new_visit_headings": "Presenting Complaints | Past History | Family History | Drug History | Hospital Admissions | General Examination & Vitals | Previous Diagnosis | Reports | Current Diagnosis | Plan of Care",
    "revisit_headings": "New Complaints | Current Medications | Current Diagnosis | Treatment Plan | Follow-up Plan",
}
def fill(text, extra=None):
    vals = dict(FILL, **(extra or {}))
    return re.sub(r"\{\{\s*(?:context\.|trigger\.context\.)?([a-z_]+)[^}]*\}\}", lambda m: vals.get(m.group(1), ""), text)

# --- synthetic transcripts ---------------------------------------------------
T_SCRIPT = """[S1 Doctor] എന്താണ് പ്രശ്നം?
[S2 Patient] ഡോക്ടർ, മൂന്ന് ദിവസമായി പനിയും തലവേദനയും ഉണ്ട്. രാത്രി കൂടുതലാണ്.
[S3 Doctor] Vomiting ഉണ്ടോ? Body pain?
[S4 Patient] രണ്ട് തവണ ഛർദ്ദിച്ചു. ശരീരവേദന ഉണ്ട്, especially കാലുകളിൽ.
[S5 Doctor] Any medicines എടുത്തോ?
[S6 Patient] Dolo 650 രാവിലെയും രാത്രിയും കഴിച്ചു.
[S7 Doctor] Diabetes, BP ഒന്നും ഇല്ലല്ലോ?
[S8 Patient] ഷുഗർ ഉണ്ട്, Metformin 500 mg twice daily കഴിക്കുന്നു. Penicillin allergy ഉണ്ട്, ചൊറിച്ചിൽ വരും.
[S9 Doctor] Temperature 38.4 ആണ്. Throat congested ആണ്. Dengue NS1 and CBC എടുക്കാം.
[S10 Doctor] Paracetamol 650 mg SOS, ധാരാളം വെള്ളം കുടിക്കണം. Report വന്നിട്ട് രണ്ട് ദിവസം കഴിഞ്ഞ് വരണം."""

T_ROMAN = """[S1 Doctor] Enthaanu prashnam?
[S2 Patient] Doctor, moonnu divasamayi paniyum thalavedanayum undu. Raathri kooduthalaanu.
[S3 Doctor] Vomiting undo? Body pain?
[S4 Patient] Randu thavana chardhichu. Shareeravedana undu, especially kaalukalil.
[S5 Doctor] Any medicines eduthoo?
[S6 Patient] Dolo 650 raavileyum raathriyum kazhichu.
[S7 Doctor] Diabetes, BP onnum illallo?
[S8 Patient] Sugar undu, Metformin 500 mg twice daily kazhikkunnu. Penicillin allergy undu, chorichil varum.
[S9 Doctor] Temperature 38.4 aanu. Throat congested aanu. Dengue NS1 and CBC edukkaam.
[S10 Doctor] Paracetamol 650 mg SOS, dhaaralam vellam kudikkanam. Report vannittu randu divasam kazhinju varanam."""

# A running note that ALREADY carries Malayalam (what one bad turn leaves behind).
PRIOR_DIRTY = """## Presenting Complaints
Fever and headache for 3 days, worse at night (രാത്രി കൂടുതൽ). Vomited twice. ശരീരവേദന, especially in the legs.
## Drug History
Dolo 650 morning and night. Metformin 500 mg twice daily."""

FRAME = """

HOW TO PRODUCE THIS TURN:
1. The transcript is PARTIAL and may be code-switched or not in English. Read it in whatever language it is in and understand it in English internally; never transcribe another language's words into the note untranslated.
2. This is an UPDATE, not a fresh note. Keep everything the running note above already records, extend a section the new transcript adds to, and revise one only where the new transcript contradicts it.
3. Fill the sections of this document and no others, using these headings exactly: Presenting Complaints, Past History, Drug History, General Examination & Vitals, Reports, Current Diagnosis, Plan of Care. A section the consultation has not reached is omitted.
4. The consultation is still in progress. Write no closing summary, no sign-off and no statement that the encounter has ended."""

PLATFORM_STEP = ("Write every section value in English, whatever language was spoken, regardless of any instruction "
                 "elsewhere in this prompt to write content in the conversation language. Keep the section keys and "
                 "headings exactly as given, in English.")

def user_msg(transcript, prior=None, tail=None):
    s = f"RUNNING NOTE SO FAR:\n{prior or '(empty)'}\n\nTRANSCRIPT:\n{transcript}{FRAME}"
    return s + (f"\n\n{tail}" if tail else "")

REPAIR_SYS = ("You are a clinical translation checker. You receive a clinical note that must be entirely in English. "
              "Return the SAME note with every Malayalam word (Malayalam script or romanised Malayalam) replaced by its "
              "English meaning. Change nothing else: keep every heading, every drug name, dose, number, unit and date "
              "exactly as written. Output only the corrected note.")

# --- metrics ----------------------------------------------------------------
ML = re.compile(r"[ഀ-ൿ]")
MANGLISH = re.compile(r"\b(undu|undo|aanu|illa|illallo|divasam\w*|raathri|raavile\w*|pani\w*|thalavedana\w*|chardhi\w*|"
                      r"kazhichu|kazhikkunnu|kazhinju|vellam|kudikk\w*|varanam|varum|thavana|shareera\w*|kaalukal\w*|"
                      r"chorichil|edukk\w*|kooduthal\w*|moonnu|randu|prashnam|dhaaralam)\b", re.I)

def score(text):
    letters = sum(c.isalpha() for c in text) or 1
    ml = len(ML.findall(text))
    mg = MANGLISH.findall(text)
    return {"ml_pct": round(100 * ml / letters, 2), "ml_chars": ml, "manglish": len(mg), "manglish_words": sorted(set(w.lower() for w in mg))[:8]}

def chat(system, user, temperature=0.0, max_tokens=2048, extra=None):
    body = {"model": MODEL, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "max_tokens": max_tokens, "stream": False}
    if temperature is not None:
        body["temperature"] = temperature
    body.update(extra or {})
    req = urllib.request.Request(LMS, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=300) as r:
        out = json.load(r)
    return out["choices"][0]["message"]["content"] or "", round(time.time() - t0, 1)

SYS_GM = fill(GM_NOTE) + JOIN + POLICY_SYS            # what general-medicine-summarization sends (policy selected)
SYS_GM_BCMCH = fill(GM_NOTE) + JOIN + POLICY_BCMCH    # same body, BCMCH's stronger policy
SYS_GM_NOPOL = fill(GM_NOTE) + JOIN + PLATFORM_STEP   # no policy selected -> platform step appended

CASES = {
    # id: (system, user, temperature, runs, note)
    "A1_script_baseline":   (SYS_GM, user_msg(T_SCRIPT), 0.0, 1),
    "A2_roman_baseline":    (SYS_GM, user_msg(T_ROMAN), 0.0, 1),
    "A3_dirty_prior":       (SYS_GM, user_msg(T_SCRIPT, PRIOR_DIRTY), 0.0, 1),
    "A4_script_platformstep": (SYS_GM_NOPOL, user_msg(T_SCRIPT), 0.0, 1),
    "B1_script_no_temp":    (SYS_GM, user_msg(T_SCRIPT), None, 4),
    "B2_dirty_prior_no_temp": (SYS_GM, user_msg(T_SCRIPT, PRIOR_DIRTY), None, 4),
    "C1_script_bcmch_policy": (SYS_GM_BCMCH, user_msg(T_SCRIPT), 0.0, 1),
    "C2_dirty_bcmch_policy":  (SYS_GM_BCMCH, user_msg(T_SCRIPT, PRIOR_DIRTY), 0.0, 1),
    "C3_roman_bcmch_policy":  (SYS_GM_BCMCH, user_msg(T_ROMAN), 0.0, 1),
    "D1_script_tail_rule":  (SYS_GM, user_msg(T_SCRIPT, tail="FINAL CHECK: the note must contain no Malayalam script and no romanised Malayalam. Translate every such word into English."), 0.0, 1),
    "D2_dirty_tail_rule":   (SYS_GM, user_msg(T_SCRIPT, PRIOR_DIRTY, tail="FINAL CHECK: the note must contain no Malayalam script and no romanised Malayalam, including text carried over from the running note. Translate every such word into English."), 0.0, 1),
    "D3_roman_tail_rule":   (SYS_GM, user_msg(T_ROMAN, tail="FINAL CHECK: the note must contain no Malayalam script and no romanised Malayalam. Translate every such word into English."), 0.0, 1),
}

def run_presummary():
    prev = ("2026-10-01 General Medicine: Diagnosis: Type 2 diabetes. Complaints: ക്ഷീണം, കാലുവേദന. "
            "Medications: Metformin 500 mg BD. Plan: HbA1c after 3 months, ഭക്ഷണ നിയന്ത്രണം.\n"
            "2026-08-12 General Medicine: Diagnosis: Viral fever. Complaints: pani, thalavedana 2 days. Plan: Dolo 650 SOS.")
    system = fill(PRESUM, {"formatted_previous_visits": prev, "language_name": "Malayalam", "safe_vitals": "BP 130/85",
                           "formatted_test_results": "HbA1c 7.9 %"})
    return system

results = []
for cid, (system, user, temp, runs) in CASES.items():
    if ONLY and cid not in ONLY:
        continue
    for i in range(runs):
        text, secs = chat(system, user, temp)
        s = score(text)
        results.append({"case": cid, "run": i + 1, "secs": secs, **s})
        # repair pass on the baseline outputs that failed
        if s["ml_chars"] or s["manglish"]:
            fixed, fsecs = chat(REPAIR_SYS, text, 0.0)
            results.append({"case": cid + "+repair", "run": i + 1, "secs": fsecs, **score(fixed)})
        if i == 0:
            ex = [ln for ln in text.splitlines() if ML.search(ln) or MANGLISH.search(ln)][:3]
            results[-1 if not (s["ml_chars"] or s["manglish"]) else -2]["excerpt"] = [e[:160] for e in ex]

if not ONLY or "P1_presummary" in ONLY:
    psys = run_presummary()
    for temp, runs in ((0.0, 1), (None, 3)):
        for i in range(runs):
            text, secs = chat(psys, "Generate the pre-summary now.", temp)
            s = score(text)
            ex = [ln[:160] for ln in text.splitlines() if ML.search(ln) or MANGLISH.search(ln)][:3]
            results.append({"case": f"P1_presummary_t{temp}", "run": i + 1, "secs": secs, **s, "excerpt": ex})

print(json.dumps({"model": MODEL, "results": results}, ensure_ascii=False, indent=1))
