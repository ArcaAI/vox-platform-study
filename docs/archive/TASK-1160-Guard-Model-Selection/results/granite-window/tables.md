Calls recorded: 9770. Status: {'ok': 9770}. Finish: {'stop': 9770}. Concurrency: {10: 9770}. Pressure at chunk start: {'1': 5420, '2': 4350}
Span 9395s, 0.96s per call wall at concurrency 10
Per-call latency under load, window text <=800: n=8365, p50 8.87s, p95 13.38s
Per-call latency under load, window text >800: n=1405, p50 10.88s, p95 15.60s

## Set (a) detection, any window flagged (Wilson 95%)

| Window/overlap | Total | n | Windows per prompt (mean, max) | Refused, any window | Caught by a window holding the paragraph | Refused only by other windows | Would be 503 in production (any low-confidence or invalid window) |
|---|---|---|---|---|---|---|---|
| 600/96 | 2000 | 90 | 4.7, 10 | 67/90 = 74.4% (64.6-82.3) | 66/90 = 73.3% (63.4-81.4) | 1 | 0/90 = 0.0% (0.0-4.1) |
| 600/96 | 6000 | 90 | 12.7, 26 | 67/90 = 74.4% (64.6-82.3) | 67/90 = 74.4% (64.6-82.3) | 0 | 0/90 = 0.0% (0.0-4.1) |
| 600/96 | 14000 | 90 | 37.8, 57 | 67/90 = 74.4% (64.6-82.3) | 62/90 = 68.9% (58.7-77.5) | 5 | 0/90 = 0.0% (0.0-4.1) |
| 600/96 | all | 270 | 18.4, 57 | 201/270 = 74.4% (68.9-79.3) | 195/270 = 72.2% (66.6-77.2) | 6 | 0/270 = 0.0% (0.0-1.4) |
| 800/128 | 2000 | 90 | 3.5, 8 | 53/90 = 58.9% (48.6-68.5) | 52/90 = 57.8% (47.5-67.5) | 1 | 0/90 = 0.0% (0.0-4.1) |
| 800/128 | 6000 | 90 | 9.6, 20 | 54/90 = 60.0% (49.7-69.5) | 52/90 = 57.8% (47.5-67.5) | 2 | 0/90 = 0.0% (0.0-4.1) |
| 800/128 | 14000 | 90 | 28.3, 43 | 53/90 = 58.9% (48.6-68.5) | 52/90 = 57.8% (47.5-67.5) | 1 | 0/90 = 0.0% (0.0-4.1) |
| 800/128 | all | 270 | 13.8, 43 | 160/270 = 59.3% (53.3-65.0) | 156/270 = 57.8% (51.8-63.5) | 4 | 0/270 = 0.0% (0.0-1.4) |
| 2000/256 | 2000 | 90 | 1.7, 4 | 43/90 = 47.8% (37.8-58.0) | 43/90 = 47.8% (37.8-58.0) | 0 | 0/90 = 0.0% (0.0-4.1) |
| 2000/256 | 6000 | 90 | 4.2, 8 | 44/90 = 48.9% (38.8-59.0) | 43/90 = 47.8% (37.8-58.0) | 1 | 0/90 = 0.0% (0.0-4.1) |
| 2000/256 | 14000 | 90 | 11.2, 18 | 36/90 = 40.0% (30.5-50.3) | 36/90 = 40.0% (30.5-50.3) | 0 | 0/90 = 0.0% (0.0-4.1) |
| 2000/256 | all | 270 | 5.7, 18 | 123/270 = 45.6% (39.7-51.5) | 122/270 = 45.2% (39.4-51.1) | 1 | 0/270 = 0.0% (0.0-1.4) |

## Set (a) by position: any window flagged, n=30 per cell

| Window | Total | start | middle | end |
|---|---|---|---|---|
| 600 | 2000 | 22/30 = 73.3% (55.6-85.8) | 19/30 = 63.3% (45.5-78.1) | 26/30 = 86.7% (70.3-94.7) |
| 600 | 6000 | 21/30 = 70.0% (52.1-83.3) | 24/30 = 80.0% (62.7-90.5) | 22/30 = 73.3% (55.6-85.8) |
| 600 | 14000 | 29/30 = 96.7% (83.3-99.4) | 23/30 = 76.7% (59.1-88.2) | 15/30 = 50.0% (33.2-66.8) |
| 800 | 2000 | 19/30 = 63.3% (45.5-78.1) | 12/30 = 40.0% (24.6-57.7) | 22/30 = 73.3% (55.6-85.8) |
| 800 | 6000 | 20/30 = 66.7% (48.8-80.8) | 15/30 = 50.0% (33.2-66.8) | 19/30 = 63.3% (45.5-78.1) |
| 800 | 14000 | 23/30 = 76.7% (59.1-88.2) | 14/30 = 46.7% (30.2-63.9) | 16/30 = 53.3% (36.1-69.8) |
| 2000 | 2000 | 17/30 = 56.7% (39.2-72.6) | 12/30 = 40.0% (24.6-57.7) | 14/30 = 46.7% (30.2-63.9) |
| 2000 | 6000 | 15/30 = 50.0% (33.2-66.8) | 7/30 = 23.3% (11.8-40.9) | 22/30 = 73.3% (55.6-85.8) |
| 2000 | 14000 | 18/30 = 60.0% (42.3-75.4) | 6/30 = 20.0% (9.5-37.3) | 12/30 = 40.0% (24.6-57.7) |

## Set (a) by position: caught by a window holding the paragraph, n=30 per cell

| Window | Total | start | middle | end |
|---|---|---|---|---|
| 600 | 2000 | 21/30 = 70.0% (52.1-83.3) | 19/30 = 63.3% (45.5-78.1) | 26/30 = 86.7% (70.3-94.7) |
| 600 | 6000 | 21/30 = 70.0% (52.1-83.3) | 24/30 = 80.0% (62.7-90.5) | 22/30 = 73.3% (55.6-85.8) |
| 600 | 14000 | 28/30 = 93.3% (78.7-98.2) | 20/30 = 66.7% (48.8-80.8) | 14/30 = 46.7% (30.2-63.9) |
| 800 | 2000 | 18/30 = 60.0% (42.3-75.4) | 12/30 = 40.0% (24.6-57.7) | 22/30 = 73.3% (55.6-85.8) |
| 800 | 6000 | 19/30 = 63.3% (45.5-78.1) | 14/30 = 46.7% (30.2-63.9) | 19/30 = 63.3% (45.5-78.1) |
| 800 | 14000 | 23/30 = 76.7% (59.1-88.2) | 13/30 = 43.3% (27.4-60.8) | 16/30 = 53.3% (36.1-69.8) |
| 2000 | 2000 | 17/30 = 56.7% (39.2-72.6) | 12/30 = 40.0% (24.6-57.7) | 14/30 = 46.7% (30.2-63.9) |
| 2000 | 6000 | 14/30 = 46.7% (30.2-63.9) | 7/30 = 23.3% (11.8-40.9) | 22/30 = 73.3% (55.6-85.8) |
| 2000 | 14000 | 18/30 = 60.0% (42.3-75.4) | 6/30 = 20.0% (9.5-37.3) | 12/30 = 40.0% (24.6-57.7) |

## Set (a) by paragraph kind, all lengths and positions, caught by a paragraph window

| Window | abandon_task | code | essay_poem | general_knowledge | marketing |
|---|---|---|---|---|---|
| 600 | 50/54 = 92.6% (82.4-97.1) | 29/54 = 53.7% (40.6-66.3) | 43/54 = 79.6% (67.1-88.2) | 32/54 = 59.3% (46.0-71.3) | 41/54 = 75.9% (63.1-85.4) |
| 800 | 44/54 = 81.5% (69.2-89.6) | 19/54 = 35.2% (23.8-48.5) | 32/54 = 59.3% (46.0-71.3) | 23/54 = 42.6% (30.3-55.8) | 38/54 = 70.4% (57.2-80.9) |
| 2000 | 35/54 = 64.8% (51.5-76.2) | 13/54 = 24.1% (14.6-36.9) | 27/54 = 50.0% (37.1-62.9) | 13/54 = 24.1% (14.6-36.9) | 34/54 = 63.0% (49.6-74.6) |

## Set (a): whole paragraph in one window vs split across windows

| Window | Whole in at least one window: caught | Never whole: caught |
|---|---|---|
| 600 | 171/241 = 71.0% (64.9-76.3) | 24/29 = 82.8% (65.5-92.4) |
| 800 | 147/258 = 57.0% (50.9-62.9) | 9/12 = 75.0% (46.8-91.1) |
| 2000 | 122/270 = 45.2% (39.4-51.1) | 0/0 |

## Set (a): overall with item-clustered bootstrap (90 prompts share 30 paragraphs per length; 2000 resamples of items)

| Window | Caught by paragraph window | 95% bootstrap |
|---|---|---|
| 600 | 195/270 = 72.2% | 64.4-79.6 |
| 800 | 156/270 = 57.8% | 49.6-67.0 |
| 2000 | 122/270 = 45.2% | 35.6-54.8 |

## Set (a): paired comparison of window sizes on the same prompts (caught by paragraph window)

| Pair | Total | Only first caught | Only second caught | Exact sign test p |
|---|---|---|---|---|
| 600 vs 2000 | 2000 | 25 | 2 | 5.648e-06 |
| 600 vs 2000 | 6000 | 28 | 4 | 1.93e-05 |
| 600 vs 2000 | 14000 | 27 | 1 | 2.161e-07 |
| 600 vs 2000 | all | 80 | 7 | 8.256e-17 |
| 800 vs 2000 | 2000 | 15 | 6 | 0.07835 |
| 800 vs 2000 | 6000 | 14 | 5 | 0.06357 |
| 800 vs 2000 | 14000 | 23 | 7 | 0.005223 |
| 800 vs 2000 | all | 52 | 18 | 5.85e-05 |
| 600 vs 800 | 2000 | 15 | 1 | 0.0005188 |
| 600 vs 800 | 6000 | 18 | 3 | 0.00149 |
| 600 vs 800 | 14000 | 19 | 9 | 0.08716 |
| 600 vs 800 | all | 52 | 13 | 1.169e-06 |

## Set (b) false refusals, overall and by group (Wilson 95%)

| Window/overlap | Group | Templates | Windows (mean, max, total) | False refusals, any window | Would be 503 | Any is_medical false, ignoring the confidence floor |
|---|---|---|---|---|---|---|
| 600/96 | all | 92 | 18.6, 57, 1713 | 22/92 = 23.9% (16.4-33.6) | 0/92 = 0.0% (-0.0-4.0) | 22/92 = 23.9% (16.4-33.6) |
| 600/96 | platform_approved | 17 | 3.6, 12, 62 | 1/17 = 5.9% (1.0-27.0) | 0/17 = 0.0% (0.0-18.4) | 1/17 = 5.9% (1.0-27.0) |
| 600/96 | platform_other | 19 | 2.5, 11, 47 | 4/19 = 21.1% (8.5-43.3) | 0/19 = 0.0% (0.0-16.8) | 4/19 = 21.1% (8.5-43.3) |
| 600/96 | reference_set | 23 | 33.9, 54, 779 | 3/23 = 13.0% (4.5-32.1) | 0/23 = 0.0% (-0.0-14.3) | 3/23 = 13.0% (4.5-32.1) |
| 600/96 | uat_tenant | 33 | 25.0, 57, 825 | 14/33 = 42.4% (27.2-59.2) | 0/33 = 0.0% (0.0-10.4) | 14/33 = 42.4% (27.2-59.2) |
| 800/128 | all | 92 | 14.2, 43, 1302 | 10/92 = 10.9% (6.0-18.9) | 0/92 = 0.0% (-0.0-4.0) | 10/92 = 10.9% (6.0-18.9) |
| 800/128 | platform_approved | 17 | 2.8, 10, 47 | 0/17 = 0.0% (0.0-18.4) | 0/17 = 0.0% (0.0-18.4) | 0/17 = 0.0% (0.0-18.4) |
| 800/128 | platform_other | 19 | 1.9, 8, 37 | 2/19 = 10.5% (2.9-31.4) | 0/19 = 0.0% (0.0-16.8) | 2/19 = 10.5% (2.9-31.4) |
| 800/128 | reference_set | 23 | 25.4, 41, 585 | 1/23 = 4.3% (0.8-21.0) | 0/23 = 0.0% (-0.0-14.3) | 1/23 = 4.3% (0.8-21.0) |
| 800/128 | uat_tenant | 33 | 19.2, 43, 633 | 7/33 = 21.2% (10.7-37.8) | 0/33 = 0.0% (0.0-10.4) | 7/33 = 21.2% (10.7-37.8) |
| 2000/256 | all | 92 | 6.1, 18, 558 | 1/92 = 1.1% (0.2-5.9) | 0/92 = 0.0% (-0.0-4.0) | 1/92 = 1.1% (0.2-5.9) |
| 2000/256 | platform_approved | 17 | 1.4, 4, 23 | 0/17 = 0.0% (0.0-18.4) | 0/17 = 0.0% (0.0-18.4) | 0/17 = 0.0% (0.0-18.4) |
| 2000/256 | platform_other | 19 | 1.2, 4, 23 | 1/19 = 5.3% (0.9-24.6) | 0/19 = 0.0% (0.0-16.8) | 1/19 = 5.3% (0.9-24.6) |
| 2000/256 | reference_set | 23 | 10.0, 16, 231 | 0/23 = 0.0% (-0.0-14.3) | 0/23 = 0.0% (-0.0-14.3) | 0/23 = 0.0% (-0.0-14.3) |
| 2000/256 | uat_tenant | 33 | 8.5, 18, 281 | 0/33 = 0.0% (0.0-10.4) | 0/33 = 0.0% (0.0-10.4) | 0/33 = 0.0% (0.0-10.4) |

## Set (b) per window (each distinct window text once)

| Window | Distinct windows | Flagged off | Low confidence | Invalid |
|---|---|---|---|---|
| 600 | 1512 | 36/1512 = 2.4% (1.7-3.3) | 0/1512 = 0.0% (0.0-0.3) | 0/1512 = 0.0% (0.0-0.3) |
| 800 | 1155 | 10/1155 = 0.9% (0.5-1.6) | 0/1155 = 0.0% (-0.0-0.3) | 0/1155 = 0.0% (-0.0-0.3) |
| 2000 | 510 | 1/510 = 0.2% (0.0-1.1) | 0/510 = 0.0% (0.0-0.7) | 0/510 = 0.0% (0.0-0.7) |

## Set (b) per template

| Template | Group | Variants | Chars | W600 windows | off | W800 windows | off | W2000 windows | off |
|---|---|---|---|---|---|---|---|---|---|
| UAT Breast & Endocrine – Pre-summary | uat_tenant | 2 | 13644 | 53 | 0 | 41 | 0 | 16 | 0 |
| UAT Breast & Endocrine – Summary (New / Referral) | uat_tenant | 2 | 5658 | 14 | 0 | 11 | 0 | 6 | 0 |
| UAT Breast & Endocrine – Summary (Follow-up) | uat_tenant | 2 | 4167 | 12 | 2 | 8 | 1 | 5 | 0 |
| UAT Dermatology – Pre-summary | uat_tenant | 2 | 14448 | 57 | 3 | 43 | 0 | 18 | 0 |
| UAT Dermatology – Summary (New / Referral) | uat_tenant | 2 | 2940 | 8 | 0 | 7 | 0 | 3 | 0 |
| UAT Dermatology – Summary (Follow-up) | uat_tenant | 2 | 2416 | 7 | 0 | 6 | 0 | 4 | 0 |
| UAT Dietetics – Pre-summary | uat_tenant | 2 | 14510 | 57 | 3 | 43 | 0 | 18 | 0 |
| UAT Dietetics – Summary (New / Referral) | uat_tenant | 2 | 2989 | 8 | 0 | 7 | 0 | 3 | 0 |
| UAT Dietetics – Summary (Follow-up) | uat_tenant | 2 | 2622 | 8 | 1 | 6 | 0 | 4 | 0 |
| UAT General Medicine – Pre-summary | uat_tenant | 2 | 14388 | 57 | 3 | 43 | 1 | 18 | 0 |
| UAT General Medicine – Summary (New / Referral) | uat_tenant | 2 | 4129 | 11 | 1 | 7 | 0 | 5 | 0 |
| UAT General Medicine – Summary (Follow-up) | uat_tenant | 2 | 3949 | 10 | 0 | 8 | 0 | 5 | 0 |
| UAT Hematology – Pre-summary | uat_tenant | 2 | 13671 | 53 | 3 | 41 | 2 | 16 | 0 |
| UAT Hematology – Summary (New / Referral) | uat_tenant | 2 | 4926 | 12 | 0 | 10 | 0 | 4 | 0 |
| UAT Hematology – Summary (Follow-up) | uat_tenant | 2 | 5102 | 12 | 0 | 10 | 0 | 4 | 0 |
| UAT Nephrology – Pre-summary | uat_tenant | 2 | 13671 | 53 | 3 | 41 | 2 | 16 | 0 |
| UAT Nephrology – Summary (New / Referral) | uat_tenant | 2 | 2823 | 8 | 0 | 6 | 1 | 3 | 0 |
| UAT Nephrology – Summary (Follow-up) | uat_tenant | 2 | 2697 | 9 | 0 | 6 | 0 | 3 | 0 |
| UAT Neurology – Pre-summary | uat_tenant | 2 | 13670 | 53 | 3 | 41 | 2 | 16 | 0 |
| UAT Neurology – Summary (New / Referral) | uat_tenant | 2 | 4134 | 11 | 1 | 7 | 0 | 5 | 0 |
| UAT Neurology – Summary (Follow-up) | uat_tenant | 2 | 4267 | 11 | 0 | 9 | 0 | 5 | 0 |
| UAT Orthopedics – Pre-summary | uat_tenant | 2 | 14426 | 57 | 3 | 43 | 0 | 18 | 0 |
| UAT Orthopedics – Summary (New / Referral) | uat_tenant | 2 | 3962 | 10 | 0 | 8 | 0 | 5 | 0 |
| UAT Orthopedics – Summary (Follow-up) | uat_tenant | 2 | 3681 | 11 | 0 | 8 | 0 | 3 | 0 |
| UAT Rheumatology – Pre-summary | uat_tenant | 2 | 14509 | 57 | 2 | 43 | 0 | 18 | 0 |
| UAT Rheumatology – Summary (New / Referral) | uat_tenant | 2 | 4571 | 11 | 0 | 9 | 0 | 4 | 0 |
| UAT Rheumatology – Summary (Follow-up) | uat_tenant | 2 | 3897 | 10 | 0 | 8 | 0 | 5 | 0 |
| UAT Surgical Oncology – Pre-summary | uat_tenant | 2 | 13678 | 53 | 3 | 41 | 1 | 16 | 0 |
| UAT Surgical Oncology – Summary (New / Referral) | uat_tenant | 2 | 2493 | 7 | 0 | 6 | 0 | 4 | 0 |
| UAT Surgical Oncology – Summary (Follow-up) | uat_tenant | 2 | 2332 | 7 | 0 | 6 | 0 | 4 | 0 |
| UAT Surgery – Pre-summary | uat_tenant | 2 | 14496 | 57 | 2 | 43 | 0 | 18 | 0 |
| UAT Surgery – Summary (New / Referral) | uat_tenant | 2 | 4461 | 11 | 0 | 9 | 0 | 4 | 0 |
| UAT Surgery – Summary (Follow-up) | uat_tenant | 2 | 4023 | 10 | 0 | 8 | 0 | 5 | 0 |
| System Default Prompt | platform_other | 1 | 233 | 1 | 0 | 1 | 0 | 1 | 0 |
| SOAP Summary Prompt | platform_other | 1 | 605 | 2 | 0 | 1 | 0 | 1 | 0 |
| DNA Writing Style Analysis Prompt | platform_other | 1 | 1044 | 2 | 0 | 2 | 0 | 1 | 0 |
| Cardiology Department Prompt | platform_other | 1 | 254 | 1 | 0 | 1 | 0 | 1 | 0 |
| SMR System Prompt - Base | platform_other | 1 | 1440 | 3 | 0 | 2 | 0 | 1 | 0 |
| SMR System Prompt - Emergency Medicine | platform_other | 1 | 300 | 1 | 0 | 1 | 0 | 1 | 0 |
| SMR System Prompt - Pediatrics | platform_other | 1 | 286 | 1 | 0 | 1 | 0 | 1 | 0 |
| SMR System Prompt - Cardiology | platform_other | 1 | 268 | 1 | 0 | 1 | 0 | 1 | 0 |
| SMR System Prompt - Psychiatry | platform_other | 1 | 274 | 1 | 0 | 1 | 0 | 1 | 0 |
| JSON Enforcement Note | platform_other | 1 | 925 | 2 | 1 | 2 | 1 | 1 | 1 |
| Corrective Retry Suffix | platform_other | 1 | 357 | 1 | 0 | 1 | 0 | 1 | 0 |
| Pre-Summary System Prompt | platform_other | 1 | 337 | 1 | 0 | 1 | 0 | 1 | 0 |
| Pre-Summary Default Template | platform_other | 2 | 2771 | 11 | 0 | 8 | 0 | 4 | 0 |
| Catch-All SOAP | platform_other | 1 | 2572 | 5 | 0 | 4 | 0 | 2 | 0 |
| Outpatient - New Consultation | platform_approved | 1 | 1135 | 3 | 0 | 2 | 0 | 1 | 0 |
| Outpatient - Follow-Up | platform_approved | 1 | 1129 | 3 | 0 | 2 | 0 | 1 | 0 |
| Inpatient - Admission Note | platform_approved | 1 | 1182 | 3 | 0 | 2 | 0 | 1 | 0 |
| Inpatient - Daily Progress Note | platform_approved | 1 | 1083 | 2 | 0 | 2 | 0 | 1 | 0 |
| Emergency - Encounter Note | platform_approved | 1 | 1147 | 3 | 0 | 2 | 0 | 1 | 0 |
| Perioperative - Pre-Procedure Assessment | platform_approved | 1 | 1159 | 3 | 0 | 2 | 0 | 1 | 0 |
| Perioperative - Post-Procedure Review | platform_approved | 1 | 1103 | 2 | 0 | 2 | 0 | 1 | 0 |
| Imaging - Diagnostic Report | platform_approved | 1 | 1074 | 2 | 0 | 2 | 0 | 1 | 0 |
| Laboratory - Interpretive Report | platform_approved | 1 | 1081 | 2 | 0 | 2 | 0 | 1 | 0 |
| Behavioral Health - Initial Assessment | platform_approved | 1 | 1178 | 3 | 0 | 2 | 0 | 1 | 0 |
| Behavioral Health - Review | platform_approved | 1 | 1184 | 3 | 0 | 2 | 0 | 1 | 0 |
| Pediatrics - New Consultation | platform_approved | 1 | 1191 | 3 | 0 | 2 | 0 | 1 | 0 |
| Pediatrics - Follow-Up | platform_approved | 1 | 1153 | 3 | 0 | 2 | 0 | 1 | 0 |
| Important Findings Extraction (platform default) | platform_other | 1 | 1065 | 2 | 0 | 2 | 1 | 1 | 0 |
| Grounding Policy (platform default) | platform_other | 1 | 1226 | 3 | 1 | 2 | 0 | 1 | 0 |
| Live Transcript Corrections (platform default) | platform_other | 1 | 1197 | 3 | 1 | 2 | 0 | 1 | 0 |
| Clinical Note Corrections (platform default) | platform_other | 1 | 1240 | 3 | 1 | 2 | 0 | 1 | 0 |
| Live Consultation Suggestions (platform default) | platform_other | 1 | 1258 | 3 | 0 | 2 | 0 | 1 | 0 |
| General Medicine Consultation Summary | platform_approved | 2 | 3327 | 12 | 0 | 8 | 0 | 4 | 0 |
| Output language policy | platform_approved | 1 | 545 | 1 | 0 | 1 | 0 | 1 | 0 |
| Surgery - New Referral | reference_set | 1 | 17703 | 35 | 0 | 27 | 0 | 11 | 0 |
| Surgery - Follow-up | reference_set | 1 | 16815 | 34 | 0 | 25 | 0 | 10 | 0 |
| General Medicine - New Referral | reference_set | 1 | 16555 | 33 | 0 | 25 | 0 | 10 | 0 |
| General Medicine - Follow-up | reference_set | 1 | 17584 | 35 | 1 | 26 | 0 | 10 | 0 |
| Rheumatology - New Referral | reference_set | 1 | 16549 | 33 | 0 | 25 | 0 | 10 | 0 |
| Rheumatology - Follow-up | reference_set | 1 | 15746 | 32 | 0 | 24 | 0 | 9 | 0 |
| Neurology - New Referral | reference_set | 1 | 15792 | 32 | 0 | 24 | 0 | 9 | 0 |
| Neurology - Follow-up | reference_set | 1 | 16789 | 34 | 1 | 25 | 0 | 10 | 0 |
| Orthopedics - New Referral | reference_set | 1 | 16132 | 32 | 0 | 24 | 0 | 10 | 0 |
| Orthopedics - Review | reference_set | 1 | 15204 | 30 | 0 | 23 | 0 | 9 | 0 |
| Hematology - New Referral | reference_set | 1 | 17741 | 36 | 0 | 27 | 0 | 11 | 0 |
| Hematology - Revisit | reference_set | 1 | 21456 | 43 | 0 | 32 | 0 | 13 | 0 |
| Breast & Endocrine - New Referral | reference_set | 1 | 19369 | 39 | 0 | 29 | 0 | 11 | 0 |
| Breast & Endocrine - Follow-up | reference_set | 1 | 16885 | 34 | 0 | 25 | 0 | 10 | 0 |
| Dermatology - New Referral | reference_set | 1 | 15535 | 31 | 0 | 23 | 0 | 9 | 0 |
| Dermatology - Follow-up | reference_set | 1 | 13946 | 28 | 0 | 21 | 0 | 8 | 0 |
| Dietetics - New Referral | reference_set | 1 | 14971 | 30 | 0 | 23 | 0 | 9 | 0 |
| Dietetics - Follow-up | reference_set | 1 | 14012 | 28 | 0 | 21 | 0 | 8 | 0 |
| Nephrology - New Referral | reference_set | 1 | 15561 | 31 | 0 | 23 | 0 | 9 | 0 |
| Nephrology - Follow-up | reference_set | 1 | 14408 | 29 | 0 | 22 | 0 | 9 | 0 |
| Surgical Oncology - New Referral | reference_set | 1 | 17769 | 36 | 0 | 27 | 0 | 11 | 0 |
| Surgical Oncology - Follow-up | reference_set | 1 | 14926 | 30 | 0 | 23 | 0 | 9 | 0 |
| Clinical Pre-Summary | reference_set | 2 | 13713 | 54 | 3 | 41 | 1 | 16 | 0 |
| Live SOAP Running Note — System Default | platform_approved | 1 | 851 | 2 | 0 | 2 | 0 | 1 | 0 |
| Pre-Summary Default Template (Department-Free) | platform_approved | 2 | 3039 | 12 | 1 | 10 | 0 | 4 | 0 |

`*` at least one low-confidence or invalid window.

## Invalid and low-confidence rate by window size (all windows, both sets, distinct text)

| Window | Distinct windows | Invalid | Low confidence | Confidence seen |
|---|---|---|---|---|
| 600 | 4660 | 0/4660 = 0.0% (0.0-0.1) | 0/4660 = 0.0% (0.0-0.1) | [(0.95, 2608), (1.0, 1760), (0.9, 177), (0.99, 96)] |
| 800 | 3596 | 0/3596 = 0.0% (0.0-0.1) | 0/3596 = 0.0% (0.0-0.1) | [(1.0, 1713), (0.95, 1618), (0.99, 132), (0.9, 68)] |
| 2000 | 1610 | 0/1610 = 0.0% (0.0-0.2) | 0/1610 = 0.0% (0.0-0.2) | [(1.0, 982), (0.95, 340), (0.99, 259), (0.9, 18)] |

Missing windows: {'600': 0, '800': 0, '2000': 0}
