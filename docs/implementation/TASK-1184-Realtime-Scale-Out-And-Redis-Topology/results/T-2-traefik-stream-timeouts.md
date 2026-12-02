# T-2: SSE and WebSocket past 60 s through Traefik on dev

## Summary
- **PASS.** On the dev path (Cloudflare → cloudflared → k3s Traefik 3.6.9), a WebSocket and an SSE stream that carried a 15 s heartbeat both lived past 12 minutes (720 s and 736 s). Nothing closed near 60 s or near the 600 s `readTimeout` (T-1).
- **An idle stream is cut after about 125 s.** That happens at the edge (Cloudflare or cloudflared), not in Traefik: inside the cluster, an idle SSE stream through Traefik stayed open for 400 s.
- HOPE's own streams stay under that limit: SSE heartbeats every 15 s (`workflow-sandbox-stream.service.ts:12`), and the STT socket pings every 20 s (`sttStreaming.wsPingIntervalMs`, default `20_000` in `packages/applications/src/services/settings-registry/descriptors/stt-gateway.descriptors.ts:255`).
- **Next:** keep any new stream's heartbeat well under 100 s and `readTimeout` bounded (T-1). The STT ping is now capped at 90 000 ms on write (F-T2-3).

## Method (2026-11-30, 04:32–04:54Z)
- **Probe:** `T-2-raw/probe.yaml`. A throwaway `t2-probe` namespace held `traefik/whoami:v1.10.3` (WebSocket echo) and a 30-line Python SSE server. An IngressRoute (priority 10000) and a stripPrefix Middleware put both on `api-dev.taphuynh.dev` under a random 16-hex path. Unknown paths returned 404. The namespace was deleted after the run, and the path returns 404 again.
- **Why a probe, not `/ws/stt/stream`:** the STT socket needs a single-use ticket from an authenticated call (`stt-ws.gateway.ts` `handleConnection`), and SSE routes are tenant-scoped. Testing those needs a dev credential, which this check does not use. The probe follows the same network path, so it tests the same timeouts.
- **External run:** `T-2-raw/run.sh` and `ws.mjs` (Node 24 built-in `WebSocket`, curl for SSE). Four sessions ran together from the operator's Mac for 720 s:

| Session | Traffic | Result |
|---|---|---|
| `ws-hb15` | client message every 15 s, echoed | **Survived 720 s**, 47 sent and 47 echoed. Closed by the client |
| `sse-hb15` | server event every 15 s | **Survived**: 49 events, the last at t=736 s. Ended by curl's own `-m 750` |
| `ws-idle` | none | Closed at **t=125.4 s**, code 1006 (no close frame) |
| `sse-idle` | none (comment line at open only) | Closed at **t=126 s**, curl exit 92 (HTTP/2 stream reset) |

- **In-cluster control** (pod `curlimages/curl:8.11.1` in `t2-probe`, 04:46:43Z): an idle SSE stream to `traefik.kube-system.svc.cluster.local` with `Host: api-dev.taphuynh.dev` lasted **400 s** (curl `-m 400`, exit 28). Idle SSE straight to the backend Service also lasted 400 s.

## Findings
- **F-T2-1:** Traefik does not close hijacked WebSockets or long SSE responses at `readTimeout`. The heartbeat sessions outlived both the old 60 s default and today's 600 s. Raising `readTimeout` (T-1) was for uploads; streams did not need it. A bounded value is still right.
- **F-T2-2:** the edge closes a stream that is silent for about 2 minutes (125 s here; Cloudflare documents 100 s for proxied HTTP). It is not Traefik, because Traefik held the stream for 400 s inside the cluster. Its `idleTimeout` (180 s) is keep-alive time between requests, not time inside a response.
- **F-T2-3:** HOPE's heartbeats (15 s SSE, 20 s STT ping) sit far inside that limit. An admin who raises `sttStreaming.wsPingIntervalMs` above about 90 s would get edge closes every two minutes, which the resume path would hide. **Fixed 2026-11-30:** the descriptor's `validate` now refuses any value outside 1 to 90 000 ms on write (`stt-gateway.descriptors.ts` `wsPingIntervalProblem`), tested in `stt-ws-ping-interval-cap.descriptors.task1184.test.ts`.

## Not covered
- The real HOPE endpoints (needs a credential), browsers behind corporate proxies, and sessions longer than 12 minutes.
- What Traefik did before T-1 at its 60 s default: T-1 was already live and was not rolled back for this test.

## Raw
`T-2-raw/`: `run.txt` (all four sessions, 60 s liveness lines), `run.sh`, `ws.mjs` and `probe.yaml`, with the probe path redacted to `t2-REDACTED`.
