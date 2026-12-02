# W9 — STT retained memory after load (60 min idle tail)

## Summary
- Tests whether an STT pod's working set returns to baseline after 3 real-ASR loads (closes W8 F-W8-6).
- Verdict: memory is retained, not leaked. The pod that stayed up went 345 MB -> 2.47 GB at the first load, plateaued, then held 2 229 MB (anon 1 765 MB) flat for the 60 min tail. Side finding: the other STT pod was restarted 3 times on lab-cpu-4 (node problem exposed by the liveness probe).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/W9-stt-retained-memory.md`.

## What it tests and the pass bars
- Question (W8 F-W8-6 / `W9-stt-retained-memory.md` §1): does the STT working set return to baseline after load? Pass bar: "W9 working set back near baseline" (W8-acceptance §5.2). Result: not back; flat at about 6.5 x baseline.
- Shape: 600 s idle baseline, then 3 x (48 real-ASR sessions x 300 s, no fault, `e4-run.sh` kills = 0), then 3600 s idle tail. STT is never restarted by the chain (HPA hope-stt 2/2 pinned, `restartCount` and pod uid sampled).
- Engine check (added after W9, orchestrator 2026-11-25): every lab run uses the real engine; `realasr-wrap.sh` requires vLLM `request_success_total` to rise.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `w9-chain.sh` | The chain: `LVM_ONLY=1 quiet.sh` gate; saves hope-stt deploy to `/root/w9-deploy.saved.json`; removes `STT_SYNTHETIC_ASR` (one rollout); starts the sampler as `systemd-run --unit=w9samp`; 600 s baseline; 3 loads via `e4-run.sh w9-L$i force 48 300 0 90 120` (`KILL_TARGET=redis AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-e9.mjs HOLD=30`), 60 s apart; 3600 s idle tail; stops sampler, gzips the TSV. EXIT trap re-adds `STT_SYNTHETIC_ASR` | no args. Output dir `/root/e4/w9` (`chain.log`, `load<i>.out`). Calls `/root/quiet.sh`, `/root/gx.sh`, `/root/e4-run.sh` (`w7/e4/e4-run.sh`), `/root/w9-memsamp.sh` | pve-node1 (systemd unit); kubectl steps through `gx.sh` on VM 610 |
| `w9-memsamp.sh` | STT memory sampler: every 30 s per hope-stt pod, cgroup v2 `memory.current` and `memory.stat` (anon, file, active/inactive, kernel, slab), PID 1 `VmRSS/RssAnon/RssFile/VmHWM/Threads`, `restartCount`, pod uid; one TSV row per pod per sample | `usage: w9-memsamp.sh <out.tsv> <seconds>` (chain passes `/root/w9-mem.tsv`, 5340 s) | lab-srv-1 (VM 610) |
| `realasr-wrap.sh` | Wrapper added after W9: saves hope-stt, removes `STT_SYNTHETIC_ASR`, runs a command, restores the env on EXIT, and records vLLM request counts before/after (`ENGINE-CHECK PASS` only if > 0). Used by later experiments too (E-8 r4, E-9g, E-11 ...) | `usage: realasr-wrap.sh <tag> <command...>`; log `/root/realasr-<tag>.log`, saved deploy `/root/realasr-<tag>-deploy.saved.json`; calls `gx.sh`, `hope-prom.py` | pve-node1 |
| `silo-w9-rm.sh` | Deletes the W9 run's session recordings from SILO: matches the session ids in `/root/w9-session-ids.txt` against `hope-recordings-arcaai/2026/11/25/streams/` and `mc rm`s them | no args; reads `/root/w9-session-ids.txt`; uses the SILO root credentials from the pod env (never printed) | lab-srv-1 (VM 610), kubectl exec into `hope-silo-0` |
| `silo-e8r4-rm.sh` | Same cleanup for the E-8 r4 run (`/root/e8r4-session-ids.txt`); lives here with the W9 cleanup | same as above | lab-srv-1 (VM 610) |

Shared helpers: `w7/e4/e4-run.sh`, `w7/quiet.sh`, `w7/hope-prom.py`, `bootstrap/pve/gx.sh`; probe `e4-probe-e9.mjs` from `w7/e4-probe/`.

## How to run
1. Push `w9-chain.sh` and `e4-run.sh` to pve-node1 `/root`, `w9-memsamp.sh` to `/root` on VM 610 (`push.sh`). Approval: none recorded.
2. Gate: `pvesm status`, `local-lvm` < 86.5 %; the chain itself runs `LVM_ONLY=1 quiet.sh` (stop >= 88 %).
3. Start: `systemd-run --unit w9 /root/w9-chain.sh` on pve-node1. Real ASR is the default; the chain removes the synthetic env itself (approval: lab session, recorded in LAB-DRIFT 2026-11-25T09:06Z).
4. Wait about 100 min (09:06:04 to 10:38:17 UTC, then 10:40:41 restore).
5. Pull `/root/w9-mem.tsv`, `/root/e4/w9/chain.log`, `/root/e4/w9-L1..3/`; analyse per phase (`w9an.py` / `w9an.txt` are in the hope-v2 raw dir, not in this folder).
6. Remove the run's SILO recordings only with the owner's word: `silo-w9-rm.sh`.

## Outputs and where results land
- Host: `/root/w9-mem.tsv` (356 rows) and `.gz`, `/root/e4/w9/chain.log`, `/root/e4/w9-L<i>/` (events, probe, verify), `/root/w9-deploy.saved.json`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/W9-stt-retained-memory.md`; raw `results/W9-raw/` (`w9-mem.tsv`, `w9an.txt`, `w9an.py`, `lab-cpu-4-timeline.txt`, `loads-client.txt`, `stt-6ldbp-restart-lines.tsv.gz`, copies of `w9-chain.sh`, `w9-memsamp.sh`).

## Cleanup and restore
- EXIT trap of `w9-chain.sh` re-adds `STT_SYNTHETIC_ASR` from the saved deploy (second rollout, verified 10:40:41Z: env present, 2 new pods on lab-cpu-1/3). HPA hope-stt stays 2/2.
- SILO recordings (3 x 48 sessions) stayed until the owner decided; deleted 2026-11-25T10:59:45Z with the owner's "Yes, delete them" (144 session dirs, 1 944 objects, 3 435.7 MiB) via `silo-w9-rm.sh`. E-8 r4 recordings removed 11:02:44Z (26 dirs, 331 objects, 492.6 MiB) via `silo-e8r4-rm.sh`; approval: owner in the L-LAB session.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| aborted start (synthetic engine) | 2026-11-25 09:02:45 | stopped | stopped after 90 s, before any load: E-7 CPU had shown the lab default is synthetic |
| W9 | 2026-11-25 09:06-10:41 | retained plateau, not a leak | baseline 345 MB, load peaks 2.43-2.47 GB, tail 2 229 MB flat 58 min; pod 6ldbp restarted 3 times (lab-cpu-4) |

## Known script bugs and deviations
- D-1: only one pod's tail is the measurement; the other pod's restarts reset its memory (caveat in the result doc). Not fixed.
- D-2: liveness as the restart trigger is inferred (events had aged out). Not fixed.
- D-3: with trimming at the default 30 s, the verifier's `acked_missing` (148-161 k per load) is trimming, not loss.
- D-4: no script bug recorded for the chain; `realasr-wrap.sh` was written afterwards (orchestrator, 2026-11-25) to generalise its synthetic-env removal/restore and to add the engine proof.
- D-5: `silo-*-rm.sh` hard-code the date path `2026/11/25`.
