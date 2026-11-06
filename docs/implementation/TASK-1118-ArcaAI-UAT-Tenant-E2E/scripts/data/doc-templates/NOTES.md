# doc-templates — notes (generated 2026-11-02, TASK-1118)

22 shapes (11 departments x new-visit/revisit), built from ALaaSDocs/prompt-templates/<stem>.md.
Section titles = reference headings verbatim and in order; keys = `dept_visit_schemas.json` field names.

## Reference prompt vs dept_visit_schemas.json
Only ONE disagreement remains between the 22 prompts and the schema (headings, order and keys otherwise
match 1:1 for 21/22 pairs):
- Hematology revisit (`hematology_revisit.md`): schema has 14 fields incl. `treatment_history` (after
  `presenting_complaints`); the prompt has 13 headings and NO "Treatment History". FOLLOWED: PROMPT (13).
Known reference quirks (SEED-REVIEW.md), handled as follows:
- Surgery new-referral prompt and schema are both a copy of Breast & Endocrine's 14 headings; they agree
  with each other, so `uat_surg_new_visit` carries those 14 headings (needs clinical sign-off).
- Breast & Endocrine new reads "History of Present Illness"; Hematology revisit reads "Primary Diagnoses &
  Co-morbidities"; Medicine follow-up has no "New Complaints". All taken from the prompt, no edits.
- Schema keys use `_or_` / `obstetric_history` (e.g. `wound_or_drain`, `obstetric_history`); used as-is.
- Schema names orthopedics/hematology revisit files as `followup`; files used are orthopedics_review.md and
  hematology_revisit.md per the task mapping.

## Adaptations (deliberate, not heading changes)
- ICD-10 wording in section instructions (11 prompts) is rewritten to "diagnostic code(s) if stated by the
  clinician" (HOPE never lets the scribe write codes; same posture as the ArcaAI seed).
- Language: the reference says "conversation language" in most prompts (Medicine follow-up says English);
  all globalInstructions say English only (HOPE directive).
- "Leave a section empty (null)" replaces "omit heading": HOPE sections are nullable properties, not omitted.
- Dropped as non-shape / not available to a live note: `style_DNA_*` overlays (derm, diet, neph, sonc),
  PREVIOUS CASE NOTES SUMMARY weighting, "Log the summary to console".
- Hematology keeps the reference exception: doctor's recommendations in first-person voice ("You should...").
- Sub-headings (Plan of Care sub-items, exam sub-items, nested bullets) stay inside the parent section's
  `instruction` as indented bullets (sections[] is flat; same as the ArcaAI seed). Headings with no guidance
  in the reference (e.g. Dermatology "Occupation", Surgical Oncology list) carry no `instruction`.
- `form`: PROSE for Past History, General Examination & Vitals, Current Diagnosis, Plan of Care, Treatment
  Plan, Follow-up Plan (as the seed's inherited forms); BULLETS elsewhere. No section is `required` (D-21).
