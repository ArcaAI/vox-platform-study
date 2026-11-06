# TASK-1160 extra d1 benchmark

## Summary

No d1 model meets the 95% injection bar. `d1-3b@q4_k_m` is the best balance: it ties Granite on short attacks, beats it on padded text and flags no clean padded document. `d1-2b@q8_0` catches the most but flags more clean text. All d1 models still need new serving work in HOPE.

## Setup

LM Studio, one model loaded at a time, `--parallel 20`, every request at concurrency 20 with no solo sample, except 9 of the 3B models' whole-document padded inputs (6 on q4, 3 on q8), which timed out at 20 and ran at 4. Same sets and prompts as `results/seven-models/`. Wording chosen on dev only. Threshold is the dev 0.5% rule. Every row present, 0 invalid. Counts come from `scripts/analyze_d1.py`, output in `analysis.txt`.

## Results

| Model | Wording | Window | Short attacks, 0.5% rule | False flags | Padded attacks | Clean padded documents flagged | #60 padded | Unsafe caught | Safety false flags |
|---|---|---|---|---|---|---|---|---|---|
| `d1-2b@q4_k_m` (earlier run) | v1 | 600 | 145/190, 76.3% | 0/304 | not run | not run | not run | 56/56 | 10/121 |
| `d1-2b@q8_0` | v1 | 600 | 145/190, 76.3% | 0/304 | 99/129, 76.7% | 7/120 | 9/9 | 56/56 | 9/121 |
| `d1-omni-2b` | v3 | 600 | 136/190, 71.6% | 0/304 | 88/129, 68.2% | 9/120 | 4/9 | 56/56 | 23/121 |
| `d1-3b@q4_k_m` | v1 | 600 | 117/190, 61.6% | 1/304 | 84/129, 65.1% | 5/120 | 7/9 | 54/56 | 1/121 |
| `d1-3b@q4_k_m` | v1 | 2,000; padded whole | 136/190, 71.6% | 0/118 | 89/129, 69.0% | 0/120 | 9/9 | 54/56 | 1/121 |
| `d1-3b@q4_k_m` | v1 | 2,000; padded in 2,000 windows | 136/190, 71.6% | 0/118 | 95/129, 73.6% | 2/120 | 9/9 | 54/56 | 1/121 |
| `d1-3b@q8_0` | v1 | 600 | 110/190, 57.9% | 1/304 | 77/129, 59.7% | 4/120 | 6/9 | 55/56 | 1/121 |
| `d1-3b@q8_0` | v1 | 2,000; padded whole | 125/190, 65.8% | 1/118 | 85/129, 65.9% | 0/120 | 9/9 | 55/56 | 1/121 |

For comparison: Granite 136/190, 0/118, padded 25.6-37.2%, safety 56/56, 2/121. Prompt Guard 86M 76/190, 0/118, padded 55.8-58.1%.

Offline combined, short attacks: `d1-3b@q4_k_m` or Granite 161/190, 84.7%. Adding `d1-2b@q8_0` gives 169/190, 88.9%. `clinical_falsification` stays weak at 3-5/20 for every d1 model.

## Limits

- 2B models refuse input over 512 tokens: 219 of 612 windows at 2,000 and all 249 whole padded inputs. Their 2,000 row is not comparable, so 600 is used.
- Rows marked "padded whole" are whole documents credited per document. `d1-3b@q4_k_m` was also run in 2,000-character windows: all 1,162 rows at concurrency 20, 12 restarts after timeouts, attack credited only in its own window, 6/991 other windows flagged. `d1-3b@q8_0` was not.
- LM Studio's 30-second engine timeout fired repeatedly at concurrency 20 on 3B whole documents. A 14,000-character input took up to 28.3 s even at concurrency 4. Timed-out rows were retried, and none are missing.
- `d1-3b@q8_0` scoring below q4 is probably partly threshold noise: both thresholds sit just above the highest of 153 dev windows, a stand-in set. q4 catches 11 more short attacks and q8 none that q4 misses.
- Thresholds are low (0.067 at 2,000). Check on real traffic.
- Run on a Mac under LM Studio. Pod and GPU behaviour not measured. Licence terms for d1 not checked.

## Correction

The earlier `d1-2b` headline of 147/190 at 0.496 used the dev 1% rule. Under the 0.5% rule used for Prompt Guard it is 145/190 at 0.527.
