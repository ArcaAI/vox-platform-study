# e4-probe — resume-aware realtime STT probe, verifier and bundle builder (E-4 and later)

## Summary
- Not an experiment: the load client and verifier that E-4 introduced (2026-11-21) and that E-6, E-9, E-11, E-12, E-13, E-18, E-19, W8 acceptance and others reuse through `../e4/e4-run.sh`. Origin: E-4 (Redis kill with live sessions).
- `probe.ts` drives N realtime STT sessions through the vox-node SDK with automatic resume and the replay ring ON and records what each client was told; `verify.py` compares acked frames with the seqs in Redis (AC-3); `build.sh` bundles a probe for lab-load; `consult-playback.ts` is the E-11 consultation-bound playback driver.
- Verdict: n/a (tooling). Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-4-redis-kill-profile-s.md` and the per-experiment docs (E-6, E-9, E-11, …).

## What it tests and the pass bars
- `verify.py` AC-3/AC-4 number: `acked_missing` must be 0. It also reports `duplicates`, `gaps`, `sent_missing` (seqs 1..framesSent absent from Redis), `first_seq`/`last_seq`, short sessions.
- Needs STT trimming off for the run (`stt.streaming.audioTrimIntervalS=0`), else consumed entries are gone by design.
- Pass bars belong to the experiments that use it (see their README/result doc).

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `probe.ts` | The probe. Taps the WebSocket for `audio_ack`, `ready`, closes (code, reason), local closes, pings/pongs, raw transcript seqs; records per session frames sent/queued, maxAck, resumes, closes, errors, 1 s unacked samples (r13), `replayLost` (r9). Writes `<out>/probe.json` | env `HOPE_API_URL`, `HOPE_API_KEY`, `HOPE_STT_AGENT_SLUG`; args `--n` (50) `--duration-s` (240) `--out` `--audio <wav>` `--stagger-ms` (100) `--hold-s` (0) `--client naive\|gated` (naive) `--max-resume` (30) `--resume-delay-ms` (500) `--log-finals` | lab-load (630), as the bundled `.mjs` under `/opt/loadgen`, node `/opt/node/bin/node` |
| `build.sh` | Bundles a probe or the consult driver with esbuild | `usage: build.sh <hope-v2 checkout> <out.mjs> [git-ref] [entry.ts, default probe.ts]`. Without a ref: vox-node from the checkout's built `dist`; with a ref: vox-node and `@arcaai/types` SOURCE at that commit via `git archive`, `__VOX_NODE_VERSION__` defined, `@opentelemetry/api` external | dev machine (needs `node_modules/.bin/esbuild` in the checkout) |
| `verify.py` | AC-3 verifier: `XRANGE stt:{sid}:audio - +` per session via `kubectl exec <redis-pod>` and compare with `probe.json`; prints JSON to stdout, `TOTAL {...}` to stderr | `usage: verify.py <probe.json> [redis-pod=hope-redis-0]`; `KUBECONFIG` defaults to `/etc/rancher/k3s/k3s.yaml`. Installed as `/root/e4-verify.py` and called by `e4-run.sh` | lab-srv-1 (610), via push + gx.sh |
| `consult-playback.ts` | E-11 driver: one consultation-bound realtime session, then the recording played back through the API (open consultation, stream session, start, socket, stop, GET recording, download every part, header check, sha256) | env `HOPE_API_URL`, `HOPE_API_KEY` or `HOPE_BEARER`, `CLINICIAN_USER_ID`, `PATIENT_ID`, `HOPE_STT_AGENT_SLUG`, `DEPARTMENT_ID`; args `--audio --duration-s (60) --out`; writes `<out>/playback.json` | lab-load (630), bundled as `consult-playback.mjs` |
| `run-consult-playback.sh` | Wrapper for E-11: logs in as the lab test clinician (credentials from `/root/lab-secrets/e11-clinician.env`, 0600, never printed), exports the bearer, runs `consult-playback.mjs` | `usage: run-consult-playback.sh <out-dir> [duration-s=60] [agent-slug=lab-realtime-transcription-vllm]`; `HOPE_API_URL` default `http://api.hope.invalid`; fixed `PATIENT_ID=e11-lab-patient-001`, `DEPARTMENT_ID=70000000-0000-0000-0001-000000000001` | lab-load (630) |

## How to run
1. Build on a dev machine: `./build.sh <hope-v2 checkout> e4-probe-<name>.mjs [git-ref]` (E-4 W2d: `build.sh <checkout> e4-probe-w2d.mjs bdc8e55d7`).
2. Install the bundle on lab-load as `/opt/loadgen/e4-probe-<name>.mjs` (via `/root/push.sh 630`; approval per bundle: the owner's word in the lab session, see Runs).
3. Run through `../e4/e4-run.sh` (`PROBE=e4-probe-<name>.mjs PROBE_ARGS="…"`), which starts the probe as a transient systemd unit `e4probe-<run>` and calls `verify.py`. Standalone: `node e4-probe-<name>.mjs --n 30 --duration-s 300 --hold-s 300 --audio speech/speech-0.wav --out /opt/loadgen/results/<run>` with the env above.
4. E-11 playback: `build.sh <checkout> consult-playback.mjs <ref> consult-playback.ts`, then `run-consult-playback.sh <out-dir>`.

## Outputs and where results land
- lab-load `/opt/loadgen/results/<run>/probe.json` (and `.log`); verifier output in `/root/e4/<run>/verify.json` on pve-node1 (`e4-run.sh`).
- Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-4-redis-kill-profile-s.md` and the docs of the experiments that used it; raw under each `E-<n>-raw/`.

## Cleanup and restore
- `verify.py` and the probe change nothing in the cluster. Probe sessions leave closed audio streams in Redis for their TTL (about 1 h, ~290 MB per 50×200 s run with trimming off): UNLINK them between runs (done per run by the experiment chains).
- Bundles stay on lab-load in `/opt/loadgen`.

## Runs
Bundles installed on lab-load (from the result docs and `LAB-DRIFT.log`):
| bundle | date (UTC) | verdict | note |
|---|---|---|---|
| `e4-probe.mjs` | 2026-11-21 | in use | vox-node @ 5138a9af8 ("old SDK"), used by E-4 original and old-x1/old-x5 |
| `e4-probe-w2d.mjs` | 2026-11-21/22 | in use | vox-node @ bdc8e55d7; `--log-finals`; first deployed `e4-run.sh` ignored `PROBE`, so the 2026-11-21 "W2d SDK" runs used the old SDK (E-4 D-1) |
| `e4-probe-e9.mjs` | before 2026-11-26 | in use | its `--log-all` source was never committed (LAB-DRIFT 2026-11-26) |
| `e4-probe-r4.mjs` | 2026-11-26 13:53 | in use | probe.ts 73a8471 + vox-node 5.2.0 source @ 603010dd9 (`joinHeldToRing`); sha256 f8cd5ba3664c7cf1…; smoke 2×10 s 126/126 acked |
| `e4-probe-r8.mjs` | 2026-11-28 04:55 | in use | build.sh @ de10cd693 + pings/pongs; sha256 4829aa6335acc012…, 738 620 B |
| `e4-probe-r9.mjs` | 2026-11-28 07:31 | in use | build.sh @ ee3e3aa76 + probe.ts 52bdc40 (close reasons, `replayLost`); sha256 e5d84814e0adde40…, 742 866 B |
| `e4-probe-r13.mjs` | 2026-11-29 ~00:2x | in use | vox-node source ae9ddd5fd, ring 3 840 000 B, 1 s unacked samples; sha256 f4b0c39694d6…; pre-check 126/126 acked |
Other bundle names appear in result docs (`e4-probe-e1/e2/e4/e6/e7/edc`, `-e7-nofetchtap`): build commits not recorded here.

## Known script bugs and deviations
- D-1: `probe.ts` defaults to `naive` client, which can send frames before the SDK's resume handshake (E-4 finding §6.1; fixed in the SDK later). `gated` is a test device.
- D-2: 1013 close reason strings are empty in the probe record before r9; gateway shed reasons come from saved gateway logs.
- D-3: the old SDK probe has no finals log; duplicate finals are measured with `--log-finals` only.
- D-4: the e9 bundle's `--log-all` source was never committed (r4 and later run without it).
- D-5: `verify.py` reads the stream through `kubectl exec` per session (up to 180 s each); it fails if the guest agent is busy (E-4 w2d-sdk-kill9x1).
