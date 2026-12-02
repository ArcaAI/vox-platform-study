# L-W23 (TASK-1184 W2 + W3) — hand-over note, 2026-11-20

Branch `task-1184-w23-ack-resume` (worktree `.claude/worktrees/task-1184-w23-ack-resume-df34c6`), from `dev-2.3` @ `c3fe33d33`.
Nothing merged, nothing pushed. Lane report also in README §10.2.

Commits: 30bb5d3e8 (W2 server), 5f3e646d8 (W2 SDK + doc), 82554cce1 (W3 gateway store/drain),
a78f6efd4 (W3 STT ownership + 1013 capacity), 892c9ffb1 (AC-1 integration test, regression fix, README).

## RED → GREEN per area (test file → first RED line → GREEN)
- STT dedup OD-14 — `apps/stt/tests/unit/streaming/test_task1184_seq_dedup.py`: `assert [1, 2, 3, 2, 3, 4] == [1, 2, 3, 4]` → 2 passed
- descriptors — `settings-registry/__tests__/stt-gateway.descriptors.task1184.test.ts`: 6 failed → 23 passed (both descriptor files)
- gateway ack/shed/replay (AC-3, AC-6) — `stt-ws.gateway.audio-ack.task1184.test.ts`: `expected [] to deeply equal [ { type: 'audio_ack', seq: 3 } ]`, 10 failed → 12 passed
- bridge backlog probe — `streamingAudioBridge.backlog.task1184.test.ts`: `isAudioBacklogSaturated is not a function` ×3 → 3 passed
- maxPayload F-7 — `apps/api/src/__tests__/ws-adapter.max-payload.task1184.test.ts`: `Cannot find module '../ws-adapter'` → 4 passed
- browser SDK ring/1012/1013/default-on — `SttWebSocketClient.audio-replay.task1184.test.ts`: 9 failed → 11 passed
- vox-node ring/split/1012/1013 — `realtime-stt-socket.audio-replay.task1184.test.ts`: 7 failed → 8 passed
- protocol doc — `stt-socket-protocol.test.ts`: 5 failed → 14 passed (one outdated resume literal updated, reason in the test)
- W3 gateway AC-1/fencing/drain (unit, 2 gateways + store double) — `stt-ws.gateway.resume-any-pod.task1184.test.ts`: 7 failed (`expected { type: 'ready' } to match { fromSeq: 4 }`) → 9 passed
- bridge hand-over (beforeAck, PEL recheck) — `streamingAudioBridge.handover.task1184.test.ts`: 3 failed → 3 passed
- STT G-1..G-3 — `test_task1184_worker_ownership.py`: `'stt-ebec7502' != 'stt-hope-stt-6c9f8-x2k4q'`, sweep awaited 0 times, rebuilt a live session, loser rebuilt → 6 passed
- capacity → 1013 — `stt-ws.gateway.capacity-close.task1184.test.ts`: `sttCapacityRefusal is not a function` → 2 passed

## Gate ② (pasted totals)
- `vitest related <29 changed TS files> --run`: Test Files 1721 passed; Tests 21358 passed | 1 skipped. Re-run over the 5 files changed after it: 72 files, 864 passed.
- Impact-map extras: packages/stt reconnectRing 6 passed; admin use-live-stt-session 24 passed; reconnect-policy x4 + session-removal-retry 56 passed.
- `pnpm stt:test`: 5145 passed, 20 skipped. ruff + mypy clean on touched modules.
- typecheck applications/api/vox/vox-node/admin-console clean (admin needed `@arcaai/ui` built in the fresh worktree); eslint 0 findings on changed files.

## NOT RUN / open
- Integration suites (real Redis) RUN with the orchestrator's OK: 2 files, 10 tests passed (AC-1 two-gateway included); store
  suite mutation check (fence removed → FENCING case fails). 0 keys left under the w23-test prefixes. Run them with a config
  without `tests/setup/integration.setup.ts` (it resets the test DB before every test); they need only Redis.
- Merge note: `stt-gateway.descriptors.ts` (+4 sttStreaming.* keys) and README §10.2/Change History will touch the same files as L-W4.

## Follow-up round (orchestrator request, 2026-11-20)
Commits: 2f7138fb7 (G-4 hand-off), 50a6ef4fe (1012/1013 reason = {code, scope?, retryAfterSeconds}), aea52ff78 (undo prettier churn in L-SYN's test).
- G-4 RED (`apps/stt/tests/unit/streaming/test_task1184_drain_handoff.py`): `'IngestionConsumer' object has no attribute 'stop_at_boundary'`;
  `Expected 'stop_at_boundary' to have been called once. Called 0 times`; `SessionManager has no attribute '_handoff_session'`;
  `Expected 'streaming_session_finished' to not have been called. Called 1 times. Calls: [call(None)]`; peer chunk index `KeyError: 's1'` → 7 passed.
- 1013 shape RED: 4 gateway cases (`expected { reason: 'AUDIO_WRITE_FAILED' } to deeply equal { code: 'AUDIO_WRITE_FAILED' }`, drain `{code:'DRAINING'}`) + 1 docs case;
  capacity suite mutation-checked (old shape → fails) → GREEN.
- Gate ②: `pnpm stt:test` 5152 passed, 20 skipped; ruff/mypy clean; `vitest related` (4 changed sources) 72 files / 864 passed; SDK suites 11 + 8,
  docs 14, streaming dir 74 files / 796 passed; typecheck + eslint clean on api/vox/vox-node/admin-console; Redis integration re-run 10/10, 0 keys left.
- session_manager.py edits avoid L-W4's 4 hooks (my G-3 lease release moved off the line above `release_session_admission`); G-4 lives in
  `begin_drain`, two new methods, the recovery chunk restore and `remove_session(outcome=None)` (signature + the final metric guard).
