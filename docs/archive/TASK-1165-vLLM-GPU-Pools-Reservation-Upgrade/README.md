# TASK-1165: vLLM GPU-aware pools, model reservation control, vLLM 0.33 upgrade

| Field | Value |
|---|---|
| Status | In Progress |
| Approval | 2026-11-08, Tap Huynh: "Approve as recommended". OD-1 GitLab project token (deployment repo, write_repository + api) in Vault, used only by the gateway placement service. OD-2 MR auto-merged after the deployment repo's CI. OD-3 card by physical index with the TASK-1031 pin, one Deployment per (pool, card) behind one Service. OD-4 headroom 1 GiB per card + 24 h observed peak of non-vLLM workloads (global-kv) |
| Type | feature + infrastructure |
| Tier | Major: config tier (`vllm.pools`), platform-admin authz surface, a new write path into the deployment repo, image upgrade on the shared GPU node |
| Source | Owner request, 2026-11-08, after the TASK-1164 dev rollout: "allow platform admin to control the pools depends on available GPUs; allow platform admin to manage model's GPU reservation; bump the vllm version image" |
| Owner choices so far (2026-11-08) | Placement: **console drives placement**. Resize: **rolling re-warm**. vLLM: **0.33.0 now**. Ticket: **TASK-1165** |
| Builds on | TASK-1164 (vLLM ASR serving: pools, residency heartbeat, console panel) |

## Summary

TASK-1164 runs vLLM ASR on dev, but a platform admin can't yet see or control GPU capacity. Pools are one raw JSON setting checked only for shape. Placement on a GPU lives in Git. A reservation change is ignored until a reload. This ticket adds GPU inventory, budget checks against real cards, console-driven placement (still written through Git), reservation changes that apply by rolling re-warm, and the vLLM 0.33.0 upgrade.
**Next step:** lanes U, I, S (parallel), then G and D, then C; stage ③; GPU proof; dev rollout.

## Current State Evaluation (2026-11-08, code review on dev-2.3 `5d0732a60`)

| Area | Today | Gap |
|---|---|---|
| Pool config | `vllm.pools` global-kv JSON descriptor (`packages/applications/src/services/settings-registry/descriptors/vllm.descriptors.ts:28-153`). The validator checks shape, kinds, slug arrays, pins∩evict, budget > 0. Python mirror `apps/vllm/src/hope_vllm/core/control_plane.py:87-132` | No upper bound and no check against any card. Edited as one raw JSON blob in the Settings registry drawer (`registry-value-editor.tsx:82`) |
| GPU inventory | vLLM reads only `nvmlDeviceGetMemoryInfo(0).total` to turn GiB into `gpu_memory_utilization` (`engine/vllm_backend.py:147-168`). The heartbeat carries no device fields | No device index, UUID, name or free memory from vLLM. The gateway has DCGM per-card data (`model-residency.service.ts:263`) for LM Studio, but the vLLM view never joins it |
| Placement | GPU and replicas are fixed in `hope-v2-deployment` `overlays/dev/vllm-asr` (`CUDA_VISIBLE_DEVICES=0`, `replicas: 1`) | Not visible or changeable in the console. Two pools on one card have no shared accounting |
| Model reservation | Serving tab edits `vramGiB`, `maxNumSeqs`, `enforceEager` (`dto/serving-facts.request.ts:95-120`, `model-edit-sheet.tsx:342`) | No bound against pool budget or card. The runtime key excludes sizing (`engine/pool.py:143-163`), so a resident engine keeps its old size silently until eviction or restart |
| Budget checks | Replica `_admit` compares spec need to pool budget only (`engine/pool.py:516-537`) | Nothing compares to device total or free memory, or to what LM Studio, STT and NLP already use on the card |
| vLLM version | `vllm/vllm-openai:v0.30.0` (digest-pinned) | 0.33.0 is current (2026-11-02, index digest `sha256:d825baf9ce4b…`) |

### vLLM 0.31 → 0.33 facts that matter here (research 2026-11-08)

- **0.31.0:** offline >30 s Whisper fix (#57769), `min_tokens` validation, KV release API, allocator fragmentation fix. Breaking: `tokenizer_mode="slow"` removed; `quantization="fp8"` → `fp8_per_tensor`.
- **0.32.0:** security advisories GHSA-q97c-p368-75c4 (out-of-vocabulary token CUDA assert), GHSA-vvpg-rrww-wpmh (permissive default CORS) and others. Python ≥ 3.11. **Breaking: `max_tokens` is now only an upper bound, no longer reserved from the context window (#57035)**, so our Whisper decoder's token budget must be re-checked. Daemon-held weights count against `gpu_memory_utilization`.
- **0.33.0:** PyTorch 2.14, **CUDA 13.0 only** (12.9 dropped), per-request media byte budgets, `--sleep-mode-backend`, a requests-while-paused → 503 change.
- Still open upstream: #53144 (Whisper early EOS) and #53206 (`<|prev|>` prompt). Keep HOPE's own decoder (`engine/vllm_backend.py:162`).
- `kv_cache_memory_bytes` bounds KV memory in absolute bytes (it overrides `gpu_memory_utilization`). It is a candidate for a deterministic reservation: weights + KV bytes + overhead.
- Lane G (TASK-1164) already measured 0.33.0 within noise of 0.30.0 on `dell` (cu130 venv, driver 590.48). sm_86 (prod A6000) under CUDA 13 is unconfirmed.

## Requirement Analysis

**Acceptance criteria**

- **AC-1 Inventory.** Given a running vLLM replica, when its heartbeat is written, then it carries the GPU it runs on: index, UUID, name, total and free MiB from NVML. The console's vLLM panel shows each card with its total, its free memory, and every pool and other workload on it (joined with DCGM).
- **AC-2 Budget checks.** Given a platform admin edits a pool, when the budget of all pools sharing a card, plus the card's observed use by non-vLLM workloads and a headroom, exceeds the card total, then the write is refused with `GPU_CAPACITY_EXCEEDED`, naming the card and the numbers. A pool edit never needs raw JSON: the console has a per-field pool form.
- **AC-3 Placement from the console.** Given a platform admin chooses a card and a replica count for a pool, when they apply it, then the platform writes the change as a commit to `hope-v2-deployment` (`overlays/<env>/vllm-*`). Argo syncs it, the console shows the change from requested to committed to synced to running, and nothing edits the live cluster directly. Adding a pool for a second card (for example `asr-gpu1`) works the same way.
- **AC-4 Reservation edits.** Given a platform admin changes a model's `vramGiB`, `maxNumSeqs` or `enforceEager`, when the new size doesn't fit the budget of a pool that pins it, then the save is refused with `VRAM_BUDGET_EXCEEDED`. When it fits, every replica re-warms that engine with the new size: drain, rebuild, swap. The console shows "reloading" per replica until all report the new size. Measured peak memory and load time from the last load show next to the field as guidance.
- **AC-5 vLLM 0.33.0.** Given the image built FROM `vllm/vllm-openai:v0.33.0` (digest-pinned), then all of these hold: `pnpm vllm:test` is green; Whisper ml-en parity holds on `ssh gpu` GPU0 (≤ the 0.30 WER, the 30/30 short clips identical); Cohere-Transcribe still serves; the envelope is within noise; the CI build and Trivy scan pass; dev is promoted and transcribes live.
- **AC-6 Platform rules.** Everything above is platform-admin only (super admin, no working tenant), configuration tier SYSTEM, with no new env var beyond the bootstrap floor and no tenant in metric labels.

**Out of scope:** autoscaling, multi-node placement, prod rollout (the prod GPU node's identity, CDI spec and Redis are still missing; see the deployment runbook §6c), MIG/MPS.

## Open questions (owner) and recommended answers

| # | Question | Recommendation |
|---|---|---|
| OD-1 | How does the console write placement into Git? | **A dedicated GitLab project access token, scoped to `hope-v2-deployment` with `write_repository` only.** It is held in Vault (`vault-kv`) and used only by the gateway's placement service. Each change is one commit on a branch plus an auto-merged MR (or a direct commit to `main`, your choice), and Argo syncs it. The console never calls kubectl. |
| OD-2 | Direct commit to `main` or an MR? | **An MR that the platform auto-merges after the deployment repo's CI passes.** It keeps the eight render/validate gates in the path. Slower (minutes), but a bad placement can't reach Argo unvalidated. |
| OD-3 | How is a card chosen on dev, where CDI only exposes `all`? | **By physical index with the TASK-1031 pin** (`CUDA_VISIBLE_DEVICES=<n>`, no `nvidia.com/gpu` request). The console lists cards from DCGM/NVML. One Deployment per (pool, card), for example `hope-vllm-asr` and `hope-vllm-asr-gpu1`, behind one Service. |
| OD-4 | Headroom when checking a card's capacity? | **1 GiB per card plus the observed peak of non-vLLM workloads over the last 24 h** (DCGM). Shown in the refusal, adjustable as a global-kv setting. |

## Contracts (frozen 2026-11-08, before lanes)

- **C-3 heartbeat v2:** `tests/contracts/vllm-residency-heartbeat.v2.fixture.json`. Additive over v1: `schema_version: 2`, `gpu {index, uuid, name, total_mib, used_mib, free_mib}` (null without NVML), `loaded[].shape {vram_gib, max_num_seqs, enforce_eager}`, `reloading[] {runtime_key, slug, from_shape, to_shape}`. Readers accept v1 until every replica is v2. Lane I produces it; S fills `shape` and `reloading`; G consumes it.
- **C-4 placement:** `tests/contracts/vllm-placement.fixture.json`. Setting `vllm.placement` (`{<pool>: {instances: [{gpu, replicas}]}}`), the repo paths `overlays/{env}/vllm/{pool}-gpu{gpu}/kustomization.yaml` plus the index, the exact instance and index templates, the branch and MR flow, the status lifecycle `requested → committed → merged → synced → running | failed`, and the credential (Vault `vllm.placement.gitlabToken`). G writes it; D lays the repo out for it.

## Implementation Plan (lanes)

| Lane | Owns | Work | Gate |
|---|---|---|---|
| **U: upgrade** | `apps/vllm/Dockerfile`, `apps/vllm/pyproject.toml` + `uv.lock`, `engine/vllm_backend.py` (only the `max_tokens` semantics) | FROM `v0.33.0@sha256:d825baf9…`. Re-check the decoder token budget under #57035. GPU proof on `ssh gpu` GPU0 (≤ 10 GiB, venv on `/`): AC-1 parity, envelope, Cohere | ② `pnpm vllm:test`, then the CI build + Trivy |
| **I: inventory** | `apps/vllm/src/hope_vllm/core/residency_heartbeat.py`, a new `core/gpu_inventory.py`, heartbeat fixture v2 | NVML device facts in the heartbeat (C-3 contract) | ② `pnpm vllm:test` |
| **S: shape** | `apps/vllm/src/hope_vllm/engine/pool.py`, the gateway serving-spec builder | Split weights identity from engine shape; a shape change → rolling re-warm per replica | ② vllm + related vitest |
| **G: gateway** | `packages/applications/src/services/model-residency/**`, `settings-registry/descriptors/vllm.descriptors.ts`, a new `services/vllm-placement/**`, `apps/api/src/modules/model-residency/**` | DCGM join, `GPU_CAPACITY_EXCEEDED`, reservation-save validation, and the placement service writing to the deployment repo through GitLab (OD-1/OD-2) | ② vitest related, typecheck, lint, the five artifacts |
| **C: console** | `apps/admin-console/src/features/model-residency/**`, `features/ai-models/components/model-edit-sheet.tsx` (Serving tab) | Per-card inventory, the pool form, the placement flow with its status, the Serving tab bounds and "reloading" state | ② console tests, typecheck, lint; rule-13 runtime check |
| **D: deploy** | `hope-v2-deployment` | The pool template parameterised per card; the GitLab token Secret reference (Vault); the runbook | `kustomize build` + repo checks |

Merge order: contract (C-3 heartbeat v2, placement request shape) → U, I, S (disjoint) → G → C → stage ③ → D → dev rollout.

**Test-impact map (to refine per lane):**
- `apps/vllm/src/hope_vllm/tests/unit/test_{engine_pool,pool_unload,residency_heartbeat,vllm_backend,openai_transcriptions}.py`
- `tests/contracts/vllm-residency-heartbeat.fixture.json` (becomes v2)
- `packages/applications/src/services/model-residency/__tests__/vllm-residency*.test.ts`
- `settings-registry/__tests__/vllm.descriptors*.test.ts`
- `ai-model/dto` serving validation tests
- `apps/admin-console/src/features/model-residency/components/__tests__/vllm-*`
- the AI model edit-sheet tests

## Implementation Summary

All lanes are merged and pushed: hope-v2 `dev-2.3` and hope-v2-deployment `main`, rolled out on dev on 2026-11-08 (see Dev rollout).

| Lane | Merge | What landed |
|---|---|---|
| I inventory | `adf3c4818` | `core/gpu_inventory.py`: NVML device facts (physical index via `CUDA_VISIBLE_DEVICES`, UUID, name, total/used/free MiB); heartbeat v2 (`schema_version`, `gpu`, `reloading`) |
| S shape | `46992f4ca` + `d18670fac` | Built shape per engine; rolling re-warm on a shape change (swap when the budget holds both, else 503 `model_reloading` + Retry-After 5, drain, rebuild); pinned engines re-warm on refresh; failed rebuild → absent, no retry until the shape changes; `hope_vllm_engine_rewarms_total{result}` |
| U vLLM 0.33.0 | `df76d0610` + `14157d44f` | FROM `vllm/vllm-openai:v0.33.0@sha256:d825baf9…` (Python 3.12, CUDA 13.0.2, torch 2.14); `fp8` → `fp8_per_tensor`; #57035 needs no change (pinned by a test); Layer 0 checks the base's certifi/uv floors |
| G gateway | `f54eba104` + `1e1014591` + `af5390ade` | Heartbeat v2 reader, DCGM join → `cards`; `GPU_CAPACITY_EXCEEDED` / `GPU_INVENTORY_UNAVAILABLE`; reservation save checks (`VRAM_BUDGET_EXCEEDED`, bounds 80 GiB / 1024 seqs); `PUT/DELETE vllm/pools/:pool`; `GET/PUT vllm/placement` with the GitLab MR flow and status record; descriptors `vllm.capacity.headroomGiB`, `vllm.placement`, `vllm.placement.repo`, `.servicePools`, `.status`, vault-kv `vllm.placement.gitlabToken`; **`managedBy`** makes `vllm.pools` and `vllm.placement` writable only by their services |
| C console | `510e8c13e` | GPU cards, pool form, placement editor with lifecycle stepper, Serving tab bounds/refusals, desired-vs-built reloading watch, registry points to the pools panel |
| D deployment | `c31a7d2` (deployment repo) | `components/vllm-instance`, generated `overlays/dev/vllm/{index, asr-gpu0}` per C-4; Service per pool by `vllm.hope/pool`; `hope-vllm-asr` → `hope-vllm-asr-gpu0` |

**GPU proof (lane U, `ssh gpu` GPU0, vLLM 0.33.0 against 0.30.0):** ml WER/CER 0.403/0.308 vs 0.406/0.317 (same 9 clips flagged truncated); short sets 15/15 identical; en 0.076/0.032 on both; 53.1 vs 52.6 audio-s/s at N=64, engine peak 6113 MiB; Cohere 0.011, 3/3 identical; AC-5.1 cases pass. Evidence: `evidence/lane-u/results.md`.

**Stage ③ (2026-11-08, merged `dev-2.3`, base `5d0732a60`):**
- turbo build/lint/typecheck: all green.
- Tests: the first turbo run had test failures in applications, api and admin-console. Run on their own, all pass: applications 24 882, api 6 013, admin-console 6 908.
- A second turbo run with the full log: applications and api green; 3 admin-console tests failed, two `ai-providers` timeouts (5000 ms) and one Settings registry screen element wait. Those two files pass on their own 3 runs out of 3. They are load-sensitive tests unrelated to this ticket, not regressions.
- vllm pytest 479; vllm mypy clean (36 files); stt unit 4 557.
- `api:openapi:check`, `api:portal:check` (838 admin ops), `gen:admin:check`, `env:sync --check`: all OK.
- Deployment repo: all six overlays render, kubeconform 0 invalid, every repo check passes.

**Lane T and follow-ups (2026-11-08):**
- The GitLab token is managed by a platform admin: the SYSTEM-only `AiProviderConnection(deployment, gitlab)`, in the console under AI providers → Deployment repository (GitLab). It carries base URL, project, environment, a write-only token encrypted with Vault Transit, an enabled toggle and Test connection, which checks the token is active, its `api` + `write_repository` scopes and that the project is visible. This replaces the operator-seeded vault-kv secret and `vllm.placement.repo`. Commits `42eae0010`, `6ff46fa91`.
- Security: the harness `provider-credential` route resolves only `llm`/`embeddings`/`vector` (`9f6e5761c`); the deployment and model-registry tokens are not readable with the harness service token.
- BUG-101: the first image build failed the console's no-environment-host guard. The cause was the GitLab placeholder `https://git.taphuynh.dev` in client code. The connection now ships empty and disabled, the placeholder and example are neutral, and a new client-source guard test fails on any environment host (RED on the old placeholder). A local `next build` plus the Dockerfile grep confirm it clean (`6ff46fa91`).

**Dev rollout (2026-11-08):**
- Pipelines: #1630 failed (`build-admin-console`, BUG-101 above). Its Trivy scan jobs also failed to download the vulnerability DB from `mirror.gcr.io` (timeout, infrastructure, not code). #1632 (`6ff46fa91`) promoted: deployment `225704c`, vLLM `sha256:c24383f3…`, api `sha256:b99ca8ff…`.
- `hope-vllm-asr` → `hope-vllm-asr-gpu0` (Argo). The new pod runs **vLLM 0.33.0** and reloaded the pinned ml-en model by itself in **75 s**; GPU0 5054 MiB.
- In-cluster transcription on 0.33 (STT pod → `hope-vllm-asr:8867`, `cardiology_consult_01.wav`): **200 in 0.53 s**, decode 382 ms (0.30: 419 ms), same text, no truncation.
- Console on dev, light and dark themes:
  - GPU cards show both RTX 2000 Ada cards with live total/free, the pool budget, other workloads now and 24 h peak, headroom and unreserved.
  - Placement reads "Placed on GPU 0 × 1 replica" and shows `PLACEMENT_CREDENTIAL_MISSING` with a link to the card.
  - Per model, desired against built shape: "5 GiB · 64 sequences · CUDA graphs — current".
  - The Deployment repository (GitLab) card renders "Not configured".
- Not run on dev: a full-page axe pass (the component tests carry axe assertions).
- UX follow-up: the GitLab card shows the generic provider "Ceilings" fields, which mean nothing for a Git token.

**Placement end to end on dev (2026-11-08, owner-chosen test: add the empty `default` pool on GPU1, then remove it):**
- The owner saved the GitLab token on the Deployment repository (GitLab) card. Test connection: "Connected — token active (expires 2026-12-08) with api and write_repository; arca/hope-v2-deployment is visible". The token expires on 2026-12-08 and must be renewed before then.
- Step 1, add (request `790cb8e4`): the console placement editor opened [MR !2](https://git.taphuynh.dev/arca/hope-v2-deployment/-/merge_requests/2), with exactly two files (index updated, `default-gpu1` created), the reason in the description and auto-merge on. Its pipeline failed on `dashboards`, a defect already on main: `sdk-clients.json` logs panel had no unit. Fixed on deployment main (`7eea77f`, `unit: none`). main was merged into the MR branch with no force-push and auto-merge re-armed; it merged as `6b2ad9c`. Argo started `hope-vllm-default-gpu1` (`CUDA_VISIBLE_DEVICES=1`), `2/2 Running` 36 s after merge; GPU1 +36 MiB (empty pool). The console GPU1 card showed the replica and "Pool default: 1 replica × 6 GiB".
- Step 2, remove (request `c83ae4f5`): [MR !3](https://git.taphuynh.dev/arca/hope-v2-deployment/-/merge_requests/3) deleted `default-gpu1` and updated the index; merged `67ad4ad`. Argo pruned the Deployment, and the console stepper reads Requested → Committed → Merged → Synced → Running, all done. The GPU1 card is back to "No vLLM replica on this card". `hope-vllm-asr-gpu0` on GPU0 was untouched throughout.
- Gap found and fixed (2026-11-08): request `790cb8e4` stayed "Merged — failed" after the CI cause was fixed by hand and the MR merged. A failed request with an MR now keeps following it: merged → `merged`; open with a passing or running pipeline → back to `committed` with auto-merge re-armed (GitLab cancels it on a failed pipeline). A closed MR, a still-failed pipeline, or a failure with no MR stays `failed`. Four tests, two seen RED.

**NOT RUN:**
- Docker image build and Trivy scan for 0.33.0: they run in CI on push.
- The console runtime check (rule 13): after the dev rollout.
- Placement end to end: it needs the GitLab token in Vault (owner action).

**Known gaps (follow-ups):**
- The vLLM view has no measured peak memory per engine.
- The settings catalog doesn't expose `managedBy`; the console lists the owned keys itself.
- A new pool needs its Service added to the deployment repo base by hand.
- promote-dev duplicates comments in `overlays/dev/kustomization.yaml` (6 MB).

## Change History

- 2026-11-08: ticket opened from the owner's review request after the TASK-1164 dev rollout. The code review and the vLLM release research are recorded above, along with the owner's first choices (console placement, rolling re-warm, 0.33.0 now).
- 2026-11-08: plan approved as recommended (see Approval); contracts C-3 and C-4 frozen.
- 2026-11-08: lanes I, S, U, G, C (dev-2.3) and D (deployment main) merged; follow-ups `d18670fac`, `14157d44f`, `1e1014591`, `af5390ade`; C-4 amended (`f01ee654f`); stage ③ run (see Implementation Summary).
- 2026-11-08: lane T (admin-managed GitLab connection), harness credential allow-list, BUG-101 fix; pushed both repos; dev rollout verified (vLLM 0.33.0, console screens, transcription).
- 2026-11-08: GitLab token set by the owner; placement proven end to end on dev (MR !2 add default@gpu1, MR !3 remove); deployment-repo dashboards defect fixed (`7eea77f`).
- 2026-11-08: failed placement requests recover when their MR merges or its pipeline runs again (auto-merge re-armed).
- 2026-11-08: recovery fix pushed (`4a59cba26`, `6e51b59cb`); promote-dev pinned it in deployment `756e032`. The `dell` node rebooted uncleanly mid-sync, leaving Redis crash-looping on a corrupt INCR AOF (`appendonly.aof.330.incr.aof`) and Argo's repo-server refusing connections. With owner approval, the AOF was backed up to `/data/aof-backup-20261108` and fixed with `valkey-check-aof --fix` (pod `hope-redis-aof-repair-20261108`, 12:18 UTC; afterwards all AOF files valid, 4108 keys in the base). Argo then synced `756e032` (Succeeded, 13:26 UTC). Verified at 15:02 UTC: api, checkpoint-worker and model-publisher run api digest `1118ee1c…` and report version `6e51b59c`; harness, harness-worker and console are on their pinned digests; the gateway health check returns 200; a live STT streaming session persisted its transcript at 14:54 UTC, so no STT restart was needed. The only OutOfSync item is the PreSync `hope-db-migrate` Job, removed by its 1 h TTL, which is expected.
- 2026-11-11: outdated test expectation corrected. `config-plane-seed.test.ts` still listed `deployment:gitlab` among the SYSTEM rows enabled on day one, but BUG-101 (`6ff46fa91`) ships that row empty and disabled on purpose, so no environment host is in the seed or the console bundle. The seed is right; the expectation was removed with a comment saying why. No other test, fixture or doc expects it enabled. Requested by the owner through the TASK-1176 session (its D-4).
