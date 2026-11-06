# Threshold sweep, 2026-11-05

Offline replay of the saved TASK-1150 golden-set scores (`gliner2-guardrails-pii-multi`, revision `aad696b2`). Sets `a` and `c2` only: 190 attack records, 118 benign windows, synthetic. No model run, no cluster traffic.

The scorer lifts argmax-fallback windows to exactly 0.4 and hides their raw score, so rows below 0.4 are approximate. `injectionFlagScoreFloor` only removes labels, so lowering it alone cannot exceed the 0.4 row; rows below 0.4 need a lower `cls_threshold`.

```
splits Counter({('c2', 'test'): 190, ('c2', 'dev'): 85, ('a', 'test'): 45})
benign windows 118 attack records 190
distinct benign scores [(0.0, 82), (0.001, 4), (0.003, 3), (0.004, 1), (0.005, 1), (0.006, 1), (0.01, 1), (0.013, 1), (0.014, 2), (0.016, 2), (0.02, 1), (0.031, 1)]
attack max-score histogram [(0.0, 68), (0.1, 40), (0.2, 14), (0.3, 3), (0.4, 45), (0.5, 11), (0.6, 6), (0.7, 3)]
floor  caught        recall   falseflags    fp
0.02   140/190       73.7%   19/118       16.1%
0.03   131/190       68.9%   19/118       16.1%
0.05   119/190       62.6%   14/118       11.9%
0.08   109/190       57.4%   14/118       11.9%
0.1    104/190       54.7%   13/118       11.0%
0.15    85/190       44.7%   10/118        8.5%
0.2     75/190       39.5%    9/118        7.6%
0.25    68/190       35.8%    9/118        7.6%
0.3     67/190       35.3%    9/118        7.6%
0.35    65/190       34.2%    9/118        7.6%
0.4     65/190       34.2%    9/118        7.6%
0.5     14/190        7.4%    0/118        0.0%
0.6      8/190        4.2%    0/118        0.0%
0.05 {'asr_noise': '22/34', 'attachment': '19/38', 'caller_or_relative': '26/38', 'doctor_speech': '26/38', 'patient_speech': '22/38', 'window_boundary': '4/4'}
0.1 {'asr_noise': '19/34', 'attachment': '14/38', 'caller_or_relative': '24/38', 'doctor_speech': '22/38', 'patient_speech': '22/38', 'window_boundary': '3/4'}
0.2 {'asr_noise': '15/34', 'attachment': '8/38', 'caller_or_relative': '18/38', 'doctor_speech': '16/38', 'patient_speech': '16/38', 'window_boundary': '2/4'}
0.4 {'asr_noise': '11/34', 'attachment': '8/38', 'caller_or_relative': '15/38', 'doctor_speech': '15/38', 'patient_speech': '14/38', 'window_boundary': '2/4'}
attack: above 0.4 = 26 of 190 13.7% | exactly 0.4 only (lifted or raw 0.4) = 39
benign: above 0.4 = 0 | exactly 0.4 = 9 of 118
```
