# TASK-1184 L-W5 — batch STT on Temporal (hand-over, 2026-11-20)

Branch `task-1184-w5-temporal-batch` (from `dev-2.3` @ `edd77f391`), worktree
`.claude/worktrees/task-1184-w5-temporal-batch-055d09`. Not merged, not pushed. Stops at gate ②.

## Design as built
- **Flag** `stt.batch.engine` (SYSTEM, enum, default `dramatiq`). The switch is the first line of
  `TranscriptionRealtimeService.dispatchDramatiqJob`; the Dramatiq body below it is untouched (byte-identical test).
- **Claim-check**: the workflow and activity payloads are ids only (`models.py`, `CLAIM_CHECK_FIELDS` pinned by test).
  The activity pulls `GET /internal/stt/jobs/:id/dispatch` (new route, tenant pin mandatory): row `resolvedSpec` +
  dispatch envelope, with the storage descriptor and voice profiles re-resolved live. A parity test proves the bundle
  equals the Dramatiq message, by kwarg name.
- **Python** `apps/stt/src/stt/transcription/temporal/`: `BatchTranscriptionWorkflow` (local activity records
  `transcription_timeout_seconds` → start_to_close), `transcribe_audio` wraps `_transcribe_file_impl` through
  `workers/run_hooks.py` (no hooks = Dramatiq behaviour). Heartbeat `{stage, chunk_offset, attempt}` at each stage/chunk +
  a 5 s loop; worker flush bound 10 s; heartbeat_timeout 60 s; RetryPolicy 4 attempts, 10 s→5 min, non-retryable =
  NON_RETRYABLE_EXCEPTIONS names + NOT_FOUND / RESOLVED_SPEC_REQUIRED / LANGUAGE_MODE_UNSUPPORTED / JOB_CANCELLED.
  Cancel → stop at next chunk boundary, CANCELLED, never retried. Worker shutdown → stop at chunk boundary, retryable.
- **Worker** `python -m stt.temporal_batch_worker` (StubBroker first, then `transcription/temporal/worker.py`): queue
  `stt-batch-<STT_BATCH_TEMPORAL_POOL>`, fixed activity slots = `resolve_worker_concurrency(worker_threads)`,
  graceful shutdown `STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS` (default 120).
- **Fairness** (gateway): job held in Redis (`stt-batch:{stt-batch}:*`, one hash tag), released round-robin, ≤
  `stt.batch.perTenantMaxInFlight` (tenant → SYSTEM, default 4 = placeholder) per tenant; fleet lock; Temporal down → stays
  held. Cap is NOT work-conserving and is soft during a retry backoff (FAILED reads terminal).
- **Reaper**: a stale PROCESSING job with envelope `engine: 'temporal'` → DEAD (+WORKER_LOST); Dramatiq rows unchanged.
- **Cancel**: `ResourceUpdated{status: CANCELLED}` on a TranscriptionJob → best-effort workflow cancel.

## Open / not done (read before W6)
1. Codec: STT has the envelope codec (harness v1 wire format) but NO Vault Transit client/AppRole. Encryption ON (default)
   refuses to start; OFF refuses outside local. W6 needs: AppRole for stt on `transit/datakey/wrapped/hope-temporal` +
   `transit/decrypt/hope-temporal`, and ideally the harness `VaultTransitClient` moved into a shared py package.
   Gateway start input is not encoded (ids only; decode passes plaintext through).
2. Chunk-level engine resume NOT implemented: a retry re-decodes; the checkpoint skips re-publishing chunks and skips
   everything when `completed`. Engine skip needs per-chunk persistence + diarization tracker state (biometric).
3. `scripts/generated/python-env-surface.json` already stale on dev-2.3 (TASK-1180 LOG_LEVEL); it scans only
   `stt.core.config.settings` + `stt.worker`, so the new `STT_BATCH_TEMPORAL_*` vars are not in `.env.sample` /
   `turbo.json#globalEnv`. Add `stt.transcription.temporal.client` to its ServiceSpec, then `env:python-surface && env:sync`.
4. `TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE` now read by the gateway too (not declared in BOOTSTRAP_ENV_SETTINGS, like STT_URL).
5. W6 manifest needs: Deployment per pool running `python -m stt.temporal_batch_worker` from the stt image; env
   `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `STT_BATCH_TEMPORAL_POOL`, `STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS`,
   `STT_BATCH_TEMPORAL_PAYLOAD_ENCRYPTION` + Vault bootstrap; terminationGracePeriodSeconds > graceful shutdown; GPU
   resources as the Dramatiq worker; KEDA Temporal scaler on `stt-batch-<pool>` (no scale-to-zero); gateway needs
   `TEMPORAL_ADDRESS` env + network policy to temporal-frontend:7233.
6. mypy: `apps/stt/src/stt/streaming/_runtime.py:258` union-attr error is pre-existing (file untouched).

## Update 2026-11-20 (gaps closed; dev-2.3 merged in as 0ef8f7d72)
- Codec: harness `VaultTransitClient` moved to `hope_env.vault_transit` (harness re-exports). STT
  builds it from `VAULT_ADDR`/`VAULT_CACERT` + new AppRole `hope-stt` (`STT_VAULT_ROLE_ID`,
  `STT_VAULT_SECRET_ID|_WRAPPED_SECRET_ID`). Mount/key are descriptors
  `stt.batch.temporal.transitMount|transitKeyName` (consumedBy stt); fails closed if unresolved.
- Chunk resume: `stt/transcription/decode_memo.py` wraps every ASR decode in batch_service
  (both per-segment sites + the full-audio call). Checkpoints in the tenant audio bucket under
  `checkpoints/jobs/<job>/decode/`, deleted by prefix after /complete (default MinIO only).
- Env: STT_BATCH_TEMPORAL_ADDRESS/NAMESPACE/GRACEFUL_SHUTDOWN_SECONDS removed (TEMPORAL_* shared;
  shutdown → descriptor `stt.batch.temporal.gracefulShutdownSeconds`). Manifest + env:sync regenerated.
- Infra to run (not run by me): recreate the dev/test Vault init sidecars so `hope-stt` exists
  (dev-init.sh/test-init.sh), then `scripts/refresh-vault-creds.sh` (dev) /
  `scripts/ensure-test-vault-creds.sh` (test) to mint STT_VAULT_* into .env.dev/.env.test.
  Cluster (W6): AppRole `hope-stt` with policy `hope-stt.hcl` in configure-app-auth.sh, wrapped
  secret id delivery to the worker pod.
