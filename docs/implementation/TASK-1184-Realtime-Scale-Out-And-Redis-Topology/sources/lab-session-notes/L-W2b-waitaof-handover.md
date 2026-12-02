# L-W2b (TASK-1184 W2b) — hand-over note, 2026-11-20

Branch `agent/task-1184-w2b-waitaof-32b850` (worktree `.claude/worktrees/task-1184-w2b-waitaof-32b850`), from `dev-2.3` @ `974feb47f`.
Nothing merged, nothing pushed. Lane report also in README §10.6.

## Deviation from the brief (measured, not assumed)
`WAITAOF` blocks the connection it runs on: on the test Redis (8.10.1), a PING queued behind
`WAITAOF 0 1 300` answered after 309 ms. "Same writer connection" and "never stall XADDs" cannot
both hold, so the wait runs on a sibling `command` connection after a probe `SET … PX 60000`.
Coverage is unchanged because `WAITAOF` covers the client's last write by GLOBAL replication offset
(`c->woff = master_repl_offset`), and the probe is written after the XADDs resolved. Two guards keep
that true: a writer reconnect (epoch) → `reconnected`; the probe on another server → `endpoint-mismatch`.
Mutation-checked: putting the wait back on the writer makes the integration "no stall" case fail
(`expected 409 to be less than 200`).

## RED → GREEN
- descriptors: `SettingsRegistry: unknown setting 'undefined'` → 5 passed
- tracker: `tracker.confirmDurable is not a function` (7 failed) → 7 passed
- redis-waitaof helper: `Cannot find module '../connection/redis-waitaof'` → 6 passed
- bridge wait: `service.waitForAudioDurability is not a function` (11 failed) → 11 passed
- gateway: `expected [ { type: 'audio_ack', seq: 2 } ] to deeply equal []` (9 failed) → 13 passed
- throttler: `createThrottlerBackend is not a function` (4 failed) → 4 passed
- integration (real Redis :6380, written after code; mutation check above): 6 passed, 0 `w2b-test` keys left

## Pre-existing, NOT this lane
`apps/api/.../integration/stt-ws.resume-any-pod.redis.test.ts` (W23 AC-1) times out on dev-2.3 since
W5b: it XADDs results to legacy `stt:result:<sid>` without a legacy `stt:session:<sid>` hash, so the
gateway reads `stt:{sid}:result`. One-line fix: use `sttStreamKeys(SID, 'tagged').result`. It also
leaked `stt:{w23-test-*}:result` keys (4 deleted from the test Redis today).
L-W2b: 85b39ae9c 43fac541a 3cccf60d6; report README §10.6
