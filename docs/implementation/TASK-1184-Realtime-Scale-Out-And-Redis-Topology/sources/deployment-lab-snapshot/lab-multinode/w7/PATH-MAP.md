# Lab script path map (2026-11-30)

On 2026-11-30 (TASK-1184 lab close-out) the loose scripts under `w7/`, `w7/chains/` and `e0/` moved into one folder per experiment with `git mv` (history kept: `git log --follow <new path>`).
`LAB-DRIFT.log` and the hope-v2 result docs written before that date keep the OLD paths. Read them through this table. Host copies (`/root/...` on pve-node1, lab-srv-1, VM 620) were not renamed: a script pushed to `/root/<name>` keeps its name there.

| Old path (relative to `lab-multinode/`) | New path |
|---|---|
| `w7/a7-first.sh` | `w7/a7/a7-first.sh` |
| `w7/a7-idle.sh` | `w7/a7/a7-idle.sh` |
| `w7/a9-chain.sh` | `w7/a9/a9-chain.sh` |
| `w7/e1-agent.sh` | `w7/e1/e1-agent.sh` |
| `w7/e1-failover.sh` | `w7/e1/e1-failover.sh` |
| `w7/e1-model.sh` | `w7/e1/e1-model.sh` |
| `w7/e1-run.sh` | `w7/e1/e1-run.sh` |
| `w7/e1-summary.py` | `w7/e1/e1-summary.py` |
| `w7/e1b-chain.sh` | `w7/e1/e1b-chain.sh` |
| `w7/vllm-cap.sh` | `w7/e1/vllm-cap.sh` |
| `w7/chains/e1chain.sh` | `w7/e1/e1chain.sh` |
| `w7/e2-run.sh` | `w7/e2/e2-run.sh` |
| `w7/e2-summary.py` | `w7/e2/e2-summary.py` |
| `w7/e2-tail.sh` | `w7/e2/e2-tail.sh` |
| `w7/chains/e2chain3.sh` | `w7/e2/e2chain3.sh` |
| `w7/chains/e2chain4.sh` | `w7/e2/e2chain4.sh` |
| `w7/chains/e2chain5.sh` | `w7/e2/e2chain5.sh` |
| `w7/chains/e2check3.sh` | `w7/e2/e2check3.sh` |
| `w7/chains/e2prep3.sh` | `w7/e2/e2prep3.sh` |
| `w7/chains/e2restore3.sh` | `w7/e2/e2restore3.sh` |
| `w7/e3-run.sh` | `w7/e3/e3-run.sh` |
| `w7/e4-final.sh` | `w7/e4/e4-final.sh` |
| `w7/e4-resume-report.py` | `w7/e4/e4-resume-report.py` |
| `w7/e4-run.sh` | `w7/e4/e4-run.sh` |
| `w7/chains/e4chain8.sh` | `w7/e4/e4chain8.sh` |
| `w7/chains/freshredis.sh` | `w7/e4/freshredis.sh` |
| `w7/e5-chain.sh` | `w7/e5/e5-chain.sh` |
| `w7/e5-chain2.sh` | `w7/e5/e5-chain2.sh` |
| `w7/e5-dup.py` | `w7/e5/e5-dup.py` |
| `w7/e5-posts.py` | `w7/e5/e5-posts.py` |
| `w7/e5-rows-delete.py` | `w7/e5/e5-rows-delete.py` |
| `w7/e53-analyse.py` | `w7/e5/e53-analyse.py` |
| `w7/e5v3-dup-k9.sh` | `w7/e5/e5v3-dup-k9.sh` |
| `w7/e5v3-dup.sh` | `w7/e5/e5v3-dup.sh` |
| `w7/e5v3-n50.sh` | `w7/e5/e5v3-n50.sh` |
| `w7/chains/e53chain.sh` | `w7/e5/e53chain.sh` |
| `w7/e7r-chain.sh` | `w7/e7/e7r-chain.sh` |
| `w7/e8-chain.sh` | `w7/e8/e8-chain.sh` |
| `w7/e8-sampler.sh` | `w7/e8/e8-sampler.sh` |
| `w7/e8r4-chain.sh` | `w7/e8/e8r4-chain.sh` |
| `w7/e9-chain.sh` | `w7/e9/e9-chain.sh` |
| `w7/e9-keda-r3b.yaml` | `w7/e9/e9-keda-r3b.yaml` |
| `w7/e9-keda-ramp.yaml` | `w7/e9/e9-keda-ramp.yaml` |
| `w7/e9-keda-shipped.yaml` | `w7/e9/e9-keda-shipped.yaml` |
| `w7/e9-mem-sampler.sh` | `w7/e9/e9-mem-sampler.sh` |
| `w7/e9-r3b.sh` | `w7/e9/e9-r3b.sh` |
| `w7/e9-sampler.sh` | `w7/e9/e9-sampler.sh` |
| `w7/e9-validate.sh` | `w7/e9/e9-validate.sh` |
| `w7/e9stt-chain.sh` | `w7/e9stt/e9stt-chain.sh` |
| `w7/e9stt-keda.yaml` | `w7/e9stt/e9stt-keda.yaml` |
| `w7/e9stt-sampler.sh` | `w7/e9stt/e9stt-sampler.sh` |
| `w7/e9stt2-chain.sh` | `w7/e9stt/e9stt2-chain.sh` |
| `w7/e9stt2-keda.yaml` | `w7/e9stt/e9stt2-keda.yaml` |
| `w7/e9stt2-sampler.sh` | `w7/e9stt/e9stt2-sampler.sh` |
| `w7/e10-chain.sh` | `w7/e10/e10-chain.sh` |
| `w7/e10-check.py` | `w7/e10/e10-check.py` |
| `w7/e10-setting.py` | `w7/e10/e10-setting.py` |
| `w7/e11-backup.sh` | `w7/e11/e11-backup.sh` |
| `w7/e16-alerts-sampler.sh` | `w7/e16/e16-alerts-sampler.sh` |
| `w7/e16-f1.sh` | `w7/e16/e16-f1.sh` |
| `w7/e16-f2.sh` | `w7/e16/e16-f2.sh` |
| `w7/e16-f34.sh` | `w7/e16/e16-f34.sh` |
| `w7/e16-f4b.sh` | `w7/e16/e16-f4b.sh` |
| `w7/e16-p0.sh` | `w7/e16/e16-p0.sh` |
| `w7/e16-p0b.sh` | `w7/e16/e16-p0b.sh` |
| `w7/e18-chain.sh` | `w7/e18/e18-chain.sh` |
| `w7/e18-watch.sh` | `w7/e18/e18-watch.sh` |
| `w7/e18b-chain.sh` | `w7/e18/e18b-chain.sh` |
| `w7/w8-acc.sh` | `w7/w8/w8-acc.sh` |
| `w7/w8-analyse.py` | `w7/w8/w8-analyse.py` |
| `w7/w8-idle.sh` | `w7/w8/w8-idle.sh` |
| `w7/w8-sampler.sh` | `w7/w8/w8-sampler.sh` |
| `w7/w8-setup.sh` | `w7/w8/w8-setup.sh` |
| `w7/lms-textload.sh` | `w7/lms/lms-textload.sh` |
| `w7/lms-x1-run.sh` | `w7/lms/lms-x1-run.sh` |
| `e0/e0-analyse.py` | `w7/e0/e0-analyse.py` |
| `e0/e0-failover.sh` | `w7/e0/e0-failover.sh` |

Removed in the same commit: 8 tracked `__pycache__/*.pyc` files (build output). `lab-multinode/.gitignore` now ignores them.
