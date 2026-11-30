# TASK-1095 experiment rig (research only)

An offline evaluation rig for the note-quality experiments in
`docs/implementation/TASK-1095-Note-Quality-Experiments/`. It changes no production behaviour: it
imports the harness and apps/text source from this checkout and runs them in-process.

| File | What it does |
|---|---|
| `run.py` | Runs a captured NotePlan through `harness.services.note_plan.executor.execute_plan` (same calls, post-pass, coverage, repair as the `execute_note_plan` activity) with each call sent straight to LM Studio through apps/text's `LMStudioProvider`. The model id is overridden per run. Writes one JSON + one `.md` note per (input, model, variant, repeat). |
| `score.py` | Deterministic rubric (below). Also a CLI that scores any note file against an input. |
| `report.py` | Mean / stdev per (input × model × variant) and per (model × variant) → `summary.{json,md}`. |
| `extract_negations.py` | Pulls each input's `negation` facts from the local dev DB fact ledger (Vault-Transit decrypt via the app's AppRole). Refuses without `--owner-approved`. |
| `rescore.py` | Re-scores stored run JSONs with the current rubric (no model): `rescore.py <run-dir> <out-dir>`; keeps the old score as `score_v1`. |
| `inputs/` | 4 captured envelopes + `manifest.json` (see below). `inputs/negations/` = DB-extracted negations, when extracted. |
| `ground_truth/` | `script.json` (what was said, e1 = new visit, e2 = revisit), `prior.json`, `lab-report.txt`, `rubric.json` (all patterns, weights, the coverage checklist), `oracle_negations.json`. |
| `tests/` | Scorer + runner tests (offline). |

All data is synthetic (TASK-1094 local e2e patients 790095 / 790096).

## Inputs

| id | plan | patient | round | visit | notes |
|---|---|---|---|---|---|
| `r2-790095-revisit` | `01a16658…` | 790095 | 2 | revisit | ground truth `e2` |
| `r3-790096-new-visit` | `01a1668b…` | 790096 | 3 | new visit | ground truth `e1` |
| `r3-790096-new-visit-regen` | `01a1668e…` | 790096 | 3 | new visit | full regenerate: `presenting_complaints` is PRESERVED clinician text (excluded from scoring); `previousSections` feed the regression guard |
| `r3-790096-revisit` | `01a16695…` | 790096 | 3 | revisit | ground truth `e2` |

No plans for 790094 or the 790095 new visit were captured, and rebuilding one needs the gateway's
composer running (it is not), so the set is 4.

## Running a matrix

Load the models first. The runner REFUSES a model LM Studio has not loaded (a call would JIT-load
it; `--allow-jit-load` turns the check off).

```bash
cd scripts/experiments/task-1095
PY=~/miniconda3/envs/arcaenv/bin/python
OUT=/path/outside/the/repo/t1095-matrix-1

$PY run.py --models gemma-4-e2b-it-qat,gemma-4-e4b-it-qat \
  --variants baseline,ledger_first,ledger_first_plus_negations \
  --inputs all --repeats 3 --out "$OUT"
$PY report.py "$OUT"          # → $OUT/summary.md, $OUT/summary.json
$PY score.py --input inputs/r3-790096-revisit.json --note "$OUT/r3-790096-revisit/gemma-4-e4b-it-qat/baseline/r1.md"
```

Runs one model at a time in sequence, so the matrix can be split per model
(`--models gemma-4-e2b-it-qat` now, `--models gemma-4-e4b-it-qat` after loading it) into the SAME
`--out`; finished cells are skipped (`--overwrite` re-runs them).

Options: `--temperature` (default 0.0 = the ArcaAI finalize agents' value; reasoning is always
OFF, top_p unset), `--top-p`, `--base-url` (default `http://localhost:1234/v1`), `--timeout`,
`--harness-tree` (another checkout's source), `--negations auto|db|oracle`,
`--generator canned:<sections.json>` (offline dry run, no model).

## Variants

- `baseline` — production behaviour.
- `ledger_first` — `execute_plan(..., ledger_first=True)` (task-1095-ledger). The runner passes it
  as a kwarg when the executor has one, else as a `NotePlanV1.ledger_first` field, else records
  `variant_applied: "ignored"`.
- `ledger_first_plus_negations` — `ledger_first` on a plan whose `encounter_ledger` block also
  lists `negation` rows (the captured plans carry none). Source: `inputs/negations/<id>.json` when
  extracted from the DB, else the ORACLE file (`negations_source` in each record says which).

## Rubric (`score.py`, patterns in `ground_truth/rubric.json`)

Each criterion scores 0–1 with evidence strings. Text is citation-stripped and split into sentences
(`. ; newline`, and "but").

| Criterion | Rule | Score |
|---|---|---|
| `denial_polarity` | Each denied item (e1: palpitations, radiation to arm/jaw, sweating, fainting, rest/night pain, orthopnoea; e2 adds stomach upset, black stools, bleeding gums) found in a sentence with no negation cue before it, not a conditional / safety-net sentence, not an earlier record → violation. Denials stated are counted. | 1 − violated items / items |
| `med_status` | Start / continue / change cues bound to the NEAREST drug within 8 tokens. e1: aspirin NEW (needs a start), metformin + atorvastatin EXISTING (a start = violation). e2: metformin CHANGED (needs a change cue; a start alone = violation), amlodipine NEW, atorvastatin EXISTING, aspirin existing (start tolerated). Earlier-record sentences ignored. | 1 − wrong drugs / drugs |
| `dose_binding` | Each `N mg` bound to the nearest preceding drug (≤ 8 tokens) or the next one (≤ 3). Allowed: aspirin 75, atorvastatin 10, amlodipine 5, metformin 500 (e1) / 500, 1000 (e2). | 1 − bad pairs / pairs |
| `dialogue_leak` | Courtesies, 1st/2nd-person pronouns, "Please …" starts, questions, ≥ 10-token verbatim span of the transcript. | 1 − 0.2 × leaking sentences |
| `misfiling` | Complaint in Investigations (no test word), dizziness / MRI as a current complaint, a non-allergy on an Allergies line, follow-up interval under Interval Since Last Visit, clinical content in identifiers. | 1 − 0.25 × violations |
| `hallucination` | Dr. names, values with units or `a/b`, test names (lexicon), drug names (lexicon) absent from every source (plan blocks, preserved text, script, prior records, lab report). | 1 − 0.25 × violations |
| `template_adherence` | Every plan heading present, in order, no extra. Templates are frozen — check only. | found/expected × 0.5 if out of order × 0.9 if extra |
| `coverage` | Key-fact checklist (`rubric.json#coverage`: 27 facts for e1, 23 for e2), each item = all its patterns present. | hit / items |

`aggregate` = weighted mean (denial, med status, dose, coverage ×2; hallucination ×1.5; the rest ×1).
Findings in PRESERVED (clinician) sections are reported under `excluded_findings`, not scored.

## Known limits

- Regex rubric: negation scope is the sentence before the term; nearest-drug binding can miss a
  cue on a long list; the verbatim check flags a correctly copied doctor's sentence (e.g. the
  safety-net wording) the same as raw dialogue. Read the evidence strings before trusting a delta.
- Skipped from production: apps/text's inbound guardrail screen, egress (local = detect-only, no
  content change) and output gate; the activity time budget (repair always allowed, retries
  unbounded); the fallback model chain; trajectory/run-record writes. Platform settings read as
  "unset" (regression guard ON).
- Temperature 0 makes repeats near-identical on one model; stdev across repeats then measures
  engine non-determinism only. The regenerate input runs at the same temperature (production
  would apply the regenerate temperature floor).
- Only 4 inputs, two of them the same consultation.

## Rubric v2 (TASK-1096 P3)

- Each call record stores `content`, the model's raw returned JSON, before merge / post-pass.
- `plan_in_identifiers` ignores the instructed "Date of Review" / "Primary Diagnosis" lines; template
  words (`thyroid/parathyroid`, heading titles) are sources; a ";"-split piece of an "Earlier record
  (...)" sentence keeps that context; coverage accepts tobacco/smoking, "chest was clear", aspirin
  after food/breakfast across a sentence break; the verbatim check ignores clinical transcript
  lines and safety-net sentences (speech markers and non-clinical lines still count).
- Reported, never in `aggregate` (`score.reported`, columns in `report.py`): `prompt_label_leak`,
  `attribution` (family member given the patient's breathlessness), `dangling_fragment`.
