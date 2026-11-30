# E-17 — queue fault tolerance (BullMQ Q + batch STT on Temporal T), Profile S lab

## Summary
- Tests that BullMQ jobs survive pod loss, scaling and a Valkey kill (Q), and that the batch-STT Temporal worker survives crashes, a Temporal restart and scales on backlog (T), with 0 lost and 0 duplicated side effects.
- Verdict: Q PASS 4 of 4 faults (15 296 writes, 1 audit row each); T0/T1/T3 PASS on sha-6dee185f; T2-R backlog scaling through Prometheus PASS, 413 and punctuation fixes PASS, partial chunk resume NOT CAUGHT; T2-R2 re-check of the heartbeat and upload-spool fixes PASS; V Valkey-kill 503 re-check PASS.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-17-queue-fault-tolerance.md` (plan: `E-17-plan.md`).

## What it tests and the pass bars
- **Q (BullMQ, plan §Q):** Q1 worker killed mid-job: every request has exactly 1 audit row, stalled jobs reclaimed within about 30-60 s, nothing in `failed`. Q2 export killed mid-job: reclaimed and completes with 1 archive, or fails explicitly with the row marked failed; never a silently stuck row or 2 archives. Q3 Valkey restart (Profile S stand-in for a primary kill): queues recover; jobs before the kill completed or explicitly failed (AOF everysec, last <= 1 s can be lost, counted, not a FAIL); no duplicate audit rows. Q4 hope-api 2 -> 3 -> 2 under load: 0 failed, 0 duplicates; drain time recorded.
- **T (batch STT on Temporal, plan §T):** T1 worker killed mid-activity: retry on the peer after the 60 s heartbeat timeout, resume from `chunk_offset`, 1 transcript per job, no duplicate segments, COMPLETED. T2 KEDA scale on backlog: replicas follow backlog, linear drain at max replicas, scale-in cuts no activity. T3 Temporal server restart: workflows continue, 0 lost, 0 duplicates.
- **T2-R bars:** M Prometheus <= 1 off `temporal task-queue describe` once settled; P every 52.2-min job COMPLETED with no 413, punctuation marks > 0, no "session spec requests punctuation but no model is available"; S ScaledObject `Ready=True`, HPA metric follows Prometheus, replicas 1 -> 3 within ~150 s of a backlog > 4, drain ~3x, scale-in cuts no activity; R attempt 2 starts at `chunk_offset` k > 0 and `inferenceS` below the control's, 1 transcript, same sha.
- **T2-R2 bars:** U1 201, SILO raw object sha256 = the WAV's, spool empty, job COMPLETES; U5 5 x 201, api restarts 0 / no OOMKilled, peak `anon` well below 2 GiB, 5 byte-identical SILO objects, spool empty within 5 s, all 5 COMPLETED in 1 attempt with heartbeats <= 10 s apart (<= 12 s allowed by sampling); P2 31.3-min result ~133 kB COMPLETES; X size / duration / undecidable refusals return 400, no new row, spool empty.

## Files
All files go to lab-srv-1 `/root/e17/` (`/root/push.sh 610 <dest> < file`) except `e17q-chain.sh`, which runs on pve-node1 as `/root/e17q-chain.sh`. Shared helpers called (not in this folder): `/root/gx.sh`, `/root/push.sh`, `/root/quiet.sh` (disk gate, `LVM_ONLY=1`), `/root/e10-setting.py` (= `w7/e10/e10-setting.py`, writes SYSTEM settings), `/root/hope-prom.py`. Login secrets are read from `/root/lab-secrets/values.env` (names only); API at VIP 10.10.1.65, Host `api.hope.invalid`, tenant Global `50000000-0000-0000-0000-000000000001`.

### Q (BullMQ)
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e17q-chain.sh` | Q chain: saves and pins hope-api HPA 2/2, checkpoint-worker 1 -> 2, starts sampler, runs Q1/Q4/Q2/Q3 each with a driver, kills (force-delete pod, HPA 2->3->2, force-delete checkpoint worker(s), `pkill -9 -x valkey-server` on its node), audits, collects, restores | env `RUN` (default e17q), `ONLY` (default `Q1 Q4 Q2 Q3`), `SYNC=1` (wait for an AuditLog burst before the kill: Q1r/Q3r), `KILL_ALL_CKW=1` (Q2b); output `/root/e4/$RUN/`; log `/root/e17-changes.log`; calls `gx.sh`, `quiet.sh` | pve-node1 (drives 610 and the Valkey node VM) |
| `e17-driver.py` | load: 4 workers loop POST then DELETE `admin/consultation-context-schemas`; records status, code, `Retry-After` (`ra`) | `<out.jsonl> <tag> <workers> <seconds> [sleep_s=0.25]`; stops when `/tmp/e17-stop` exists | lab-srv-1 |
| `e17-audit.py` | ground truth: count `core."AuditLog"` rows per 2xx op (exactly 1 expected; 0 = lost, 2+ = duplicate) | `<driver.jsonl> <report.txt>`; kubectl exec into `hope-postgres-0` | lab-srv-1 |
| `e17-qsample.sh` | 3 s sampler of BullMQ queue counts (AuditLog, SysEvent, WebhookDelivery, TenantCheckpointExport), id counter, pods | `<out> <seconds>`; read-only | lab-srv-1 |
| `e17-ckpt.py` | Q2 helper: create a tenant checkpoint (`includesMedia:false`) or get one | `create <label> \| get <id>` | lab-srv-1 |
| `q3v.py` | tally of status / code / Retry-After in a driver jsonl and the error window (run V) | `<q3.jsonl>` | lab-srv-1 |
| `e17clean.py` | Q test-data cleanup through the API: soft-delete 4 `e17_q4_*` schema rows, delete 2 READY e17 checkpoints, cancel 2 QUEUED e17 batch jobs | none | lab-srv-1 |
| `e17clean2.py` | follow-up: DELETE the 4 `e17_q4_*` schema ids (hard-coded) | none | lab-srv-1 |
| `rec-rm.sh` | `mc rm --recursive` of `hope-recordings-arcaai/2026/11/24/` and `/25/` in `hope-silo-0` (E-9 test data cleanup, owner's word) | none | lab-srv-1 |

### T and T-R (batch STT on Temporal, sha-6dee185f)
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e17t-vault.sh` | lab Vault: AppRole + policy `hope-stt` (transit `hope-temporal` only), canary + negative check, k8s Secret `hope-stt-vault-approle`, copy under `/root/lab-secrets/` | none; prints status only, never a token | lab-srv-1 |
| `e17t-worker.sh` | creates lab-only Deployment `hope-stt-batch-temporal` (`python -m stt.temporal_batch_worker`, no GPU, lab-cpu-1..4) derived from hope-stt-worker | `<replicas> \| delete` | lab-srv-1 |
| `e17t-setimage-6dee185f.sh` | pins api (4628b4f8), stt-ml-runtime (0839e265), stt-worker (0674b17b) by `kubectl set image` for the T re-run | none | lab-srv-1 |
| `e17t-submit.py` | T driver: submit batch jobs (multipart `POST audio/transcription-jobs/transcribe`, Idempotency-Key) and poll | `submit <out.jsonl> <n> <interval_s> <agentSlug> <wav> \| poll <out.jsonl> <timeout_s>` | lab-srv-1 |
| `e17t-t0.sh` | T0: 1 worker, engine temporal, one 626 s job; trap restores engine dramatiq | calls `/root/e10-setting.py`, `/root/hope-prom.py` | lab-srv-1 |
| `e17t-t1.sh` | T1: 2 workers, N x 20.9-min jobs, kill the worker with most jobs (force, graceful) or none | `<run> force\|graceful\|none [n=4]`; env `WAV`, `KD` (kill delay s after the n-th `stt.batch.started`, default 4); trap restores engine | lab-srv-1 |
| `e17t-t2.sh` | T2: KEDA `temporal` scaler run (concurrency 1, 5 x 20.9-min jobs, 330 s scale-in watch) | env `RUN` (t2, t2r, t2n); applies `e17t-keda.yaml` and, in t2r/t2n, `e17t-keda-rbac.yaml`; trap deletes them, restores concurrency 4 and engine | lab-srv-1 |
| `e17t-t2s.sh` | T2s diagnostic: same load without KEDA, samples `temporal task-queue describe` about every second | none | lab-srv-1 |
| `e17t-t3.sh` | T3: delete the `hope-temporal` pod under load (2 workers, 4 jobs, a 5th during the outage) | none; trap restores engine | lab-srv-1 |
| `e17t-keda.yaml` | lab ScaledObject `hope-stt-batch-temporal`, KEDA `temporal` scaler, queue `stt-batch-default`, min 1 / max 3, target 2 | applied by `e17t-t2.sh` | lab-srv-1 |
| `e17t-keda-rbac.yaml` | per-target Role + RoleBinding `keda-scale-hope-stt-batch-temporal` and 2 NetworkPolicies (keda -> hope-temporal:7233) | applied by `e17t-t2.sh` (runs t2r/t2n) | lab-srv-1 |
| `jobget.py` | per job id: status, timings, transcript length + sha256 + segment count (never text) | `<file with ids>`; reads `e17t-submit.py` | lab-srv-1 |
| `t1sum.sh` | summary of a T1 run dir (chain log, vLLM counters, worker log events) | `<run>` | lab-srv-1 |
| `clean-t.sh` | T cleanup: `mc rm` of `2026/11/jobs/`, `2026/11/25/jobs/` and one checkpoint prefix, DELETE of a test schema, rm of `e17t-52min.wav` | none | lab-srv-1 |
| `mk52.py` | builds `/root/e17/e17t-21min.wav` = 2 x `e17t-10min.wav` (name says 52; the 52.2-min file is built by `e17t2r-chain.sh`) | none | lab-srv-1 |

### T2-R / T2-R2 (backlog scaling through Prometheus, fix checks)
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e17t2r-worker.sh` | `apply`: save the batch worker Deployment, set image (default = image hope-stt runs) + `HF_MODULES_CACHE=/tmp/hf-modules`; `restore` puts the saved image back and removes the env | `apply <outdir> \| restore <outdir>`; env `NEW` (image, T2-R2) | lab-srv-1 |
| `e17t2r-users.py` | lab clinician test users e17u1..5 (secrets only in `/root/lab-secrets/e17-users.env`, 0600) | `discover \| create <roleId> <deptId> [n=5] \| verify \| delete` | lab-srv-1 |
| `e17t2r-keda.yaml` | Role/RoleBinding on `deployments/scale` plus ScaledObject with a `prometheus` trigger on `sum(approximate_backlog_count{taskqueue="stt_batch_default",task_type="Activity"})`, threshold 2, min 1 / max 3, polling 10 s, up 1 pod / 60 s, down 1 pod / 120 s | applied by `e17t2r-chain.sh` mode S | lab-srv-1 |
| `e17t2r-chain.sh` | T2-R chain: sets concurrency, cap and engine (with read-back), runs M / S / R / P, sampler, trap restores everything and deletes the run's SILO objects | `[WAV=<file>] <run> M\|S\|R\|P`; env `TAIL_S` (330); needs `/root/e10-setting.py` | lab-srv-1 |
| `e17t2r-sample.sh` | 2 s sampler: `temporal task-queue describe`, matching pods' `/metrics`, Prometheus value (port-forward 19091), HPA/deploy state | `<outdir>` | lab-srv-1 |
| `e17t2r-submit.py` | multi-owner batch driver | `submit <out.jsonl> <users> <per_user> <agentSlug> <wav> \| poll <out.jsonl> <timeout_s> \| get <out.jsonl>`; env `E17_ADMIN=1` (super admin only), `E17_PARALLEL=1` (no upload lock), `E17_THREADS` (default 1); renamed record field `idem` | lab-srv-1 |
| `e17t2r-clean.py` | delete only this run's SILO objects (key contains a run job id); `--count`/`--wait` count decode-memo chunks | `<run.jsonl> [--dry] \| --count <jobId> \| --wait <jobId> <K> <timeout_s>` | lab-srv-1 (mc in `hope-silo-ha-0`) |
| `e17t2r2-api-tmp.sh` | adds `/tmp` emptyDir 4Gi to hope-api (deployment main d2449d2) for the upload spool | `apply <outdir> \| restore <outdir>` | lab-srv-1 |
| `e17t2r2-chain.sh` | T2-R2 chain: U1 / U5 / P2 / X; trap stops samplers, engine dramatiq, deletes the run's SILO objects | `<run> U1\|U5\|P2\|X`; sets `E17_ADMIN=1`; env `E17_PARALLEL` (U5) | lab-srv-1 |
| `e17t2r2-mem.sh` | 1 s sampler: api cgroup `memory.current/peak/anon/file`, restarts, spool dir size | `<outdir>` | lab-srv-1 |
| `e17t2r2-hb.sh` | 1 s sampler: `temporal workflow describe` per job (attempt, `lastHeartbeatTime`) | `<run.jsonl> <outdir> [timeout_s=3600]` | lab-srv-1 (exec in Temporal pod) |

T2-R / T2-R2 analysis scripts, added 2026-11-30 from the analysing session. They run on a dev machine over a pulled run dir:
- `e17t2r-cmp.py <run-dir>` (the doc's `cmp.py`): describe vs matching `/metrics` vs Prometheus. Output: the diff distribution, the catch-up lag, and a 25-row timeline. Reads `tq.txt`, `match.txt`, `prom.txt` from `e17t2r-sample.sh`.
- `e17t2r-drain.py <run-dir>` (`drain.py`): jobs/min, per-job proc_s p50, and the stale-gauge tail. Reads `jobs.txt`, `tq.txt`, `prom.txt`.
- `e17t2r2-hbgap.py <run-dir>` (`hbgap.py`): the gaps between distinct server-side `lastHeartbeatTime` values per workflow, and the attempts. Reads `hb.txt` from `e17t2r2-hb.sh`.

Still not in this folder: `mk31.py` / `mk52.py` (one-off WAV builders on lab-srv-1; both inline in `e17t2r-chain.sh` / `e17t2r2-chain.sh` as `mkwav`), `near.py`, `q3x.py` and `lq4.sh`. The T-R raw tgz carries `near.py` and `q3x.py`.

## How to run
Exact command lines of the runs are not recorded verbatim; the invocations below follow each script's `usage:` header and the run names in the result doc. Disk gate before every start: `pvesm status` local-lvm < 86.5 % (stop at 88 %); lab prune + `fstrim` after each run; a VM 411 `fstrim -v /` needed the user's word each time until 2026-11-30 (then granted standing).
1. **Q** (approval: orchestrator decisions 1-4, 2026-11-25; VM 411 fstrim owner-approved 02:45Z): push `e17-*.py/sh`, `e17-ckpt.py` to 610 `/root/e17/`, push `e17q-chain.sh` to pve-node1 `/root/`. Runs: `RUN=e17q ONLY="Q1 Q4 Q2 Q3" bash /root/e17q-chain.sh`; `RUN=e17q2b ONLY=Q2 KILL_ALL_CKW=1 ...`; `RUN=e17qr ONLY="Q1 Q3" SYNC=1 ...`; V: `RUN=e17v ONLY=Q3 SYNC=1 bash /root/e17q-chain.sh`. Pull `/root/e4/<RUN>/` and `/root/e17/*.jsonl`.
2. **T setup** (approval: owner's "Yes, create it" for the Vault AppRole, OD-W7-50; orchestrator decisions 1 and 2 for the lab-only Deployment and engine flip): `bash e17t-vault.sh`; `bash e17t-worker.sh <n>`; set `TEMPORAL_ADDRESS`/`TEMPORAL_NAMESPACE` on hope-api; build the 626.5 s test WAV on lab-srv-1 `/root/e17/e17t-10min.wav`.
3. **T re-run** (approval: orchestrator, lab-image-sync 35685 for sha-6dee185f): `bash e17t-setimage-6dee185f.sh`; then `bash e17t-t0.sh`, `bash e17t-t1.sh t1b force 4`, `bash e17t-t1.sh t1g graceful 4`, `bash e17t-t3.sh`, `RUN=t2r bash e17t-t2.sh` (T2 needed the owner's option (a): `stt.workers.concurrency` 1).
4. **T2-R** (approvals, user's own word 2026-11-29: "Yes, run T2-R", "Create 5 test users", "Yes, if needed" VM 411 trim, "Raise cap to 12 for the run", "Stop M, re-run on 21-min"): `bash e17t2r-worker.sh apply /root/e17/t2r-worker`; `python3 e17t2r-users.py discover/create ...`; as systemd units `bash e17t2r-chain.sh M|S|R|P`; at the end `bash e17t2r-worker.sh restore ...`, `python3 e17t2r-users.py delete`. Settings (engine, concurrency, `stt.batch.perTenantMaxInFlight`) are written with `/root/e10-setting.py`.
5. **T2-R2** (approval, 2026-11-29: "Yes, run T2-R2", VM 411 trim; deploy of api 832be4822 build via lab-image-sync 36587): `bash e17t2r2-api-tmp.sh apply /root/e17/t2r2-deploy`; `NEW=<stt image> bash e17t2r-worker.sh apply ...`; `bash e17t2r2-chain.sh U1b|U5|P2|X|X2 ...` (U5 with `E17_PARALLEL=1`).
6. Pull run dirs from lab-srv-1 `/root/e17/`, gitleaks, tgz into hope-v2 `E-17-raw/`.

## Outputs and where results land
- Host: pve-node1 `/root/e4/<RUN>/` (Q chain logs, qsample, worker logs, events, driver.tgz), `/root/e17-changes.log`; lab-srv-1 `/root/e17/<run>/` (chain.log, jobs.txt, worker logs per pod, sampler files, `hb.txt`, `mem.txt`), `/root/e17/*.jsonl` + `*-audit.txt` (Q), `/root/e17/t2r-<run>/`, `/root/e17/t2r2-<run>/`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-17-queue-fault-tolerance.md`, `E-17-plan.md`; raw `E-17-raw/` (`q-run.tgz`, `qr-run.tgz`, `q3-500-loki.tgz`, `t-rerun-v.tgz`, `t2r.tgz` + `t2r-analysis.txt`, `t2r2.tgz` + `t2r2-analysis.txt`).

## Cleanup and restore
- Q chain end: hope-api HPA re-applied from `/root/e17-hpa-hope-api.saved.json`, checkpoint-worker back to the saved replicas. No EXIT trap: restore runs at the end of the script.
- T0/T1/T3: trap writes `stt.batch.engine` back to `dramatiq`. T2/T2s: trap also writes concurrency 4 and deletes ScaledObject and lab RBAC/NetworkPolicies.
- T2-R chain trap: deletes ScaledObject + Role/RoleBinding, writes engine `dramatiq`, concurrency 4 and (M, S) cap 4, worker 1 replica, deletes this run's SILO objects by job id. Manual: `e17t2r-worker.sh restore`, `e17t2r-users.py delete`, shred `/root/lab-secrets/e17-users.env` (only after the delete), delete the WAV files made by the run.
- T2-R2: `e17t2r2-api-tmp.sh restore` only if the old api is wanted (deployment main carries the volume); worker restore via `e17t2r-worker.sh restore`.
- Left in the lab: AppRole `hope-stt` and Secret, hope-api `TEMPORAL_*` env, Deployment `hope-stt-batch-temporal` at 1 replica, SYSTEM settings rows (concurrency 4, cap 4), TranscriptionJob rows (no delete route). Test data deleted with the owner's word (LAB-DRIFT 2026-11-25 05:21Z, 08:28Z).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| Q1 | 2026-11-25 02:50 | invalid | kill in a 429 lull, 0 jobs in flight; 1 500 / 1 500 audit ok |
| Q4 | 2026-11-25 03:02-03:07 | PASS | 2 -> 3 -> 2 graceful; 1 800 / 1 796 audit ok; scale-in at empty queues |
| Q2 | 2026-11-25 03:14 | invalid | export finished (+8 s) before the kill (+15 s) |
| Q3 | 2026-11-25 03:18 | invalid as "mid-burst" | 144 x 503, 12 x 500 in 15.1 s; audit ok |
| Q2b | 2026-11-25 03:32 | PASS | both checkpoint workers killed at RUNNING; row FAILED `WORKER_LOST` at +166 s, no archive |
| Q1r | 2026-11-25 03:48 | PASS | pod killed in a burst; no client error; 1 500 / 1 500 |
| Q3r | 2026-11-25 04:01 | PASS | Valkey SIGKILL in a burst; 140 x 503, 12 x 500 in 14.4 s; 1 500 / 1 500, 0 lost / 0 dup |
| T (first) | 2026-11-25 04:13-05:20 | BLOCKED at T0 | stored spec failed `ResolvedAsrSpec`; failed workflow left job QUEUED |
| T0 (T-R) | 2026-11-25 06:52 | PASS | COMPLETED 10.1 s, 39 segments |
| T1c | 2026-11-25 06:56 | FAIL (413) | 52.2-min result > 100 kB on `/complete` |
| T1c2 | 2026-11-25 07:00 | PASS | 1 x 20.9-min control |
| T1a | 2026-11-25 07:02 | PASS | force-kill before decode; full redo on attempt 2 after +68 s |
| T1b | 2026-11-25 07:05 | PASS | force-kill during decode; retry +70 s, one job read all 79 chunks from the memo (0.01 s) |
| T1g | 2026-11-25 07:07 | PASS | SIGTERM; graceful drain in place |
| T2 / T2r / T2n | 2026-11-25 07:10 / 07:34 / 07:46 | not exercised | KEDA RBAC, NetworkPolicy, then metric read 0 |
| T3 | 2026-11-25 07:20 | PASS | Temporal restart; 5 / 5 COMPLETED once; resumed ~108 s after Ready |
| T2s | 2026-11-25 08:07 | diagnostic | Temporal `describe` backlog 1-3 while KEDA read 0 |
| V | 2026-11-25 08:10-08:27 | PASS | 0 x 500; gateway 503 + `Retry-After: 5`; 1 496 + 1 495 audit rows, 0 lost / 0 dup |
| M | 2026-11-29 13:49-14:09 | stopped | 52.2-min: api OOMKilled 13:53:44 (F-T2R-2), cancelled by heartbeat timeout (F-T2R-1) |
| M21 | 2026-11-29 14:24 | PASS | 20/20 COMPLETED; Prometheus within +-1 of describe 84 % |
| S | 2026-11-29 14:47 | invalid | setting writes failed (login 429): ran 4 slots, cap 4; kept as F-T2R-4 evidence |
| S2 | 2026-11-29 15:11-15:27 | PASS | 25/25 COMPLETED; replicas 1 -> 2 -> 3 -> 2 -> 1; 1.94x drain |
| P | 2026-11-29 15:30 | PASS | 31.3-min, 133 492 B accepted, punctuated |
| R | 2026-11-29 15:39-16:09 | NOT CAUGHT | one decode chunk per job (full-audio path); 3 tries |
| U1 | 2026-11-29 23:37 | invalid | nothing sent (driver edit bug `NameError 'up'`) |
| U1b | 2026-11-29 23:38-23:41 | PASS | 1 x 100 MB, SILO sha equal, COMPLETED, max heartbeat gap 10.0 s |
| U5 | 2026-11-29 23:42-23:49 | PASS | 5 x 100 MB at once, anon 541 -> 599 MiB, 0 restarts, 5 / 5 COMPLETED in 1 attempt |
| P2 | 2026-11-29 23:50-23:52 | PASS | 31.3-min COMPLETED, 133 492 B |
| X | 2026-11-29 23:52-23:54 | PASS for size and duration; random bytes accepted | 400 / 400 / 201 (F-T2R2-1) |
| X2 | 2026-11-29 23:56 | PASS | zeros named `.wav` -> 400 |

## Known script bugs and deviations
- D-1: Q1 and Q3 first runs killed in a gateway 429 lull (0 jobs in flight); Q2 killed an idle worker. Fixed by `SYNC=1` (Q1r/Q3r) and `KILL_ALL_CKW=1` (Q2b); the first runs stay recorded.
- D-2: `e17-ckpt.py` status polls hit the login throttle twice in Q2b (`KeyError 'token'`); the next poll succeeded.
- D-3: `e17t-vault.sh`/hope-api env: the first `kubectl set env` of `TEMPORAL_*` wrote the literal `null` for about 4 min; corrected (no batch job ran).
- D-4: the `e17t-worker.sh` header says T0 on stt-worker b8eb99e5 failed from version skew against the fa0419f1 gateway; the result doc finds the same failure on both images (a gateway/STT contract defect), so it is not version skew.
- D-5: T1c (52.2-min) failed with 413; also the decode checkpoint (87 KiB) was not discarded on FAILED. Fixed in the product (8cd22f200), re-checked in T2-R P.
- D-6: T2 (`e17t-t2.sh`) ran three times (t2, t2r, t2n) because KEDA RBAC and NetworkPolicy were missing and the temporal scaler then read 0; replaced by the Prometheus trigger in T2-R.
- D-7: T2-R S first try: setting writes failed on login 429 and the chain went on; fixed by `setv` (retry x8 with read-back, abort on miss). T2-R M21's first start was at local-lvm 86.69 %, above the 86.5 % gate (killed within seconds, nothing submitted).
- D-8: T2-R delete of the test users failed on admin login 429 and the script then shredded the secrets file before the users were deleted; the users were soft-deleted by id afterwards. Delete must gate the shred.
- D-9: T2-R R: the worker logs a job as `sha256(jobId)[:12]`, so P's control lookup missed (fixed); tries 2-3 deleted an idle worker after the wait ran out (harmless, not fixed); R watched memo objects, not the heartbeat's `chunk_offset` as planned.
- D-10: T2-R M ran the 52.2-min file with 5 concurrent 100 MB uploads and OOMKilled the api; 5 orphan QUEUED rows (F-T2R-3) had to be cancelled by hand.
- D-11: T2-R2 U1 sent nothing (driver edit bug), re-run as U1b; X2 was not in the plan; the 280 MB file is 14 x the 10-min WAV (267.7 MiB) not 260 MB.
- D-12: `mk52.py` builds the 21-min file despite its name. `e17t2r-submit.py` raw copies rename the Idempotency-Key field `"key"` to `"idem"` (gitleaks).
