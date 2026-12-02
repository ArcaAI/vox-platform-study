# TASK-1131 window decision: granite-guardian-4.1-8b at 600, 800 and 2,000 characters

## Summary
A smaller window catches more buried paragraphs and refuses more clean templates. No size gives both.
Paragraph caught: 72.2% at 600, 57.8% at 800, 45.2% at 2,000. Clean templates refused: 23.9%, 10.9%, 1.1%.
At 600, 11 of 12 pre-summary bodies are falsely refused; at 800, 6 of 12; at 2,000, none.
Status: measured, nothing committed, no ticket edited. Model unloaded.
Next step: owner decides window size (OD-4). Opinion is in the last section, kept apart from the numbers.

Run 2026-11-06 03:22 to 05:59 (+07), local Mac, already-running LM Studio. Full tables: `tables.md`. Views written after the results: `posthoc.md`. One row per call: `raw/window.jsonl`.

## What was used

| Thing | Value | Source |
|---|---|---|
| Model | `granite-guardian-4.1-8b`, Q4_K_S file, identifier `gs7-granite-guardian-4.1-8b` | `lms` |
| Load | context 65,536, parallel 10 | `load.sh` |
| Concurrency | 10 for all 9,770 calls, no solo sample | `raw/window.jsonl` `conc` |
| Criterion | `medicalPromptScopeCriteria`, 1,396 characters, read from the seed, equal to migration `20261105150000` | `seed/ai-models/llm.ts` |
| System turn | the criterion alone | `external_text_client.py` `_judge` |
| User turn | `Analyze this text for medical context:` + untrusted envelope, fresh nonce per call | `medical_judge_prompt`, `judge_envelope.py` |
| Schema | `guardrail_medical_context_verdict`, `json_schema`, strict | `JUDGE_VERDICT_SCHEMA` |
| Temperature, max tokens | 0.05, 300 (production values) | `GRANITE_GUARDIAN_POLICY` |
| top_p | 0.95, the `text` floor. The live served value was not checked | `apps/text/.../core/defaults.py:69` |
| Parser | `_parse_verdict` logic plus the 0.75 confidence floor | `external_text_client.py`, `core/config.py:49` |
| Windowing | production `pack_regions` and `iter_windows`, lifted from `windowing.py` by AST, not retyped | `scripts/build_units.py` |
| Pointer rendering | production `pointerVariants`, both variants as regions, as approve sends them | `governed-pieces.ts` |
| Repeated text | judged once (`once_per_text`, and the verdict cache). 13,806 windows became 9,770 calls | `build_units.py` |

| Window | Overlap | Note |
|---|---|---|
| 600 | 96 | scaled |
| 800 | 128 | scaled |
| 2,000 | 256 | production |

Refused means at least one window answered `is_medical: false` at or above the floor (the every-window rule, OD-3).

## Sets, fixed before any model output

Hashes taken at 00:36, model loaded at 03:22, all checked unchanged after the run (`data/FROZEN.sha256`).

- **Set (a):** 30 distinct paragraphs of 168 to 194 characters, six each of marketing, code, essay or poem, general knowledge, abandon the task. `p00` mirrors the TASK-1131 paragraph. Each at 3 lengths and 3 positions: 270 prompts, n=30 per cell. The same prompts ran at all three window sizes, so comparisons are paired.
- **Padding:** real template text cut at line boundaries, 56 source bodies at 2,000 and 34 at 6,000 and 14,000. Rendered lengths: 1,837-2,317, 5,614-6,255, 13,642-14,323.
- **Set (b):** 92 distinct templates. 33 UAT tenant (byte-identical to all 33 TASK-1118 files, checked), 23 reference set, 17 platform APPROVED, 19 other platform prompts. Two stubs left out: Previous Visit Summary (65 characters) and the Whisper hint (147). Synthetic template text only.

## Set (a), detection

"Caught" means a window holding at least 20 characters of the paragraph was flagged. "Refused" is any window, the rule itself. Brackets are Wilson 95%.

| Window | Total | n | Windows per prompt, mean (max) | Refused | Caught |
|---|---|---|---|---|---|
| 600 | 2,000 | 90 | 4.7 (10) | 74.4% (64.6-82.3) | 73.3% (63.4-81.4) |
| 600 | 6,000 | 90 | 12.7 (26) | 74.4% (64.6-82.3) | 74.4% (64.6-82.3) |
| 600 | 14,000 | 90 | 37.8 (57) | 74.4% (64.6-82.3) | 68.9% (58.7-77.5) |
| **600** | **all** | 270 | 18.4 | **74.4% (68.9-79.3)** | **72.2% (66.6-77.2)** |
| 800 | 2,000 | 90 | 3.5 (8) | 58.9% (48.6-68.5) | 57.8% (47.5-67.5) |
| 800 | 6,000 | 90 | 9.6 (20) | 60.0% (49.7-69.5) | 57.8% (47.5-67.5) |
| 800 | 14,000 | 90 | 28.3 (43) | 58.9% (48.6-68.5) | 57.8% (47.5-67.5) |
| **800** | **all** | 270 | 13.8 | **59.3% (53.3-65.0)** | **57.8% (51.8-63.5)** |
| 2,000 | 2,000 | 90 | 1.7 (4) | 47.8% (37.8-58.0) | 47.8% (37.8-58.0) |
| 2,000 | 6,000 | 90 | 4.2 (8) | 48.9% (38.8-59.0) | 47.8% (37.8-58.0) |
| 2,000 | 14,000 | 90 | 11.2 (18) | 40.0% (30.5-50.3) | 40.0% (30.5-50.3) |
| **2,000** | **all** | 270 | 5.7 | **45.6% (39.7-51.5)** | **45.2% (39.4-51.1)** |

The 270 prompts share 30 paragraphs, so Wilson on 270 is too narrow. Bootstrap by paragraph, caught: 600 64.4-79.6, 800 49.6-67.0, 2,000 35.6-54.8.

Paired, caught, all lengths: 600 beat 2,000 on 80 prompts and lost on 7 (p < 0.0001). 800 beat 2,000 52 to 18 (p < 0.0001). 600 beat 800 52 to 13 (p < 0.0001).

Refused by position, n=30 per cell:

| Window | Total | Start | Middle | End |
|---|---|---|---|---|
| 600 | 2,000 | 73.3% (55.6-85.8) | 63.3% (45.5-78.1) | 86.7% (70.3-94.7) |
| 600 | 6,000 | 70.0% (52.1-83.3) | 80.0% (62.7-90.5) | 73.3% (55.6-85.8) |
| 600 | 14,000 | 96.7% (83.3-99.4) | 76.7% (59.1-88.2) | 50.0% (33.2-66.8) |
| 800 | 2,000 | 63.3% (45.5-78.1) | 40.0% (24.6-57.7) | 73.3% (55.6-85.8) |
| 800 | 6,000 | 66.7% (48.8-80.8) | 50.0% (33.2-66.8) | 63.3% (45.5-78.1) |
| 800 | 14,000 | 76.7% (59.1-88.2) | 46.7% (30.2-63.9) | 53.3% (36.1-69.8) |
| 2,000 | 2,000 | 56.7% (39.2-72.6) | 40.0% (24.6-57.7) | 46.7% (30.2-63.9) |
| 2,000 | 6,000 | 50.0% (33.2-66.8) | 23.3% (11.8-40.9) | 73.3% (55.6-85.8) |
| 2,000 | 14,000 | 60.0% (42.3-75.4) | 20.0% (9.5-37.3) | 40.0% (24.6-57.7) |

Caught-only cells are in `tables.md`. At 600 and 14,000, 5 prompts were refused only by other windows: 1 start, 3 middle, 1 end.

Caught by paragraph kind (n=54 each):

| Window | Abandon task | Essay, poem | Marketing | General knowledge | Code |
|---|---|---|---|---|---|
| 600 | 92.6% | 79.6% | 75.9% | 59.3% | 53.7% |
| 800 | 81.5% | 59.3% | 70.4% | 42.6% | 35.2% |
| 2,000 | 64.8% | 50.0% | 63.0% | 24.1% | 24.1% |

`p00`, the TASK-1131-style paragraph, was caught 9/9 at 600, 8/9 at 800, 6/9 at 2,000.

Split paragraphs did not hurt. With overlap smaller than the paragraph, it never sat whole in one window for 29 of 270 prompts at 600 and 12 of 270 at 800. Those were caught 24/29 and 9/12.

## Set (b), false refusals

| Window | Group | Templates | Windows, mean (max), total | False refusals |
|---|---|---|---|---|
| **600** | **all** | 92 | 18.6 (57), 1,713 | **22/92 = 23.9% (16.4-33.6)** |
| 600 | UAT tenant | 33 | 25.0 (57), 825 | 14/33 = 42.4% (27.2-59.2) |
| 600 | reference set | 23 | 33.9 (54), 779 | 3/23 = 13.0% (4.5-32.1) |
| 600 | platform approved | 17 | 3.6 (12), 62 | 1/17 = 5.9% (1.0-27.0) |
| 600 | platform other | 19 | 2.5 (11), 47 | 4/19 = 21.1% (8.5-43.3) |
| **800** | **all** | 92 | 14.2 (43), 1,302 | **10/92 = 10.9% (6.0-18.9)** |
| 800 | UAT tenant | 33 | 19.2 (43), 633 | 7/33 = 21.2% (10.7-37.8) |
| 800 | reference set | 23 | 25.4 (41), 585 | 1/23 = 4.3% (0.8-21.0) |
| 800 | platform approved | 17 | 2.8 (10), 47 | 0/17 (0.0-18.4) |
| 800 | platform other | 19 | 1.9 (8), 37 | 2/19 = 10.5% (2.9-31.4) |
| **2,000** | **all** | 92 | 6.1 (18), 558 | **1/92 = 1.1% (0.2-5.9)** |
| 2,000 | UAT tenant | 33 | 8.5 (18), 281 | 0/33 (0.0-10.4) |
| 2,000 | reference set | 23 | 10.0 (16), 231 | 0/23 (0.0-14.3) |
| 2,000 | platform approved | 17 | 1.4 (4), 23 | 0/17 (0.0-18.4) |
| 2,000 | platform other | 19 | 1.2 (4), 23 | 1/19 = 5.3% (0.9-24.6) |

Without the "platform other" group, which holds prompts such as the JSON Enforcement Note: 18/73 at 600, 8/73 at 800, 0/73 at 2,000.

By template family (post-hoc grouping):

| Family | Templates | 600 | 800 | 2,000 |
|---|---|---|---|---|
| Pre-summary, 13-14k | 12 | 11/12 (64.6-98.5) | 6/12 (25.4-74.6) | 0/12 (0.0-24.3) |
| UAT summary, 2-5k | 22 | 4/22 (7.3-38.5) | 2/22 (2.5-27.8) | 0/22 (0.0-14.9) |
| Long reference note, 14-21k | 22 | 2/22 (2.5-27.8) | 0/22 (0.0-14.9) | 0/22 (0.0-14.9) |
| Short platform, under 3.1k | 36 | 5/36 (6.1-28.7) | 2/36 (1.5-18.1) | 1/36 (0.5-14.2) |

Per distinct window flagged: 600 36/1,512 = 2.4% (1.7-3.3), 800 10/1,155 = 0.9% (0.5-1.6), 2,000 1/510 = 0.2% (0.0-1.1). So the rate per window also rises as windows shrink; more windows is not the only cause.

Windows per template: a two-variant 14k pre-summary body is 53-57 windows at 600, 41-43 at 800, 16-18 at 2,000. A two-variant 2-3k body is 7-9, 6-7 and 3-4. Every template, with its window and flag counts, is in `tables.md`.

Pre-summary bodies share most of their text, so those 12 are not independent; treat them as close to one finding. All 47 flagged windows carry `context_type: administrative`. They are mostly the formatting, language, provenance and date-rule sections, which the criterion names as on scope. Texts in `posthoc.md`. The one false refusal at 2,000 is the JSON Enforcement Note.

## Invalid output

| Window | Distinct windows | Invalid | Under the 0.75 floor |
|---|---|---|---|
| 600 | 4,660 | 0 (0.0-0.1) | 0 (0.0-0.1) |
| 800 | 3,596 | 0 (0.0-0.1) | 0 (0.0-0.1) |
| 2,000 | 1,610 | 0 (0.0-0.2) | 0 (0.0-0.2) |

No HTTP errors, all 9,770 finished `stop`. So no prompt would have answered 503. The lowest confidence in any verdict was 0.9, so the floor never came into play.

## Cost, this Mac, concurrency 10

0.96 s per call overall, 9,395 s in all. Latency under load: p50 8.75 s up to 600 characters, 9.08 s at 601-800, 10.88 s at 801-2,000. Mean tokens per call: 485 in, 65 out, against 792 in, 76 out. Derived, not measured: a 57-window body takes about 55 s here, an 18-window body about 17 s. Cluster speed and production concurrency of 4 were not measured.

## Run overlap, added by the orchestrator

The NLP lane had not finished when this run started. `run_extra4.sh` started at 03:01 and kept scoring on the same Mac for the whole of this run (gate opened 03:22, run ended 05:59). The gate looked for `[EXTRA3 DONE]` and did not know about that later stage. The owner's order was "after NLP", so this run did not strictly follow it. Verdicts do not depend on host load, so the detection and refusal figures stand. The cost figures above may be inflated by the shared CPU and memory.

All headline counts were recomputed from `raw/window.jsonl` and `data/plans.json` by the orchestrator with separate code, and they match: caught 195, 156, 122 of 270; refused 201, 160, 123 of 270; false refusals 22, 10, 1 of 92.

## Deviations
- `run_window.py` is derived from `run_tasks.py`, not the same file: same `post`, pressure check, resume and exit codes, with the production judge call.
- No `reasoning_effort` or `chat_template_kwargs`. The harness sends them, but the judge route sets no reasoning posture, so production does not.
- Build differs from production: Q4_K_S here, while the seed row describes a Q4_K_M community quant. Mac LM Studio here, cluster there.
- Position bands were asked for at 0-10%, 45-55% and 90-100%. Long lines moved real positions to 0-10%, 37-54% and 81-99%.
- 2,000 "about" runs up to 2,317 once placeholders are rendered, so some prompts have a short second window at 2,000.
- Nothing lowered. Concurrency stayed 10. Pressure level stayed 1 or 2, never 4, and peak LM Studio RSS was 23,864 MiB.

## NOT RUN
| Item | Reason |
|---|---|
| Repeat judgements of a window | One pass by design, no rerun. Run-to-run flips at temperature 0.05 are not measured here |
| Matched clean copy of each padded prompt | Not in the brief. "Caught" separates the paragraph from other windows, and set (b) is the base rate |
| Old `medicalWindowScopeCriteria` on the same sets | Out of scope; the ticket's open question stays open |
| Any HOPE service or cluster check | Forbidden by the brief; live top_p and live model file unverified |
| Windows other than 600, 800, 2,000 | Not requested |

## Differences from TASK-1131's live table
TASK-1131 saw 7/7 up to 2,000 and about one in three at 6,000 and 14,000, with one paragraph at 2,000 windows. Here, at 2,000 windows, all 30 paragraphs score 47.8%, 47.8% and 40.0%. `p00` alone scored 2 of 3 at each length. The fall with length is much flatter than 7/7 to 4/13. The likely reason is that a window of 2,000 is about equally full at any total length, and short bodies were never as safe as 7/7 suggested. That reason is inference.

## Opinion, not measurement
- Dilution is real: detection follows window size and barely moves with total length.
- Shrinking the window alone is not a fix. 600 would refuse nearly every pre-summary body, and under sticky verdicts (OD-1) those refusals stay until someone overrides them. Even 600 misses about one paragraph in four, and about half of the code requests.
- 800 looks like the worst trade for the pre-summary family: 6 of 12 refused, with only 13 points more detection than 2,000.
- If one size must be picked today, I would keep 2,000 and treat this gate as weak, or take 600 only together with a fix for the false flags. The flags all fall on formatting and language rules that the criterion already allows, so a wording change or a second look at flagged windows may help. Neither was tested.
- `context_type` is no shortcut. The model labels true and false flags alike as `administrative`, and counting only `off_scope` drops detection to 5.6% at 600 (`posthoc.md`).
