# R3 Platform research (2026-11-02). Only URLs actually fetched are cited. [P] = practice is my inference, not stated by source.

## 1. Probes, degraded subsystems, 503
- Readiness failure only removes the Pod from Service traffic and never restarts it; liveness failure restarts. Readiness is for apps that "depend on external services after startup". The two probes are independent. https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/ (no date shown)
- AC: liveness never checks Redis or any shared dependency [P: a restart cannot fix Redis]. Readiness fails only when the pod cannot serve its primary function. [P] A shared dependency failing every replica at once empties the Service, so prefer per-feature degraded state plus a 503 on the affected routes over pod-wide unready.
- Retry-After on 503 is a delay in seconds or an HTTP date. Use it for a known outage window. https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After
- 503 body is RFC 9457 `application/problem+json` with a stable `type` URI per cause (e.g. `redis-unavailable`, `module-starting`). `detail` is human text and must not be parsed. Unknown extension members are ignored by clients. https://www.rfc-editor.org/rfc/rfc9457.html (July 2023)

## 2. Long HTTP behind Cloudflare
- 524 fires when the origin sends no response within 125 s. The proxy write timeout is 30 s and not adjustable. Remedies: status polling, or a DNS-only subdomain. Raising the read timeout is Enterprise only. https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/
- Async request-reply: validate first (400 on bad input), return 202 with `Location` and `Retry-After`. Status endpoint returns 200 with `status`, `createdAt`, `lastUpdatedAt`, and a problem+json `error` when failed. Use 303 on completion. Define retention and an `Expires` header. Support `Idempotency-Key`. Cancel via DELETE on the status resource. https://learn.microsoft.com/en-us/azure/architecture/patterns/async-request-reply (ms.date 2026-03-30)
- SSE: the client resends `Last-Event-ID`. The `retry` field (digits only) sets the reconnect delay. Any non-200 status or non-`text/event-stream` type permanently fails the connection, and 204 tells the client to stop. AC: send `id:` per event and replay from the ID after reconnect. Return 200 or 204 only. A 5xx during an outage kills `EventSource`, so use fetch-based SSE with explicit retry. https://html.spec.whatwg.org/multipage/server-sent-events.html

## 3. Single local LLM load
- Admission control and criticality: reject excess work gracefully but keep serving up to capacity. Shed the lowest criticality first. Propagate criticality downstream. https://sre.google/sre-book/handling-overload/
- Retry budget: at most 3 attempts per request and retries under 10% of requests per client, which caps amplification at about 1.1x. Retry only at the layer directly above the failing one. Honour an "overloaded, don't retry" signal. Client-side adaptive throttling rejects locally once requests reach 2x accepts (same URL).
- AC [P]: a bounded queue with a token-budget semaphore (prompt tokens + max output tokens against context), a queue wait timeout, then 429/503 with Retry-After. Classify errors: transient (timeout, 5xx, model loading) retryable with budget. Permanent (context overflow, 4xx) non-retryable.

## 4. Broker client resilience
- Circuit breaker states are closed, open and half-open (limited probes). Distinguish error types, expose state changes, and degrade by telling users rather than hanging. A 429/503 with a delay can trip the breaker immediately. Do not retry through an open breaker. https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker (ms.date 2025-02-05)
- AC [P]: a bounded connect or total deadline, then a user-visible `degraded` or `disconnected` state. A failed token exchange is a typed error (problem+json) surfaced in the UI, never swallowed or retried silently. JWT `iss`/`aud`/`exp` are validated (OWASP URL above).

## 5. Human-in-the-loop in workflows
- Temporal discourages workflow-level timeouts and says to use a Timer to act after a period. Model the HITL wait as a Timer racing a signal, with the outcome recorded explicitly as `approved|rejected|timed_out`. https://docs.temporal.io/develop/typescript/failure-detection
- AC [P]: the parent entity status is derived from, or written in the same transaction as, the workflow's terminal outcome. A reconciler repairs drift.

## 6. LLM safety classifier as gate
- A guardrail LLM is itself injectable and non-deterministic. Repeat tests, log every decision, and watch refusal-rate drift. Require human approval for consequential actions. Beware reviewer fatigue. https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html
- AC [P] (not from a source): cache the verdict keyed by sha256(normalized content + classifier/prompt version) so the same input gets the same verdict. A refusal returns a reason code and category. An appeal or override path is audited and tied to a role. A versioned medical-term allow-list runs before the classifier. Track false-positive rate.

## 7. Tenant-admin service accounts
- Google IAM: a dedicated single-purpose account per app. Users must not create keys for, impersonate, or edit policies of accounts more privileged than themselves (a scope ceiling). Grant access individually. Disable before delete. Log token issuance and impersonation. https://docs.cloud.google.com/iam/docs/best-practices-service-accounts
- GitHub: org owners can require approval, restrict, or cap lifetime (default 366 days) for fine-grained tokens. Expired tokens are blocked rather than revoked. https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization
- AC [P]: a tenant admin can grant only scopes they hold. Maximum TTL with rotation overlap. Secret shown once. Audit of create, rotate and revoke.

## 8. If-Match / ETag
- If-Match uses strong comparison (a weak `W/` ETag never matches). `*` is false when no representation exists. On mismatch return 412, and the client refetches, merges and retries. 428 (RFC 6585, taken from MDN's note rather than a fetched RFC 6585 page) requires a conditional request. https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/If-Match
- AC [P]: return 428 when If-Match is missing. Parse the version from the header before body validation, so a missing header (428) or stale version (412) beats body 422. Both are problem+json.
