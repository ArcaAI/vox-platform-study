# TASK-1113 — Bump `hope-lmstudio` to llmster 0.0.27-1; evaluate `@lmstudio/sdk` 2.1.0

**Status:** In Progress · **Type:** infrastructure · **Tier:** Major (risk flag: infra/deploy) · **Branch:** `dev-2.3`

## Requirement Analysis
Owner request (2026-10-31): update the LM Studio image to the latest llmster, and evaluate moving
the loader/agent's `@lmstudio/sdk` from 1.5.0 to 2.1.0 in the same ticket.

Acceptance criteria:
- **AC-1** Given the image build, when CI builds `hope-lmstudio`, then it fetches
  `0.0.27-1-linux-x64.full+cuda12.tar.gz` and its SHA-512 check passes (a CPU tarball still fails it).
- **AC-2** Given the built image, then the existing build gates still pass: CPU + CUDA engines are on
  disk, `hope-build-info.json` records `0.0.27-1`, and the loader/agent tests run inside the image.
- **AC-3** Given the pod on 0.0.27-1, then the boot loader's read-back reports every requested
  kvConfig field in force, `/lmstudio-greeting` passes the healthcheck, and readiness via
  `/api/v1/models` `loaded_instances[]` works.
- **AC-4** The SDK 2.1.0 evaluation ends in a recorded verdict (below) and an owner decision.

Out of scope: retuning context, parallel or KV-quant settings; removing the 0.0.23-specific
workarounds (they stay until re-measured on 0.0.27); mirroring the tarball (follow-up).

## Current State Evaluation
- `infrastructure/docker/lmstudio/Dockerfile:50-54` pinned `0.0.23-1` (SHA-512 `145d8444…`).
- The live installer (`https://lmstudio.ai/install.sh`, fetched 2026-10-31) sets `APP_VERSION="0.0.27-1"`.
  Its bundle-selection logic is unchanged: the same `+cuda12` driver floor of `550.54.14`, and the same
  `nvidia-smi` and `timeout` triggers. The install step is still `llmster bootstrap`, so the
  Dockerfile's install sequence needs no change.
- Published checksums for 0.0.27-1: `full+cuda12` = `c8f73512…0217e0`, CPU `full` = `58bcbb74…74d219`.
- Code comments citing 0.0.23-1 measurements. Keep these until re-measured:
  `packages/types/src/lmstudio-serving-profile.ts:303` (V-cache quantization needs flash attention),
  `packages/database/src/prisma/db_main/seed/ai-models/llm.ts:119` (load path),
  deployment repo `deployment/k8s/base/lmstudio.yaml:249` (no KV-quant flag on `lms load`).
- No official changelog was found for 0.0.24–0.0.27.

## SDK 2.1.0 evaluation (2026-10-31, measured, not read from docs)
The loader and agent bypass the typed SDK API. They use the raw port:
`client.llm.port.createChannel('loadModel', …)` plus `callRpc('listLoaded' | 'getLoadConfig' | 'unloadModel')`,
with a single `apiOverride` layer, `channel.onError.subscribeOnce`, and `Symbol.asyncDispose`.

| Check | 1.5.0 | 2.1.0 |
|---|---|---|
| `loadModel` / `listLoaded` / `getLoadConfig` / `unloadModel` endpoints, `apiOverride` layer | present | present |
| `client.llm.port.{createChannel,callRpc}`, `embedding.port`, `Symbol.asyncDispose` | present | present |
| `loadConfigToKVConfig` output for the 7 keys `kvconfig.mjs:349-355` hand-writes | 5 of 7 (no `numParallelSessions`, no `offloadKVCacheToGpu`) | **all 7, identical names**; `numParallelSessions` is now emitted natively |
| `gpuSplitConfig.strategy` union | no `"tensor"` (npm copy) | includes `"tensor"`, which matches the copy vendored in llmster (`kvconfig.mjs:108`) |
| `LLMLlamaCacheQuantizationType` | 8 values | the same 8 values |
| New in 2.1.0 | — | emits `llm.load.{llama,mlx,yuzu,vllm}.autoFit=false` alongside an explicit `gpu`; `apiToken` option; **reads `LM_API_TOKEN` from env and throws if the value is malformed** |
| Runtime deps | lms-isomorphic 0.4.6 | lms-isomorphic 0.5.0, same zod/chalk/ws |
| In-image test suite (`node --test loader/*.test.mjs agent/*.test.mjs`) + import checks, scratch copy | 203 tests: 195 pass / 0 fail / 8 skipped | **the same: 195 / 0 / 8** |

The test suite runs against fakes, so it proves only that the code imports and that the pure logic is
unaffected. It does not prove wire compatibility with the daemon.

**Verdict: compatible. Recommended, as a separate commit on this ticket and verified in the same pod
rollout as the llmster bump.** SDK 2.0.0 was released on 2026-09-21, after 0.0.23-1, so 2.1.0 is the
SDK generation that ships alongside the 0.0.27 daemon. Two watch items:
1. **`autoFit`.** The 2.x converter explicitly turns `autoFit` off whenever a GPU placement is given.
   That suggests newer daemons may auto-fit by default, which would override our explicit
   `offloadRatio` and `gpuSplitConfig`. The loader does not send `autoFit`. This is a risk of the
   **0.0.27 daemon** whether or not the SDK is bumped. On the pod, check `getLoadConfig` and
   `lms ps`/`nvidia-smi` placement. If auto-fit is active, add `llm.load.llama.autoFit=false` to
   `kvconfig.mjs` (it is a key the 2.1.0 SDK itself emits).
2. **`LM_API_TOKEN`.** Nothing sets it today (checked: entrypoint, loader, agent, Dockerfile,
   `base/lmstudio.yaml`). If anyone adds it for HTTP auth, it must be a real `sk-lm-…` token, or
   every SDK connection throws.
No code change is required to adopt 2.1.0 beyond `loader/package.json` and the lockfile. The raw-port
design stays: the GPU-0-falsy `priority` problem `sdk-channel.mjs:9` cites was not re-tested.

## Implementation Plan
1. Dockerfile pins + checksum comment → 0.0.27-1; README notes that the facts table is unre-measured. **Done.**
2. (OD-1, approved) `@lmstudio/sdk` 1.5.0 → 2.1.0: `npm install --save-exact` in
   `infrastructure/docker/lmstudio/loader`; update the version citations in `kvconfig.mjs`. **Done.**

### Decisions
| ID | Date | Approver | Decision |
|---|---|---|---|
| OD-1 | 2026-10-31 | owner (chat) | Adopt `@lmstudio/sdk` 2.1.0 in this ticket, applied to the loader's `package.json`, lockfile and `kvconfig.mjs` citations, and verified in the same pod rollout as llmster 0.0.27-1. The raw-port design is unchanged. |
3. Gates: stage ② = the in-image `node --test` suite (also run locally). Stage ③ = the CI `hope-lmstudio`
   build + `verify-lmstudio-runtime`, then a `promote-dev` rollout and the AC-3 pod checks
   (greeting, load read-back, `loaded_instances[]`, CUDA engine selected, `autoFit` placement).

Test-impact map: no TS/Python test references the llmster version. `loader/*.test.mjs` and
`agent/*.test.mjs` are unchanged and pass on both SDKs. The comments pinned to 0.0.23-1
(listed above) stay until re-measured.

## Implementation Summary
- `infrastructure/docker/lmstudio/Dockerfile` — `LLMSTER_VERSION`/`ARTIFACT`/`SHA512` → 0.0.27-1; bundle-checksum comment refreshed.
- `infrastructure/docker/lmstudio/README.md` — note on the measured-facts table.
- `infrastructure/docker/lmstudio/loader/package.json` + `package-lock.json` — `@lmstudio/sdk` `2.1.0`
  (exact), which pulls in `@lmstudio/lms-isomorphic` 0.5.0.
- `infrastructure/docker/lmstudio/loader/kvconfig.mjs` — citations updated: the
  `numParallelSessions` note, `LLMLlamaCacheQuantizationType` → 2.1.0 `index.d.ts:3910`, and the
  `gpuSplitConfig.strategy` note (npm 2.1.0 now declares `"tensor"`, `index.d.ts:3020`).
- Left on purpose: the historical 1.5.0 references in `sdk-channel.mjs:10`, `load.mjs:52`,
  `kvconfig.test.mjs:13`, `README.md:83,91` and `Dockerfile:214`. They describe why the raw port
  was chosen and what was measured at the time.

Gate evidence, stage ② (2026-10-31, primary checkout, Node v24.12.0, SDK 2.1.0 installed). These are
the same commands as the Dockerfile's in-image test step:
```
$ node --test loader/kvconfig.test.mjs loader/sdk-channel.test.mjs 'agent/*.test.mjs'
ℹ tests 203
ℹ pass 203
ℹ fail 0
ℹ skipped 0
OK: residency agent imports
OK: loader unit tests pass and @lmstudio/sdk resolves
$ npm ci --omit=dev --dry-run   ->  up to date
```
In the repo, 0 tests skip because the contract-parity tests find their fixture. Inside the image, that
fixture is outside the build context, so 8 skip, the same as before.

Stage ③: NOT RUN. The image is CI-only (proprietary binary, CUDA base) and nothing has been pushed.
It needs the CI `hope-lmstudio` build, `verify-lmstudio-runtime`, `promote-dev`, and the AC-3 pod
checks, including `autoFit` placement.

## Change History
| Date | Change |
|---|---|
| 2026-10-31 | Ticket opened. llmster pinned to 0.0.27-1 (checksums verified against the vendor). SDK 2.1.0 evaluated: compatible, recommended. |
| 2026-10-31 | OD-1 approved: SDK 2.1.0 applied to the loader, citations updated, in-image suite 203/203 green locally. Awaiting CI build + pod verification. |
