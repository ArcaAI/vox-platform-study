# L-W5b (TASK-1184 W5b Cluster readiness) — hand-over, 2026-11-20

Branch `task-1184-w5b-cluster-ready` (worktree `.claude/worktrees/task-1184-w5b-cluster-ready-0437f6`), from `dev-2.3` @ 72b564fc8. Not merged, not pushed. Full write-up: ticket README §10.5.

## Gate ② (pasted)
- vitest related (95 changed TS files): Test Files 1710 passed / 14 failed; Tests 21896 passed / 6 failed. All 14 in packages/stt: "Failed to resolve import @arcaai/room" (no dist in a fresh worktree). After `turbo build --filter=@arcaai/stt^...`: packages/stt 20 files / 329 passed.
- pnpm stt:test: 5271 passed, 1 failed, 21 skipped. The failure is test_main SIGTERM: its subprocess imports hope_env from the PRIMARY editable install (no redis_keys yet). With the worktree py-env on PYTHONPATH: 11 passed. Clears after merge.
- py-env:test 151 passed; py-async-contract 44 passed; guardrail job_processor + endpoints 19 passed; harness interpreter suite 1471 passed (+ touched modules 137 passed).
- typecheck applications/api/async-contract/database ok; eslint on changed files 0 findings; ruff + mypy clean (mypy needs MYPYPATH=<worktree>/packages/py-env/src in a worktree).

## NOT RUN
- Integration suites with real Redis: lifecycle-tenant-stream, live-transcript (key literals updated), capture-lock.redis. Need test Redis (`pnpm infra:test:up`).
- e2e (queues.spec, super-admin-ops-surfaces producer prefix, auth-refresh): need `pnpm test:up:api`.
- No live Cluster: E-13 (W7) is the proof.

## Deploy notes
- Deploy apps/api BEFORE apps/stt and apps/harness (an old gateway only knows legacy names).
- Drain BullMQ queues before rolling W5b (new prefix bull:{<queue>}); runbook in README §10.5.
- W1 gap: apps/api throttle.module builds its own Redis from REDIS_URL (standalone only), not via the connection spec. The library keys are already tagged.
