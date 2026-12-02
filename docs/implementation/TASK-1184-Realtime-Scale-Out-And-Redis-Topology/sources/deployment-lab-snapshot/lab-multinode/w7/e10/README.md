# E-10 — over capacity: N+1 sessions against a lab cap

## Summary
- Tests AC-5: at the STT fleet or tenant cap a new session is refused explicitly (HTTP 429 + `Retry-After`) and admitted sessions keep their latency.
- Verdict: PASS for both caps (fleet cap 10 with 12 sessions; per-tenant cap 6 with 8 sessions). Each of 3 direct creates got 429, `Retry-After: 5`, `STT_CAPACITY_EXCEEDED`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-10-over-capacity.md`.
- `e10-setting.py` is also a shared helper (read/write one SYSTEM registry setting); other experiments call it as `/root/e10-setting.py`.

## What it tests and the pass bars
- AC-5: "at capacity a new session is refused explicitly (HTTP 429 + Retry-After on create, or a defined WS close code) and admitted sessions keep their latency".
- Caps are the governed settings `stt.capacity.maxStreams` (fleet, SYSTEM) and `stt.capacity.perTenantMaxStreams` (tenant, falls back to SYSTEM).
- Runs (N = sessions asked): `base` caps 0/0, N=10, no refusal (latency baseline); `cap` fleet cap 10, N=12, 2 refused; `tenant` fleet 0, per-tenant 6, N=8, 2 refused.
- Numeric pass bars beyond the above: none recorded in the result doc. Measured: refusal at exactly used = limit, 61-87 ms, admitted lag p50 157 vs 160 ms baseline.

## Files
| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e10-chain.sh` | The whole experiment: per run sets the caps, restarts hope-stt, starts the direct-create checker, runs the probe, collects check/gateway/STT lines | `usage: e10-chain.sh [runs...]` (default `base cap tenant`); env `DUR` (120), `HOLD` (60). Calls `/root/gx.sh`, `/root/quiet.sh` (`LVM_ONLY=1`), `/root/e4-run.sh`, `e4-probe-e9.mjs --log-all`, `/root/e10-setting.py`. Writes `/root/e10-changes.log`, `/root/e4/e10-<run>/` | pve-node1 (drives 610 and 630 via `gx.sh`) |
| `e10-check.py` | K direct `POST /api/v1/audio/transcription-jobs/stream/session` calls, 1 s apart, records status, Retry-After and refusal body fields. Only run while the cap is full (a 201 opens a real session and counts as an AC-5 FAIL) | `usage: e10-check.py <out.jsonl> <tag> [K=3]`; env `HOPE_API_KEY` (from `/root/lab-secrets/loadgen.env`), `AGENT` (`lab-realtime-transcription-vllm`) | lab-load (630), started by the chain as unit `e10chk` after `sleep 40` |
| `e10-setting.py` | Read or write one SYSTEM registry setting via `GET/PUT admin/settings/registry/:key` (If-Match from the GET). Logs in as the bootstrap super admin from `/root/lab-secrets/values.env` (path only; no value here) via the api Traefik VIP 10.10.1.65, Host `api.hope.invalid` | `usage: e10-setting.py <key> [value]` (no value: print effective value and version) | lab-srv-1 (VM 610). Shared helper: also used by the E-9 STT chain (`w7/e9stt/`) and by hand |

## How to run
1. Push `e10-chain.sh` to pve-node1 `/root/`, `e10-check.py` to 630 and `e10-setting.py` to 610 (`/root/push.sh <VMID> <dest> < file`, one at a time). The chain records their sha256 in `setup.txt`.
2. Gate: `local-lvm` < 86.5 % (`LVM_ONLY=1 /root/quiet.sh` runs per run; the 88 % guard refused the tenant run's first start, see D-2).
3. Start on pve-node1: `/root/e10-chain.sh base cap tenant`. The result doc's procedure records `/root/e10-chain.sh base cap tenant` at 16:31Z and the tenant run separately from 17:27Z.
4. Wait for `e10-<run> done` / `E10-DONE` in `/root/e10-changes.log`.
5. Pull `/root/e4/e10-<run>/` (and `/root/e4/e10-<run>` probe results from lab-load `/opt/loadgen/results/e4-e10-<run>/`) to a dev machine, gitleaks, add to the raw dir.
- Approvals: not recorded per step in the result doc; LAB-DRIFT.log has no E-10-specific entry (only the E-9 STT entry that mentions `e10-setting.py`).

## Outputs and where results land
- pve-node1: `/root/e10-changes.log`, `/root/e4/e10-<run>/{setup.txt,check.jsonl,probe.json.gz,gateway-capacity-lines.txt,stt-admission-lines.txt}`; lab-load: `/root/e10-<run>-check.jsonl`, `/root/e10-<run>-check.out`, `/opt/loadgen/results/e4-e10-<run>/probe.json`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-10-over-capacity.md`; raw `.../results/E-10-raw/{base,cap,tenant}/{probe.json.gz,probe.log,run.tgz}` (and `e10-changes.log` as named in the doc).

## Cleanup and restore
- The chain ends with `setcap 0 0` (both caps back to 0) and logs `E10-DONE`.
- In the recorded run the chain was stopped after `e10-cap done` (16:44:39Z) and the fleet cap was reset to 0 by hand (`e10-setting.py stt.capacity.maxStreams 0`, version 3) to hold for the GitLab pipeline.
- Each cap change restarts hope-stt; it stays pinned to lab-cpu-2/3.
- Lab prune plus `fstrim` of `/` and `/data` on 620-623 after each run (lab-wide rule).

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| base | 2026-11-23 | PASS (baseline) | 10/10 admitted, 15 012 = 15 012 frames, lag p50/p90 160 / 1 006 ms |
| cap | 2026-11-23 (16:31Z start, done 16:44:39Z) | PASS | 10 admitted, 2 refused; 3 x 429, scope fleet, used 10 limit 10; lag 157 / 766 ms |
| tenant | 2026-11-23 (from 17:27Z; first start refused by the 88 % guard) | PASS | 6 admitted, 2 refused; 3 x 429, scope tenant, used 6 limit 6; lag 104 / 630 ms |

## Known script bugs and deviations
- D-1: the chain's read-back in `setcap()` printed `capacity_max_streams 0` in both STT pods after the cap was set to 10: a fresh `kubectl exec` Python `get_settings()` does not run the control-plane pull. STT did apply and enforce 10 (`stt.control_plane.applied` at 16:39:57Z). Affected cap and tenant runs. Not fixed (the doc says read the applied line or STT's effective-config endpoint; the script header describes the applied-line grep).
- D-2: tenant run first start refused by the 88 % guard (local-lvm 88.01 %); a routine prune of unused images plus fstrim on the lab nodes brought it to 87.44 %. The run may have overlapped GitLab pipeline 1773 Trivy scans.
- D-3: different N per run (tenant N=6 admitted vs 10 for base/cap): lag not directly comparable. Single repetition.
- D-4: vox-node never retries a create (no idempotency key), so refused probe sessions are errors, not retried.
- D-5: the second PUT of an unchanged 0 answers 400 "No changes to write to" (expected, not a bug).
