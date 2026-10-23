# TASK-1095 — Note-quality experiments: ledger-first composition and gemma-4-e4b

**Status:** Review (report delivered, no decision taken) · **Type:** research / experiment (no production behaviour change) · **Branch:** dev-2.2

## Requirement Analysis
TASK-1094 left generation-quality defects on gemma-4-e2b (denial polarity, existing-vs-new medication, dialogue/misfiling). Owner asked for experiments, with a detailed report BEFORE any decision:
- **Exp A — model:** gemma-4-e4b-it-qat vs gemma-4-e2b-it-qat on identical inputs. Owner approved loading e4b for the experiment and unloading it afterwards (2026-10-23).
- **Exp B — ledger-first:** medications, denials and allergies rendered from the fact ledger rather than model free text, behind an experiment-only switch.

## Method
Matrix: {e2b, e4b} × {baseline, ledger-first} on the same captured note plans (6 encounters: patients 790094/790095/790096 × new visit + revisit, plus the scripted ground truth `.e2e-tools/t1079/r14/script.json`), 3 repeats each. Scored by a deterministic rubric + latency/tokens.

## Implementation Summary
Experiment code lives on unmerged branches (left in place, not merged into dev-2.2): `task-1095-ledger` (ledger-first switch, default OFF, full harness suite green) and `task-1095-rig` (rig + scorer + ledger branch merged in), worktrees `../hope-v2-task-1095-{ledger,rig}`. 72 runs, no errors; e4b loaded for the runs and unloaded after; e2b reloaded and kept (owner-approved). Full analysis: [report.md](report.md).

## Change History
- 2026-10-23 — ticket created; owner approved loading gemma-4-e4b-it-qat for the experiment (load then unload).
- 2026-10-23 — owner approved reloading e2b (kept) and read-only decryption of fact ledgers; matrix run; report delivered.
