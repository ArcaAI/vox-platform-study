"""TASK-1181 batch 4, step 1 of 2: build /generate jobs from the prompts STORED on dev.

Runs in hope-postgres-0 next to /tmp/langtest2.py and /tmp/langtest3.py (prompts come from the DB):
    python3 langtest4_build.py 8 > /tmp/langtest4_jobs.json
Synthetic transcripts only, no PHI. Step 2 is langtest4_run.py inside the hope-text pod.

Arms are the post-deploy cases the guard has to catch:
  old_gm_dirty      SYSTEM GM summary + System policy as stored today (old wording), prior note
                    already carrying Malayalam (the carry-forward trigger). Temperature 0.
  old_gm_translit   same prompts, transcript with English words in Malayalam letters. Temperature 0.
  bcmch_pol5_dirty  GM + BCMCH policy v5, dirty prior + transliterated transcript, NO temperature
                    and NO max_tokens (how BCMCH's specialty agents call today).
  new_gm_dirty      SYSTEM GM summary v2 + System policy v2 (the English-only wording live since
                    Step B, 2026-11-14), dirty prior. Temperature 0.
  new_gm_translit   the v2 prompts, transliterated transcript. Temperature 0.
The old_* arms pin v1 on purpose: they test the guard as the safety net; new_* measure the fix.
"""
import json, sys
N = int(sys.argv[1]) if len(sys.argv) > 1 else 8
sys.argv = [sys.argv[0], "gemma-4-e2b-it-qat", str(N)]
src3 = open('/tmp/langtest3.py').read().split('def job3(')[0]
exec(src3)  # langtest2 setup (+ prompts from the DB), TRANSLIT, transcript_tl, POL_B
NEW_GM = fill(prompt("71000000-0000-0000-0004-000000000004", "System", "2")) + "\n\n" + prompt(
    "71000000-0000-0000-0004-000000000003", "System", "2")
ARMS4 = [
    ("new_gm_dirty", NEW_GM, True, False, 0.0, 3000),
    ("new_gm_translit", NEW_GM, False, True, 0.0, 3000),
    ("old_gm_dirty", SYSTEMS["gm"], True, False, 0.0, 3000),
    ("old_gm_translit", SYSTEMS["gm"], False, True, 0.0, 3000),
    ("bcmch_pol5_dirty", fill(GM) + "\n\n" + POL_B, True, True, None, None),
]
jobs = []
for arm, system, dirty, tl, temp, max_tokens in ARMS4:
    for seed in range(N):
        tx = transcript_tl(seed) if tl else transcript(seed)
        user = f"RUNNING NOTE SO FAR:\n{prior(seed, dirty)}\nTRANSCRIPT:\n{tx}{FRAME}"
        jobs.append({"arm": arm, "seed": seed, "system": system, "user": user,
                     "temperature": temp, "max_tokens": max_tokens})
json.dump(jobs, sys.stdout, ensure_ascii=False)
