# @arcaai/vox-node — Known Gateway Quirks

Gateway (`apps/api`) behaviours the Node SDK (`packages/vox-node`) deliberately surfaces rather than papers over. Read this before "fixing" a quirk in the SDK that belongs on the gateway.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [api-controller-inventory.md](./api-controller-inventory.md) · [`packages/vox-node/README.md`](../../packages/vox-node/README.md) · [`packages/vox-node/CHANGELOG.md`](../../packages/vox-node/CHANGELOG.md)

## Open quirks

| # | Gap | What the SDK does |
|---|---|---|
| **G4** | Idempotency is not uniform. `Idempotency-Key` is honoured on `internal/*`, the async summary body, selected consultation routes (documented on `ConsultationController`) and agent runs (the run id derives from it in `agent-run.service.ts`); coverage of every public sync write is not established. | Auto-retry never retries a sync POST that carries no idempotency key. |
| **G5** | Async-job status casing differs across two endpoints of the same workflow: `AsyncJobResponseDto.status` (`ConsultationController`) uses `pending\|processing\|completed\|failed`; `JobStatusResponse.status` ([`job.dto.ts`](../../packages/applications/src/services/consultation/jobs/dto/job.dto.ts)) uses `PENDING\|RUNNING\|COMPLETED\|FAILED\|CANCELLED`. Not a 1:1 mapping. | Types both faithfully and ships `isTerminalJobStatus()` ([`jobs.ts`](../../packages/vox-node/src/resources/jobs.ts)) that accepts both vocabularies. |
| **G6** | `JobStatusResponse` timestamps are declared `Date` server-side but cross the wire as ISO strings. | Types them as `string` — wire truth over declaration. |
| **G9** | `JobStreamEvent`'s union cannot be discriminated on `error` — a FAILED job also carries `error?: string`. | Discriminate on `status` instead. |

## Closed (kept so the G-numbers cited in changelogs still resolve)

| # | Was | Now |
|---|---|---|
| G1, G7, G11 | API-key scopes unenforced; `:*` category wildcards not matched; two SDK routes unscoped. | Scopes are enforced by `UnifiedAuthGuard` with boot audits ([api-controller-inventory.md](./api-controller-inventory.md#how-to-read-auth)). |
| G2 | No published OpenAPI document. | `apps/api/openapi.json` and `apps/api/route-manifest.json` are committed and cross-checked (`pnpm api:openapi:check`). |
| G3 | Webhooks never fired. | Delivery ships (`webhook-delivery.processor.ts`), signed with `X-Hope-Webhook-Signature: sha256=<hex>` over the raw body; the SDK ships `verifyWebhookSignature` and `signWebhookTrigger` (the trigger folds `X-Hope-Timestamp` into the HMAC for the 300-second replay window). |
| G8 | `PATCH :id/summary/:summaryId` had no OCC. | The route carries `@RequiresIfMatch()` and the service uses `updateWithVersion`; the SDK's `update(..., { ifMatch })` is now load-bearing. |
| G10 | No seeded API key could generate a summary. | SDK-type seeded keys carry `consultation:report:write`. |

## Gateway facts the SDK relies on

- **Service accounts reach the agent, workflow and consultation planes.** The invocation planes declare `svc:agent:*` / `svc:workflow:*` scopes; the realtime consultation routes declare `svc:consultation:session:{read,write}`, `svc:consultation:report:read`, `svc:tenant:context-schema:read` and `svc:workflows:execute`. An undeclared route is a deny-by-default 403 for both machine classes.
- **A machine names the clinician; it never becomes one.** `POST /consultations/open` takes `clinicianUserId`, required for a service-account caller and refused for a human one; it lands on `Consultation.doctorId`. Audit records the service account as the actor.
- **An STT streaming session is owned by the principal that opened it.** Ticket mint, refresh, WS handshake and close compare against that owner; another client — even in the same tenant — gets 404.
- **The live-summary SSE channel is multiplexed inside the JSON.** `GET :id/live-summary/stream` carries the whole-document snapshot, `section.patch` and `presummary` payloads, all as default `message` frames; the `event` field is in the payload, not the SSE frame.
- **Stream tickets are single-use.** STT: reconnecting means minting a fresh ticket (`POST …/stream/session/:id/refresh-ticket`) and sending `{type:'resume', sessionId, lastSeq}`; the server replays `seq > lastSeq` from a bounded buffer, so `resume_failed` / `buffer_overflow` is a real transcript gap. Workflow runs: `POST /workflows/{slug}/runs/{runId}/stream-ticket` gives a single-use ticket for `/ws/workflows`, which sends the same frames as the SSE route; a reconnect mints a new ticket and passes the last frame `id` as `lastEventId` (SSE uses `Last-Event-ID`).
