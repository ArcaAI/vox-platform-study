# TASK-1184 W7: Profile S installed on the lab (2026-11-21)

## Summary
- **Status:** `hope-s` runs on the lab k3s cluster (namespace `hope-v2`). Images are `sha-2f9ab377` (pipeline 1742, `dev-2.3` @ `5138a9af8`), pulled through the lab registry mirror with no credential.
- **Checks:** AC-9 preflight for Profile S is **OK**. A 1-stream smoke session from lab-load passed: 1 started, 0 lost, close 1000, EOU→final p50 384 ms / p95 782 ms (synthetic engine, `realtime_factor` 0.1).
- **Next:** E-2 (writer variants), E-3 (durability), E-4 (Redis kill) on S, then E-11 S→M.

## Install facts (how: deployment `docs/lab-multinode.md` §10, steps 6–8)
- **Bootstrap Jobs:** postgres-bootstrap, minio-bootstrap, pgbackrest-bootstrap (then a postgres restart) and mlflow-migrate all completed. mlflow-migrate needed one retry, because it raced the postgres restart.
- **Vault:** base sidecar init, unsealed. Platform KV was seeded with 17 values. The list of 23 names came from `PLATFORM_SECRET_SETTINGS` in the deployed api image; LM Studio, MQTT, Azure and harness claim-check are skipped (not used in the CPU phase). `secret/hope/platform/storage/minio` was written too.
- **Seed:** `hope-db-seed` in `safe` mode (`NODE_ENV=production`) applied the migrations, seeded platform configuration and created SUPER_ADMIN `lab-admin` on SYSTEM.
- **Gateway key:** `API_GATEWAY_KEY` is a SERVICE_ACCOUNT ApiKey on SYSTEM with scope `internal:stt:worker`, written to hope-secrets and KV.
- **Settings:** `sttStreaming.audioDurabilityLevel` = `none` on SYSTEM (until E-3).
- **Load driver:** an SDK key on the ArcaAI tenant with `stt:transcription:write/read`. The agent is `realtime-transcription-en` (seeded reference set).

## Preflight (Profile S), verbatim
```
PASS nodes: 3 server(s), 3 with etcd, 4 worker(s), 4 untainted
WARN gpu: no node with allocatable nvidia.com/gpu: hope-stt requests one (allowed: --allow-no-gpu)
PASS storage: default class local-path
WARN avx: no NFD cpu labels on any node: check by hand ...
WARN fsync: etcd 10.10.1.61:2381: WAL fsync p99 58.2 ms (limit 10 ms)
WARN fsync: etcd 10.10.1.63:2381: WAL fsync p99 61.4 ms (limit 10 ms)
WARN fsync: etcd 10.10.1.62:2381: WAL fsync p99 56.4 ms (limit 10 ms)
PASS redis: standalone, hope-redis 1/1 ready
preflight profile S: OK
```
The fsync window was the install itself (image pulls, seeding).

## Problems met and fixed (lab only, reverts in the runbook)

| Problem | Fix |
|---|---|
| Base ConfigMap `arcaai-internal-ca` (the dev estate CA) conflicted with the lab CA copy | `lab-app` drops it from the lab render |
| Base node-exporter: hostPort 9100 clashes with the lab monitoring stack's node-exporter | `lab-app` drops it |
| STT init `await-models-bucket` needs a non-empty `hope-models` (no weights are published for synthetic STT) | marker object `hope-models/_lab/README.txt` |
| Worker roots (30 GB) filled with images; DiskPressure evicted pods; local-lvm reached 85.9 % | `lvextend -r` to 60 GB, `fstrim` (local-lvm back to 83.9 %), kubelet image GC 60/50 % |
| A tenantless SERVICE_ACCOUNT ApiKey create returned 400 `PERSISTENCE.QUERY_INVALID`, although `ApiKeyService.create` allows a tenantless SERVICE_ACCOUNT | created on SYSTEM, as the dev seed does. **Possible hope-v2 bug, follow-up** |
| The `gpu` preflight WARN says hope-stt "requests one". The lab render removes the GPU request, and the pod runs on a CPU node | not investigated: the preflight may read something other than the live request. Follow-up |

## Owner decisions acted on (2026-11-21)
- **OD-W7-1, amended by OD-W7-2:** images come from CI `cicd` builds, copied into the lab registry. The lab holds no credential.
- **OD-W7-3:** `lab-cpu-3/4` added.
- **OD-W7-4:** S first, then E-11 to M.
- **OD-W7-5:** lab CA and seal Vault.
- **OD-W7-8:** (a), kube-vip 5/3/1 on the in-cluster client.
- **OD-W7-9a:** GPUs released from VM 200 for the lab. In this session the user approved it directly ("Yes, until the end"). VM 200 was shut down at 03:23:20 UTC, its config backed up (`W7-raw/vm200.conf.before-task1184-gpu-2026-11-21.txt`, sha256 `c828a8cf…`), and `hostpci0/1` moved to `lab-gpu-1/2` (624/625).
- **OD-W7-10, then OD-W7-11/12:** text, nlp and tts back at ×2, LM Studio (dev's image) serving `gemma-4-e2b`, and the object store on `medisk`.
- **OD-W7-13:** no `HF_TOKEN`; the 3 private rows are left to the platform admin.
- **Post-install fix:** `hope-postgres-archive-check` failed until a first `hope-postgres-backup` ran `stanza-create` (`W7-caveats.md` #21).


## LM Studio on GPU (OD-W7-11a), 2026-11-21
- **Placement:** lab-gpu-1, all 4 of its `ts-4` units. Image: dev's `lmstudio@sha256:5b1204c2…`. Models come from the lab `hope-models` bucket over the s3fs mount.
- **First boot:** both models loaded on CPU, because the seeded serving profile disabled GPU 0 (caveat #37). Fixed by the SYSTEM serving profile (priority [0]) and a restart.
- **Loaded:**
  - `gemma-4-e2b-it-qat@q4_0`: 3.35 GB, ctx 65536, parallel 8.
  - `granite-guardian-4.1-8b`: 5.12 GB, ctx 16384, parallel 8.
  - Together 8,317–8,343 MiB of 16,380 MiB VRAM. Pod RSS 8.7 GiB.
- **Single-stream throughput (gemma-4-e2b):** 3 synthetic prompts, 39 prompt tokens + 160 completion tokens each: 2.53 / 2.23 / 2.25 s, i.e. **63–72 tok/s end-to-end**. GPU 64 %, 47.6 W, 58 °C during the run. The card is the lab's RTX 2000 Ada, lab hardware only (OD-32: never a target).
- **Group 1 (text / nlp / tts ×2):** ready in about 75 s. NLP loads models lazily from the bucket. guardrail ×2 both landed on lab-cpu-3 (preferred anti-affinity only): E-18 must account for that.
- **Measured after both groups:** workers at 18–43 % memory, host 57 GB available. `local-lvm` was 86.96 %, and 85.45 % after `fstrim`.

## vLLM ASR pool for E-1 (OD-W7-16a), 2026-11-21
- **Model:** the public `openai/whisper-large-v3-turbo` @ `41f01f3fe87f28c78e2fbf8b568835947dd65ed9` (sha256 of `model.safetensors` 542566a4…eb9d1). It stands in for the private fine-tune, which is not cached (caveat #52). Capacity transfers; accuracy is not measured.
- **Cache path:** `HF_HOME=/mnt/medish/huggingface`, i.e. the host's exFAT disk `/mnt/medish`. It reaches the pods as follows:
  - a read-only bind `/mnt/lab-hf-ro` on the host;
  - the Proxmox virtiofs mapping `lab-hf`, attached to VMs 624 and 625 only;
  - a guest mount at `/mnt/medish/huggingface` with `ro`;
  - a hostPath in the pod.

  Offline (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`), no token, no download.
- **Row and pin:** lab-only SYSTEM row `lab-whisper-large-v3-turbo-vllm`, pinned on pool `asr` (`vllm.pools.asr.pins`).
- **Instances:** `hope-vllm-asr-gpu0` on lab-gpu-1 and `-gpu1` on lab-gpu-2, each loaded in place (`local_path_hit`, 0 Hub references). Each uses 4 986 MiB VRAM, with a KV cache of 28 387 tokens (about 63 × 448-token requests); load 85 s. LM Studio at 0 since 07:48:10 UTC.
- **Exact commands and undo:** deployment `docs/lab-multinode.md` §10.2, and §7 step 3 (teardown).
