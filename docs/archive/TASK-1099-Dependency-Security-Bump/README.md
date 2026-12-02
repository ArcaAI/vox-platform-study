# TASK-1099 — Dependency security bump (Oct 2026)

**Status:** Completed (Waves 1–4 done; full e2e green) · **Type:** infrastructure / security · **Branch:** `dev-2.3`

## Summary
`pnpm audit` (2026-10-25) reports **10 critical / 30+ high** advisories; `pip-audit` over `uv.lock` reports 14 vulnerable Python packages.
The urgent items are **three unauthenticated Next.js RCEs** in `admin-console` (16.3.4 → ≥16.4.1), plus proxy-addr, handlebars, shell-quote, dompurify, storybook.
Almost everything is fixable with patch/minor bumps or `pnpm.overrides` for transitives — no breaking majors needed for security.
Plan: 4 waves, security-first, each wave its own commit with gates green. Next step: owner approves → Wave 1.

## Requirement Analysis
Review all JS/TS (pnpm) and Python (uv) dependencies, cross-reference current advisories, and produce an ordered, low-risk bump plan. Container base images and the deployment repo are listed but out of scope for code changes here.

## Current State Evaluation (evidence: `pnpm audit --json`, `uvx pip-audit -r <uv export> --no-deps --disable-pip`, `pnpm outdated -r`)

### Critical — JS
| Package | Have | Fix | Advisory | Exposure |
|---|---|---|---|---|
| `next` | 16.3.4 | **≥16.4.1** | GHSA-2464-fhr4-w9xw (RCE, Image Optimization), GHSA-673q-mjm6-r5xr (RCE, `use cache`), GHSA-vcvr-r3jv-pc5j (RCE, `next/og`), + SSRF GHSA-cjq9-62q9-8jv4, DoS GHSA-p3m5-59mp-jv5r | **Prod, internet-facing via cloudflared** — highest priority. Note: rule 13 floor "≥16.3.3" is now stale |
| `proxy-addr` (transitive, express) | <2.0.8 | 2.0.8 | GHSA-jqcg-44mw-7w3h IP spoofing (trust proxy) | API gateway — affects rate-limit / IP-based logic behind Traefik |
| `handlebars` | 4.7.9 | 4.7.10 | GHSA-p8wg-…, GHSA-8r5x-… JS injection | `@arcaai/tools` (codegen, dev-time) |
| `shell-quote` (transitive) | <1.11 | 1.11.0 | GHSA-pqg4-j6r4-53mv cmd injection | dev tooling |
| `dompurify` (transitive) | ≤3.4.16 | 3.4.17 | GHSA-cg2g-xh64-v4q7 sanitizer bypass | UI (markdown/mermaid render of AI output) |
| `storybook` + `@storybook/*` | 10.6.0 | 10.6.3 | GHSA-f2ph-cmg5-wxc8 | dev server only |

### High — JS (selected)
`@nestjs/microservices` <11.2.5 (GHSA-m8vh, GHSA-96h4) · `body-parser` <2.4.0 · `compression` 1.8.1→1.8.2 · `multer` <2.5.0 (DoS, upload routes) · `undici` 6.x/7.x/8.x (TLS bypass GHSA-w293-vg96-wgc3, DoS) · `follow-redirects` 1.16.1 (credential leak) · `@azure/msal-node` ≥7.1.0 · `@grpc/grpc-js` 1.14.5 (OTel exporter) · `nodemailer` ≥10.0.6 · `sharp` ≥0.35.5 (librsvg) · `zod` ≥4.6.6 (memory exhaustion — validation of untrusted input) · `deepmerge-ts` ≥8 · `vite` ≥8.2.4 · `happy-dom` ≥21.0.4 · `brace-expansion`, `source-map-js`, `launch-editor` (dev).
Moderate/low: `vitest` family 5.0.0→5.0.5, `ip-address`, `fast-uri`, `js-yaml`, `esbuild`, `katex`, `serialize-javascript`, `@ai-sdk/provider-utils`.

### Python (`uv.lock`)
| Package | Have | Fix |
|---|---|---|
| `pillow` | 12.3.0 | 13.0.0 (≈20 CVEs; **major** — check text/nlp/harness OCR paths) |
| `torch` | 2.8.0 | 2.10.x+ (5 advisories; must match CUDA images + vLLM pins — own lane) |
| `cryptography` | 48.0.1 | 50.0.0 |
| `filelock` | 3.32.3 | 4.2.1 (major) |
| `httpx2` | 2.10.0 | 2.12.0 |
| `urllib3` 2.8.0 · `certifi` 2026.10.19 · `fsspec` 2026.6.0 · `opentelemetry-api` 1.45.1 · `setuptools` 84.1.0 | | patch/minor |
| `python-jose`, `ecdsa`, `diskcache`, `accelerate` | | **no fix published** — evaluate removal/replacement (`python-jose` → `joserfc`/`pyjwt`; `ecdsa` is a jose dep) |

Note: pip-audit could not resolve `rapidocr-onnxruntime==1.4.4` from PyPI in a resolving run — confirm its index source.

### Housekeeping (non-security)
~150 outdated packages, mostly patch/minor: Prisma 7.10.1, React 19.3.1, Radix minors, Playwright 1.64, ESLint 10.13, AWS SDK, TanStack. `prom-client` is **deprecated** upstream — pick a successor (separate ticket).

## Implementation Plan
Every wave: branch off `dev-2.2`, bump, `pnpm install` / `uv lock`, run gates, commit; orchestrator owns `pnpm install`/`uv lock` (rule 14). `packages/ui` tests only for wave touching ui.

**Wave 1 — prod-exposed criticals (same day)**
- `next` → 16.4.3 + `@next/eslint-plugin-next` 16.4.3; update rule 13 floor to "≥16.4.1".
- `pnpm.overrides`: `proxy-addr ≥2.0.8`, `body-parser ≥2.4.0`, `undici` (per major line), `follow-redirects ≥1.16.1`, `dompurify ≥3.4.17`.
- Direct: `@nestjs/*` ≥11.2.5, `compression` 1.8.2, `multer` ≥2.5.0, `zod` ≥4.6.6, `sharp` ≥0.35.5, `nodemailer` ≥10.2.1, `@azure/msal-node` ≥7.1.0.
- Gates: `pnpm --filter @arcaai/admin-console build lint test`, `pnpm api:build`, `pnpm test:unit`, `pnpm test:e2e` (RESET_DB=false), manual check of image optimization + `next/og` routes; then `pnpm audit --audit-level high` must show no prod-path highs.

**Wave 2 — Python security**
- `cryptography`, `urllib3`, `certifi`, `httpx2`, `fsspec`, `opentelemetry-*`, `setuptools`, `filelock` 4 → `uv lock`; `pnpm {text,nlp,guardrail,harness,tts,stt}:test`.
- `pillow` 13 as a separate commit (major; run OCR/attachment tests).
- `python-jose` replacement — scope check first (grep usages); may become its own ticket.

**Wave 3 — dev/test tooling**
- `storybook` + addons 10.6.3, `vitest` family 5.0.5, `vite` ≥8.2.4, `happy-dom`, `handlebars` 4.7.10, overrides for `shell-quote`, `brace-expansion`, `source-map-js`, `launch-editor`, `esbuild`, `fast-uri`, `ip-address`, `js-yaml`.
- Gates: `pnpm verify`, `pnpm --filter @arcaai/ui test` (this wave touches ui), `gen:*:check`.

**Wave 4 — housekeeping minors (batched by area)**
- Prisma 7.10.1 (`db:generate` + gen checks), React 19.3 / Radix minors (ui + console, both themes), Playwright 1.64, ESLint/turbo, AWS SDK, TanStack, etc.
- Out of this ticket: `torch` 2.10+ (coordinate with GPU images + `apps/vllm`), `prom-client` replacement, base-image digests (`hope-python-base`, node), and deployment-repo promotion.

**Verification criteria:** `pnpm audit --prod --audit-level high` = 0; `pip-audit` lists only no-fix items with documented acceptance; all layer gates green; image builds green in CI; dev cluster smoke test after `promote-dev`.

## Implementation Summary

### Wave 1 — done on `dev-2.3` (2026-10-25)
Direct: `next`/`@next/eslint-plugin-next` 16.4.3 · `@nestjs/{common,core,microservices,platform-express,platform-ws,websockets,testing}` ^11.2.8 · `zod` ^4.6.7 · `compression` ^1.8.2 · `nodemailer` ^10.2.1 · `@azure/msal-node` ^7.1.1 (5→7; Graph integration checked against 7.1.1 types, no code change) · `sharp` ^0.35.5 · `handlebars` ^4.7.10.
Overrides (`pnpm-workspace.yaml`): `proxy-addr` 2.0.8, `body-parser` ^2.4.0, `follow-redirects` ^1.16.1, `@grpc/grpc-js` ^1.14.5, `source-map-js` ^1.2.2, `multer` 2.5.0, `undici` 6.29.1 / 7.30.1 / 8.12.3, `dompurify` 3.4.17, `brace-expansion` 1.1.21 / 2.1.7 / 5.0.12.
Rule 13 Next.js floor raised to 16.4.1.

Evidence:
- `pnpm audit --prod`: before 10 critical / ~30 high → after **0 critical / 2 high** (accepted residuals below).
- `turbo build` api… + admin-console: 18/18 successful.
- `@arcaai/applications test`: 1619 files / 20827 tests passed.
- `@arcaai/api lint`: 0 errors (77 pre-existing warnings); `@arcaai/admin-console lint`: clean.
- `@arcaai/admin-console test`: 9 failed / 5561 passed — the **same 9 fail on a `dev-2.2` baseline worktree** (OCC-412 alert tests, domain-rail gate, workflow-studio composer/phi-mask): pre-existing, not Wave 1.
- `pnpm test:unit`: 1 failed / 36095 passed — `async-contract/run-protocol.test.ts` reads the missing `docs/implementation/TASK-1038-…/protocol-v2.md`: pre-existing.
- Not run: `pnpm test:e2e` (needs live test infra), runtime check of image optimization / `next/og` in a browser.

Accepted residual highs (no fix on their line): `deepmerge-ts` 7 via the `prisma` CLI (build-time only; needs Prisma upstream), `zod` 3.25.76 inside `puppeteer > chromium-bidi` (no 3.x fix; internal to the PDF renderer).

### Wave 2 — done on `dev-2.3` (2026-10-25)
- **2a** (`339586bfa`): `uv lock` upgrades — opentelemetry 1.44→**1.45.1** / 0.65b0→0.66b1, `httpx2`/`httpcore2` 2.10→**2.16.0** (text floor raised to `>=2.12.0`), `urllib3` 2.8.0, `certifi` 2026.10.23, `filelock` **4.2.4** (root `[tool.uv] constraint-dependencies`). `python-jose[cryptography]` **removed** from `apps/nlp` — declared but never imported — which also drops `ecdsa` and `rsa`.
- **2b** (`2aed2f76a`): `pillow` **13.0.0** (constraint floor); needed `fastembed` 0.8.0→0.9.1 (harness retrieval), whose 0.8 line capped pillow <13.
- Local `arcaenv` synced to the lock with `pip install` of the exact versions (+ `pip install -e apps/nlp --no-deps` to drop the stale jose requirement).

Evidence (all six suites, `pnpm <svc>:test`, run in parallel):
| Suite | Result |
|---|---|
| text | 2410 passed |
| nlp | 1227 passed |
| harness | 4816 passed (re-run after pillow + fastembed) |
| tts | 517 passed |
| stt | 12 failed / 4347 passed — **same 12 fail with the pre-Wave-2 versions reinstalled** (streaming-sessions e2e, readiness schema, `test_transcribe_diarization_failure_nonfatal`): pre-existing |
| guardrail | 4 failed / 1212 passed under the parallel run; `test_task987_observability.py` **passes alone (9/9)** — log-capture ordering, not a dependency break. Not re-checked against the old versions |

`pip-audit` after Wave 2 — blocked, not fixable by a lock bump:
| Package | Have | Blocker |
|---|---|---|
| `cryptography` | 48.0.1 | `presidio-anonymizer` 2.2.364 (harness[guardrails]) pins `<49`. Options: wait for presidio, or owner-approved `override-dependencies` |
| `fsspec` | 2024.12.0 | `nemo-toolkit` 2.7.x (stt[nemo]) pins `==2024.12.0` |
| `setuptools` | 81.0.0 | `torch` 2.12 pins `<82`; build-time only |
| `torch` | 2.8.0 | own lane (GPU images, vLLM) — out of scope |
| `accelerate`, `diskcache` | — | no fixed release published |

### Wave 3 — done on `dev-2.3` (2026-10-25)
Direct: `storybook` + `@storybook/*` ^10.6.3 · `vitest` + `@vitest/*` ^5.0.5 (all workspaces) · root `zod` ^4.6.7 · `happy-dom` ^21.0.4.
Overrides: `shell-quote` ^1.11.0, `launch-editor` ^2.14.2, `vite@^8` ^8.2.4, `serialize-javascript` ^7.1.3, `moment` ^2.31.0, `fast-uri` 3.1.9, `ip-address` 10.7.4, `js-yaml@^5` 5.4.1, `happy-dom` 20.11.2 → **21.0.4** (the old pin worked around a React Flow accessibility-tree regression; workflow-canvas suite is 97/97 on 21.0.4, comment rewritten).

Evidence:
| Gate | Result |
|---|---|
| `@arcaai/ui test` | 848 passed |
| `@arcaai/vox test` | 3518 passed |
| Storybook build (`--test`) | succeeded |
| `@arcaai/admin-console test` | 12 failed / 5558 — the 9 pre-existing + 3 (`ai-providers-screen` ×2, `settings-registry-screen`) that **pass alone (73/73)**: load flakes under the 4-way parallel run |
| `pnpm test:unit` | same 1 pre-existing failure (missing TASK-1038 `protocol-v2.md`) |
| `pnpm typecheck` (TS) | 36/36 |
| `typecheck:py` | 11 mypy errors in `apps/text` (`lane_admission.py`, `lmstudio.py`) — own-code typing (asyncio Task/Future, `**dict` kwargs); neither mypy nor those files changed in TASK-1099. Not baselined |

Still open after Wave 3 (`pnpm audit`, all deps): `deepmerge-ts` 7 (prisma CLI), `uuid` 8 via `exceljs` (fix is uuid 11, a major under exceljs), `katex` 0.16 via `@streamdown/math` (fix 0.18), `esbuild` 0.27 under vite (fix 0.28), `@ai-sdk/provider-utils` 4.0.5 via `@scalar` — all low/moderate or build-time; upstream releases needed.

### Wave 4 — done on `dev-2.3` (2026-10-26)
`pnpm update -r` (in-range minors/patches across every workspace — Prisma 7.10.1, Radix minors, TanStack, AWS SDK, ESLint 10.13, Playwright test 1.64, etc.) plus override moves `react`/`react-dom` 19.2.8 → **19.3.1**, `@types/react(-dom)` ^19.3.0.
Two holds:
- `@opentelemetry/api` held at **~1.9.1** (override + root devDependency): the update lifted it to 1.10.0, but the OTel instrumentations peer on `<1.10.0`.
- `@nestjs/throttler` held at **~6.5.0**: 6.7.1 changes the in-memory store's handling of `blockDuration 0` (it now blocks), which flips `window-only-storage.task993.test.ts` "DOCUMENTS the trap". The wrapper is still correct; whether to adopt 6.7 and rewrite that test is an owner call (rate-limit semantics).
Not moved (exact pins / own reasons): `shiki` 4.4.3 override, `@codemirror/*`, `playwright` (ui), and every cross-major (Nest 12, OTel SDK 3, motion 14, dotenv 18, …) — those need their own tickets.

Evidence:
| Gate | Result |
|---|---|
| `db:generate` + `gen:model/entity/factory:check` | no drift, schema coverage OK |
| `turbo build` (all) | 20/20 |
| `pnpm typecheck` | 36/36 |
| `pnpm lint` | 33/33, 0 errors (warnings pre-existing) |
| `@arcaai/ui test` | 848 passed |
| `@arcaai/admin-console test` (run alone) | the same 9 pre-existing failures, 5561 passed. A first run in parallel with `typecheck` failed 20 files with `Failed to resolve import "@arcaai/ui"` — typecheck rebuilds `packages/ui/dist` under the running suite; a race in my gate script, not a regression |
| `pnpm test:unit` | pre-existing TASK-1038 doc failure only, after the throttler hold (throttle suite 103/103) |
| `api:route-manifest` | regenerated, no diff |

### Stabilisation — e2e + every failing gate (2026-10-26)
Ran the API e2e suite, then fixed every failing test/gate, including those that predate TASK-1099 (baselined against a `dev-2.2` build). Work fanned out to worktree lanes (opus for admin-console, stt, and the two e2e passes; sonnet for text/contract/guardrail), merged into `dev-2.3` with gates re-run after each merge.

Product defects fixed:
- **Usage-outbox drainer stops after a Redis flush/restart** (`packages/applications/src/services/usageLedger/usage-outbox.processor.ts:102`): an unchanged interval was trusted as proof the BullMQ job scheduler existed; Redis has no persistence, so a restart/FLUSHDB stopped metering until the next API restart. It now re-checks `getJobScheduler()` on each settings refresh and re-registers. Unit test first; proven live.
- **Test env generator** (`scripts/generate-env-file.sh`): test mode now emits the Python services' own `<SVC>_REDIS_URL`, `HARNESS_API_BASE_URL`, `HARNESS_CLAIM_CHECK_*` — they read those, not `REDIS_URL`, so test runs wrote to the DEV Redis/MinIO/gateway. Test added (`scripts/__tests__/generate-env-file-test-overrides.test.ts`).
- Typing defects surfaced once the chain ran end to end: `apps/text` (lane_admission, lmstudio), `apps/guardrail` judge_protocols, `apps/harness` note_plan merge/coverage, `apps/tts` residency agent — no behaviour change.

Stale / non-hermetic tests corrected (each traced to the commit that intentionally changed behaviour): admin-console ×9 (TASK-1080/1092), stt ×14 (TASK-985/1003/1030, CORS opt-in, offline VAD, logger cache, real-data fixture skips without the dev gateway), API e2e ×12 (TASK-1094 OD-4, TASK-1056, TASK-1047 D1, TASK-1085, TASK-307 AC-17, OD-35, harness-reachable invoke, per-`beforeAll` session id), guardrail structlog leak, run-protocol doc path (`docs/archive/TASK-1038…`), vault-client pool test (`PRISMA_PG_MAX` from a local env file).

Final evidence (`dev-2.3`, all services up on the test stack):
| Gate | Result |
|---|---|
| API e2e (`RESET_DB=false`, full) | **1498 passed, 1 failed**, 79 skipped, 12 did not run (the failing test's serial block) |
| `pnpm test:unit` | 36104 passed + vault fix (11/11) |
| admin-console / ui / vox | 5570 / 848 / 3518 passed |
| text / nlp / guardrail / harness / tts / stt | 2410 / 1227 / 1216 / 4816 / 517 / 4396 passed |
| `pnpm typecheck:all` / `pnpm lint:all` | exit 0 / exit 0 |

**`agentic-policy.spec.ts` — fixed (9/9) once LM Studio runs locally.** Starting LM Studio was not enough: three more test-env gaps sat between the gateway and the model, all fixed in `scripts/generate-env-file.sh` (test mode) with tests in `scripts/__tests__/generate-env-file-test-overrides.test.ts` (15/15):
- `GUARDRAIL_DATABASE_URL` — guardrail's direct tenant-config read defaulted to the DEV Postgres (:5432) → every policy-version call 503.
- `GUARDRAIL_V2_GATEWAY_URL`, `TEXT_/NLP_/TTS_GATEWAY_URL`, stt's `API_GATEWAY_URL` — every service's control-plane client defaulted to the DEV gateway (:8868).
- `SEED_LMSTUDIO_BASE_URL=http://localhost:1234/v1` — without it the seed writes the k3s name `hope-lmstudio`, which does not resolve on a laptop, so the medical-scope judge 502'd. The seed is create-only, so the existing test-DB SYSTEM row was updated in place.
Local-only change: `.env.test` (untracked) got the lines the fixed generator now emits.

**Full e2e with LM Studio + every service up (2026-10-26):** 1491 passed, 6 failed — LLM-dependent specs ran for the first time. Resolved:
- **Product defect — compute samples billed only for the first tenant in a batch** (`apps/api/src/modules/consultation/harness-internal.controller.ts`): the worker's sample buffer is process-wide, but the intake set CLS from the first sample, so every other tenant's ledger write was refused and that CPU was never billed (7670 dropped on the test stack). Samples are now grouped and recorded per tenant; unit test first.
- Stale specs: Users sort (54 seeded users > page size), TASK-1012 canonical `text-generations/…/stream` path, stream-ticket test buffered a live SSE body.
Still red, not code: `task-959-compute:168/:223` pass alone but fail in the full suite because LM Studio JIT-loads `gemma-4-e2b-it-qat` at 8192 ctx shared across 4 slots (reproduced: "Context size has been exceeded") — remedy `lms load gemma-4-e2b-it-qat --context-length 32768 --parallel 10` as `scripts/dev-stack.sh` does. `task-959-workflow:228` ledger rows now land, but its `cpuSeconds` poll times out behind a usage-outbox backlog (~50 rows/s produced by ~130 orphaned live runs vs a 200-rows/30s drain) — a throughput follow-up, not part of this ticket.

**Final full e2e (2026-10-26, clean `test:db:reset` + Redis flush, every service + LM Studio at 131k ctx):** **1512 passed, 2 failed**, 66 skipped, 10 did not run. `task-950-invocation-identity:297` sent non-clinical text that the now-live medical guardrail correctly blocks → prompt made clinical (`331d20387`). `task-959-usage-surface:195` passes alone (6/6) and fails only under full-suite load — the usage-outbox drain throughput gap, handled on branch `task-1099-outbox-drain`. Earlier runs had accumulated ~130 orphaned live runs and dozens of tenants (RESET_DB=false runs); the reset cleared them. Note: `pnpm test:db:reset` alone seeds nothing unless `RUN_SEED=all` is set (as `scripts/test-setup.sh` and Playwright's global setup do).

**Usage-outbox drain throughput (2026-10-26, branch `task-1099-outbox-drain`):** the producer was not the problem — on the test DB each 200-row batch drained in about 1s (DISPATCHED rows land 200 per second-bucket), so the 200-rows-per-30s-tick CAP limited throughput (~6.7 rows/s vs ~50 rows/s produced). `UsageOutboxDrainer.drainUntilIdle` now drains batch after batch per tick, until a short batch (idle), a 20s budget (`DEFAULT_DRAIN_TIME_BUDGET_MS`, below the 30s interval), or a batch in which every row failed (no hot loop against a broken DB). The processor calls it. Producer-side aggregation was rejected: it would replace the per-activity idempotency keys (`harness:cpu:<session>:<run>:<activity>:<attempt>:CPU_SECOND`) with keys whose redelivery behaviour depends on flush composition, risking double billing. Every row still goes through `drainBatch`, so the idempotency keys, the shared insert+rollup transaction and the per-row tenant CLS are unchanged. Gates: `@arcaai/applications` 20832 passed; `@arcaai/api` 5504 passed.

**Orphaned live runs on the test DB:** 111 `WorkflowRun` rows were RUNNING (85 with trigger `consultation open` on `general-medicine-consultation`/`arcaai-gen-consultation`, the rest `api invoke` e2e fixtures), and Temporal had 99 running (87 `WorkflowInterpreter`, 11 `ConsultationLoopWorkflow`, 1 `HarnessDocWorkflow`). There were also 385 consultations OPEN, 42 PAUSED, 23 STOPPED and 3 RECORDING. Cause: e2e specs open consultations (which start a long-lived governing-workflow run) and never close them, and with `RESET_DB=false` each rerun adds more while the worker keeps them alive, emitting compute samples. That is the ~50 rows/s producer.

**GREEN full e2e (2026-10-26, `dev-2.3` @ 975c210e3, clean reset, every service + worker, LM Studio gemma 32k/parallel 10 + granite-guardian loaded with no TTL): 1522 passed, 0 failed, 68 skipped.** Fixed on the way:
- Outbox drain-until-idle merged from `task-1099-outbox-drain` (`e12a77c6f`).
- **Product:** agent NER invocation times the nlp hop, so a warm call reported as `inference_ms: 0` still bills compute (TASK-999 fallback, `b0c69fdc6`).
- **Product:** guardrail evaluation drainer recreates its Redis consumer group after a flush/restart instead of answering NOGROUP until restart (`e405d4595`).
- Test env: `NLP_WORKER_RECYCLE_AFTER_REQUESTS=0` — the test launcher has no supervisor, so nlp exited after 2000 requests and guardrail's breaker failed every screening closed (`975c210e3`).
- Specs: task-950 clinical probe text; prompt-inspector `test.slow()` for the live guardrail (`1ee04173e`, `331d20387`).
LM Studio note: models JIT-loaded with a TTL fall back to an 8k context; load them explicitly (`lms load … --context-length 32768 --parallel 10`, no TTL) before a full run.

## Change History
- 2026-10-30 — Closed. Not verified here: CI image builds, `promote-dev` dev-cluster smoke, browser check of Next image optimization / `next/og`. Follow-ups: `@nestjs/throttler` 6.7 adoption (owner call), `@opentelemetry/api` 1.10 once instrumentations allow, `prom-client` replacement, cross-majors (Nest 12, OTel SDK 3, …), `torch` 2.10+ with GPU images, base-image digests, e2e specs closing the consultations they open; upstream-blocked advisories: `deepmerge-ts` (prisma CLI), zod 3 (puppeteer), `cryptography` (presidio), `fsspec` (nemo), `accelerate`/`diskcache`. Worktree `task-1099-outbox-drain` removed after merge.
- 2026-10-26 — full e2e green with the drain fix merged; NER compute fallback, guardrail outbox NOGROUP self-heal, test-env nlp recycling off.
- 2026-10-26 — usage-outbox drain-until-idle per tick (CPU billing lag); orphaned test runs inventoried.
- 2026-10-26 — e2e run + stabilisation: drainer self-heal, test-env generator, typing fixes, stale/non-hermetic tests across 7 suites.
- 2026-10-25 — Wave 3 applied (dev/test tooling); happy-dom pin lifted to 21.0.4.
- 2026-10-25 — Wave 2 applied (2a security lock bumps, 2b pillow 13); python-jose removed as unused.
- 2026-10-25 — plan drafted from audit run.
- 2026-10-25 — `dev-2.3` cut from `dev-2.2` (now frozen); Wave 1 applied (scope widened by handlebars, grpc-js, source-map-js, brace-expansion once `--prod` audit showed them on prod paths).
- 2026-10-26 — Wave 4 applied (in-range minors, React 19.3.1); OTel api and throttler held.
