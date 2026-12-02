# E-1 — Per-hop latency with real ASR on the vLLM pool, two GPUs (AC-11)

## Summary
- Tests per-hop latency and capacity of realtime STT on the real engine (Whisper large-v3-turbo via vLLM, one instance per GPU on lab-gpu-1/2, RTX 2000 Ada 16 GB) at 16-130 streams, then STT x2 (E-1b) and a raised vLLM connection cap (E-1c).
- Verdict: capacity about 64 concurrent streams with STT x1 (0 sessions lost; EOU→final p50 1.7 s / p95 2.7 s at 64); the two GPUs top out at about 21 requests/s whatever the cap; vLLM load split within 4 %.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-1-real-asr-vllm.md`.
- `e1-failover.sh` (vLLM pod/GPU-node failover) was written here but its runs are reported in the E-7 doc (see `../e7/`).

## What it tests and the pass bars
- AC-11: per-hop latency table at N = 16, 32, 64, 100, 130 streams (180 s of audio each, 450 ms stagger): driver EOU→final and end-of-audio→last-final p50/p95, gateway commit, XADD, STT ingest lag, STT decode, vLLM e2e by pod, vLLM request counts and running/waiting, KV cache, tokens/s, GPU util, STT CPU, truncation flags, etcd WAL fsync p99.
- OD-W7-23 target: load split between the two vLLM pods within ±20 % (measured within 4 %).
- No numeric pass line for latency is stated in the result doc; the knee is where EOU→final jumps (64 → 100 streams: p95 2.7 s → 43.7 s).
- E-1b/E-1c answer whether STT x2 or `maxConcurrent` 32→64 moves the ceiling.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e1-run.sh` | One run: HPA pin 1/1, state check (STT 1/1 real engine `synthetic-env-count 0`, LM Studio 0, vLLM x2), `quiet.sh` gate, `kubectl top` sampler every 15 s, driver `stt-concurrency.mjs --audio-dir speech` on lab-load, Prometheus per-hop queries via `/root/hope-prom.py`, STT truncation count, etcd control, `pvesm status`, `resources-export.sh` | `usage: e1-run.sh <run> <n> [duration-s=180] [stagger-ms=450]`; env `E1_CLEAN` (default 0; 1 runs `/root/e4clean.sh`, needs the owner's word); agent `lab-realtime-transcription-vllm`; `HOPE_API_URL=http://api.hope.invalid`; `/root/lab-secrets/loadgen.env` on lab-load (path only). Calls `/root/gx.sh`, `quiet.sh`, `hope-prom.py`, `etcd-control.sh`, `resources-export.sh` | pve-node1 (drives 610, 611, 630) |
| `e1chain.sh` | The E-1 sweep: `e1-run.sh e1-n$n $n 180 450` for 16 32 64 100 130, 30 s apart, then HPA `hope-api` back to 1-3, prints CHAIN-DONE | none; installed as `/root/e1chain.sh` | pve-node1 |
| `e1b-chain.sh` | E-1b/E-1c chain: STT x2 (HPA 2/2) and wait for `{stt:admission}:addrs` = 2; per N waits for Redis < 200 MB, re-applies `latency-monitor-threshold 10`, samples worker-hash spread + addrs every 5 s, runs `e1-run.sh` with `E1_CLEAN=0`, saves STT logs and counts (punctuation fallback, stood_down, Cadence load, Redis errors) and `LATENCY LATEST` | `usage: e1b-chain.sh [N...]` (default 64 100 130); env `PREFIX` (default `e1b`; E-1c used `e1c-c64`) | pve-node1 |
| `e1-summary.py` | Builds the per-hop table (AC-11) from run directories | `usage: e1-summary.py <dir> <run> [...]` | dev machine or pve-node1 |
| `e1-model.sh` | Creates the lab-only vLLM ASR model row `lab-whisper-large-v3-turbo-vllm` (public openai/whisper-large-v3-turbo @ 41f01f3f, from the HF cache on the virtiofs `lab-hf` share), patches serving facts and checksum, pins it on pool `asr` via `/admin/model-residency/vllm/load` | `usage: e1-model.sh [create\|unload]`; reads `/root/lab-secrets/values.env` (bootstrap admin; secret path only); port-forwards `svc/hope-api` on 18871 | lab-srv-1 (610) |
| `e1-agent.sh` | Copies agent `realtime-transcription-vllm` (Global) into ArcaAI as `lab-realtime-transcription-vllm` on the lab model, validate + publish; `english` branches a version with decoding `languageMode en`, `codeSwitching false` | `usage: e1-agent.sh [create\|show\|english]`; port-forward 18873; same secret file | lab-srv-1 (610) |
| `vllm-cap.sh` | E-1c: sets the lab SYSTEM vLLM connection `maxConcurrent` (`core."AiProviderConnection"` id `87000000-0000-0000-0000-0000000000c5`) and gates on STT serving it (1-session probes `e4-probe-edc.mjs` via `e4-run.sh`, waits for `stt.vllm.model_bound` `max_concurrent` = cap) | `usage: vllm-cap.sh <cap> <log-file>`; prints CAP-GATE-OK / CAP-GATE-FAIL | pve-node1 |
| `e1-failover.sh` | vLLM failover under steady real-ASR load (OD-W7-23, reported in E-7): kills one vLLM pod or stops a GPU VM at load-start+KILL_AT, watcher on lab-srv-2 every 5 s, per-pod request counts in three windows | `usage: e1-failover.sh <run> <n> [duration-s=300] [kill-at-s=90]`; env `MODE` pod\|vm, `TARGET` gpu0, `VMID` 624, `DOWN_S` 60, `E1_CLEAN` | pve-node1 |

Shared helpers called: `bootstrap/pve/gx.sh` + `push.sh` (as `/root/gx.sh`, `/root/push.sh`), `w7/quiet.sh`, `w7/hope-prom.py`, `w7/etcd-control.sh`, `w7/resources-export.sh`, `w7/make-speech-audio.py` (TTS speech for `/opt/loadgen/speech`), `/root/e4clean.sh` (not in repo), `/root/e4-run.sh` (`../e4/e4-run.sh`).

## How to run
1. One-time on lab-srv-1: `e1-model.sh create` (owner OD-W7-16a, 2026-11-21), `e1-agent.sh create` then `e1-agent.sh english` (agent v2). Approval: the owner's decision OD-W7-16a; per-step words not recorded.
2. Speech audio on lab-load: make with `w7/make-speech-audio.py` (8 files, ~79 s each) into `/opt/loadgen/speech`.
3. Gate: `local-lvm` below 86.5 %; `quiet.sh` (VM 411 CPU < 150 % and disk writes < 20 MB/s, three checks in a row) runs inside `e1-run.sh`.
4. Validation run `e1val` (4 streams), then `/root/e1chain.sh` (N = 16 32 64 100 130). Each `e1-run.sh` runs `resources-export.sh` after its window.
5. Repeat n64 with SILO working: `e1-n64-silo` (after the owner-approved SILO cleanup, caveat #65).
6. E-1b: `/root/e1b-chain.sh 64 100 130` (2026-11-22; no Redis key deletion, owner rule 2026-11-22).
7. E-1c: `/root/vllm-cap.sh 64 <log>` then `PREFIX=e1c-c64 /root/e1b-chain.sh 100 130` (as `systemd-run --unit=e1c`, orchestrator-approved experiment-only DB change), then `/root/vllm-cap.sh 32 <log>` to revert.
8. Pull `/root/e1/<run>/` to a dev machine, gitleaks, store under `E-1-raw/`.

## Outputs and where results land
- Host: pve-node1 `/root/e1/<run>/{events.log,driver.txt,report.json,prom.txt,cpu.txt,etcd.txt,local-lvm.txt,resources/}` (E-1b/c add `addrs-spread.txt`, `latency-latest.txt`); lab-load `/opt/loadgen/results/e1-<run>/`; lab-srv-1 `/root/w8-logs/e1b-n*/`, `/root/w8-logs/e1c-c64-n*/` (STT logs).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-1-real-asr-vllm.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-1-raw/` (`e1val`, `e1-n16`…`e1-n130`, `e1-n64-silo`, `e1b-b1756/`, `e1c-b1756/`).

## Cleanup and restore
- No traps. After the sweep: `hope-api` HPA back to 1-3 (`e1chain.sh` does it); STT stays on the real engine and vLLM x2 stays up for the failover test; before synthetic-engine experiments STT goes back to synthetic (`stt-synthetic.yaml`).
- E-1c: `vllm-cap.sh 32` restored cap 32 at 12:14:36 UTC (row `_version` 3), confirmed served by STT at 12:16:04.
- Model row revert: `e1-model.sh unload`, then DELETE the row. Agent revert: deprecate + archive the slug in ArcaAI.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| e1val | 2026-11-21 | PASS | 4 streams validation |
| e1-n16 | 2026-11-21 | PASS | EOU→final p50/p95 265 / 668 ms |
| e1-n32 | 2026-11-21 | PASS | 1005 / 2094 ms |
| e1-n64 | 2026-11-21 | PASS | 1738 / 2726 ms; the knee, 0 lost |
| e1-n100 | 2026-11-21 | past knee | 17 213 / 43 663 ms, 0 lost |
| e1-n130 | 2026-11-21 | past knee | 51 959 / 92 502 ms, 0 lost |
| e1-n64-silo | 2026-11-21/22 (not recorded) | PASS | repeat with SILO uploads working: 1739 / 2722 ms, same as n64 |
| e1b-n64 | 2026-11-22 10:21:37 | PASS | STT x2: 1751 / 2833 ms |
| e1b-n100 | 2026-11-22 10:27:56 | improved | STT x2: 7101 / 23 865 ms; vLLM requests flat |
| e1b-n130 | 2026-11-22 10:35:41 | improved | STT x2: 35 257 / 75 557 ms; 43 tail_wait_timeouts, Valkey 438/512 MB |
| e1c-c64-n100 | 2026-11-22 11:02:00 | finding | cap 64: 5.3 / 17.7 s; 21.2 req/s (GPU-bound) |
| e1c-c64-n130 | 2026-11-22 11:09:12 | finding | cap 64: 29.8 / 63.4 s; 21.3 req/s; 5 tail timeouts |

## Known script bugs and deviations
- D-1: the whole E-1 sweep ran with SILO full since 08:33 UTC (STT recording uploads failing, "non-fatal"); `e1-n64-silo` re-checked n64 with uploads working: no difference (all sweep runs).
- D-2: agent v1 copied the ML/EN code-switch settings, which made the English base model run away to the token cap; fixed by agent v2 (`e1-agent.sh english`).
- D-3: `E1_CLEAN` deletion of Redis keys was disabled by default after the owner rule of 2026-11-22 (deleting stored data needs the owner's per-item word); E-1b/c wait for Redis < 200 MB instead. The E-1 sweep itself cleaned Redis with `e4clean` before each run (result doc §3).
- D-4: resources of VM 200 NOT CAPTURED in every run (stopped, GPUs lent to lab-gpu-1/2).
- D-5: E-1b measured the configured fleet-wide cap (`effective_cap = max_concurrent // live STT workers`), not per-GPU capacity; E-1c raised it.
- D-6: `e1-failover.sh`'s `recovery_s` printed for the VM case was wrong (6 s) and was corrected in the later script (caveat #67; see the E-7 doc).
- Caveat: speech is TTS-made English; the driver does not log each final (the #53 check is indirect).
