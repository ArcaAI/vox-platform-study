# TASK-1145: Redis subscriber survives an outage

**Status:** Review
**Type:** bugfix
**Merged:** into `dev-2.3` at `66c0a453d`, not pushed

## Requirement Analysis

TASK-1143 follow-up 2. `RedisSubscriberService` stopped reconnecting after 3 attempts, about 1.2 s. After a longer Redis outage that gateway process could not subscribe to anything until it restarted.

Fix: keep reconnecting with bounded backoff, subscribe existing channels again after a reconnect, and show the state in logs. Callers must behave the same while Redis stays up.

## Current State Evaluation

Reproduced before the fix with a real Redis stop and start: 5 of 7 tests failed, and the log read `Redis subscriber connection failed after retries`. The code review finding is confirmed.

How callers treated a completed channel, which is what `subscribeToChannel` returned while Redis was down:

| Caller | On a completed channel | Result during an outage, before the fix |
|---|---|---|
| `sseFromRedisChannel` without `endOnChannelComplete` | Stays open on heartbeats | Looks alive and never receives a frame |
| Tenant live stream (`endOnChannelComplete`) | Sends `resync` and ends | Client reconnects, and each attempt ended the same way until a process restart |
| Consultation job stream, transcription stream | End the stream | Ended early |
| Boot subscribers: secrets, app settings, tenant lock, rate-limit rules, live-documentation config | No completion handler | Channel lost for the life of the process |
| Live-documentation control channel | No completion handler | Lost for that session |
| Live-documentation owner reply | Answers `false` at once | The caller falls back at once. This one depends on the completion |

So a completed channel was the wrong answer for all of them except the owner reply.

## Implementation Plan

1. Failing test against a real Redis restart.
2. `retryStrategy` never gives up, with its delay capped.
3. The service, not ioredis, subscribes channels on each `ready`, from the channels that still have observers.
4. A subscribe during an outage holds the channel rather than completing it. The owner reply opts out.
5. Shutdown must not wait for a Redis that is down.

## Implementation Summary

| File | Change |
|---|---|
| `packages/applications/src/services/stt/realtime/redisSubscriber.service.ts` | The changes below |
| `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts` | The owner reply passes `ifDisconnected: 'complete'`, so it still falls back at once and not after its 5 s or 45 s timeout |
| `packages/applications/src/common/sse/redis-channel-sse.ts` | Comment on `endOnChannelComplete` corrected |
| `packages/applications/src/services/stt/realtime/__tests__/redisSubscriber.restart.live.ts`, `packages/applications/vitest.redis-restart.config.ts`, root `package.json` | Real-Redis suite, run with `pnpm test:redis-restart` |
| `packages/applications/src/services/stt/realtime/__tests__/redisSubscriber.service.test.ts` | Mock suite moved to the new contract |

Behaviour:

- **Backoff:** `min(attempt * 200 ms, 5 s)`, for as long as the process runs. The ceiling is `MAX_RECONNECT_DELAY_MS`.
- **Resubscribe:** one `SUBSCRIBE` on each `ready`, with `autoResubscribe: false`. A channel whose last observer left during the outage is not subscribed again.
- **During an outage:** existing observers stay open, and new subscribers get an open observable straight away. A channel only completes on shutdown, on `unsubscribeFromChannel`, or when no Redis is configured.
- **Shutdown:** `disconnect()` when down, because a queued `QUIT` could wait forever now that retries do not end.
- **Logs:** `connection closed` once per outage with the channel count, `reconnecting` per attempt with attempt, delay and channel count, `reconnected` with `outageMs` and channel count, `failed to resubscribe`, and a repeated connection error once per outage.

No API, schema or migration change.

### What this does not fix

- **Messages published during an outage are lost.** Redis pub/sub keeps none, and callers get no signal that there was a gap. A stream that is open across an outage resumes from the next message, so a job whose terminal event was published during the outage never ends that stream on its own. A Redis restart here also loses the replay buffers.
- **The console can look live during an outage.** A tenant monitor stream no longer ends with `resync` while Redis is down. It stays open on heartbeats, as a stream that was already open always did. After a restart the existing lowered-sequence check sends the `resync`.

## Gate Evidence

Real Redis stop and start. Before the fix, 5 of the 7 tests then in the suite failed, for example `Timed out after 20000 ms waiting for the channel to be resubscribed`. After the fix, against `hope-redis-test` on port 6380, created from `tests/docker-compose.test.yml` with no database involved:

```
REDIS_RESTART_CONTAINER=hope-redis-test REDIS_RESTART_PORT=6380 REDIS_RESTART_PASSWORD=test_redis_pass \
  npx vitest run --config vitest.redis-restart.config.ts
Tests  8 passed (8)
Duration  30.15s
message: 'Redis subscriber reconnected', outageMs: 4211, channels: 1
```

The test stack was down when this ran, so the container was created for the run and removed afterwards. A gateway left running on port 8968 connected to it during the run and was disconnected by each stop.

Also run on the branch: subscriber and caller unit suites 3433 passed, 4 skipped; API SSE teardown suite 2 passed; `@arcaai/applications` build and typecheck pass.

After the merge, in the primary checkout:

```
pnpm turbo run build lint typecheck test --filter='...@arcaai/applications' --continue
Packages in scope: @arcaai/api, @arcaai/applications
Tasks:    17 successful, 17 total
pnpm test:redis-restart (throwaway Redis)
Tests  8 passed (8)
```

NOT RUN: API e2e. No route or authorization changed, so the risk table does not require it, and the test stack was down.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Created, implemented on top of `dev-2.3` |
| 2026-11-04 | Restart suite run on port 6380: 8 of 8 passed |
| 2026-11-04 | Renumbered from TASK-1144, which another ticket had taken. Merged into `dev-2.3`, post-merge gates passed |
