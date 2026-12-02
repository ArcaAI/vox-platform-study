# PHI-safe telemetry guardrails

Purpose: operator and developer reference for keeping PHI (transcripts, prompts, completions, summaries) out of metrics, traces and logs.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (text `TelemetryPhiGuardConfig`, `test_phi_safe_telemetry.py`) and `hope-v2-deployment` →
`deployment/k8s/base/observability/otel-collector-config.yaml`.
See also: [observability index](observability/README.md) · [python-logging-and-tracing.md](observability/python-logging-and-tracing.md) · [log-line-contract.md](observability/log-line-contract.md)

Contents: [1 Defense layers](#1-the-four-defense-layers) · [2 Collector allow-list](#2-otel-collector-allow-list-layer-3) · [3 Naming](#3-naming-conventions)

HOPE's telemetry plane (OTel traces/metrics/logs) is a **separate system** from the
usage ledger and from the HIPAA audit log. Telemetry exists to answer "is the system
healthy" — it must never carry clinical content. This page is the four-layer defense
that keeps it that way, plus the two naming conventions and the tenant-label rule
every new emitter (STT/TTS/NLP/guardrail/harness Prometheus counters, TEXT spans, gateway
proxies) must follow.

---

## 1. The four defense layers

No single layer is trusted alone — each is independently sufficient to catch the
failure mode the others might miss.

| # | Layer | What it does | Where |
|---|---|---|---|
| 1 | **`NO_CONTENT` pinned everywhere** | `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=NO_CONTENT` in every env file, enforced at process boot in production | `.env.sample` / `.env.dev` / `.env.test`; `apps/api/src/bootstrap/genai-content-capture-audit.ts`; `apps/text/src/text/core/config.py` (`TelemetryPhiGuardConfig`) |
| 2 | **Attribute allow-list** (not a deny-list) | Every `gen_ai.*` attribute a service is allowed to stamp is enumerated explicitly; anything not on the list fails CI | `apps/text/src/text/tests/unit/test_phi_safe_telemetry.py` |
| 3 | **OTel Collector allow-list** | An independent stage drops every span and metric attribute NOT explicitly allowed, even if a misbehaving library ignores layer 1 | Collector config ([§2](#2-otel-collector-allow-list-layer-3)); defense in depth for libraries that ignore the capture switch |
| 4 | **CI assertions** | The allow-list test above runs in `pnpm text:test` (and the `test-text` CI job); a new content-bearing attribute anywhere in the scanned tree fails the build before it ships | CI job `test-text` ([ci-gates.md](testing/ci-gates.md#test-stage)) |

### Layer 1 — why `NO_CONTENT` needs an explicit pin, not just a good default

OpenTelemetry's GenAI semantic-convention instrumentation already defaults to *not*
capturing prompt/completion content. The problem: the switch that controls this,
`OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`, is an **instrumentation-library
convention** — it is not part of the official OTel SDK env-var specification. A
library that has never heard of the convention captures content regardless of what
the variable is set to. Pinning the variable is necessary but not sufficient, which
is exactly why layers 2–4 exist independently of it.

Enforcement is **production-scoped only**:

- `apps/api/src/bootstrap/genai-content-capture-audit.ts` — `assertGenaiContentCaptureDisabled()`,
  called from `main.ts` immediately after `loadEnv()`. Refuses to boot when
  `NODE_ENV=production` and the variable is unset or not exactly `NO_CONTENT`. Mirrors
  the existing `assertJwtSecretNotPlaceholder` "refuse to boot on a bad security knob"
  posture.
- `apps/text/src/text/core/config.py` — `TelemetryPhiGuardConfig`, a `pydantic-settings`
  model validator wired into `Settings`. Raises (propagating out of `get_settings()` →
  `create_app()`) under the same condition. TEXT is the only Python service that stamps
  `gen_ai.*` span attributes today (verified by grepping the whole monorepo for
  `gen_ai\.` — every hit lives under `apps/text/src/text/{core/observability.py,providers/}`),
  so it is the only Python service that carries this guard; a future service that starts
  emitting `gen_ai.*` attributes must add the same guard.

Dev and test are **not** enforced the same way: they are not a PHI exposure surface,
and forcing the check there would fail a plain checkout with no env file configured
yet. The env-sample flow (`pnpm env:sync`) still pins `NO_CONTENT` as the template
value in every generated sample file, so a normal `pnpm setup:dev` / `pnpm setup:test`
already gets the safe value without anyone having to remember to set it.

### Layer 2 — allow-list, not deny-list

A deny-list only catches attribute names someone thought to ban in advance. An
allow-list fails closed: any `gen_ai.*` attribute that appears in the source tree and
is *not* on the explicit allow-list fails the build, even if nobody anticipated it.
`test_phi_safe_telemetry.py`'s `ALLOWED_GEN_AI_ATTRIBUTES` is the list; adding to it is
a deliberate, reviewed action that requires confirming the new attribute is not
content-bearing per the list below.

Content-bearing attributes that must **never** be set, anywhere:

```
gen_ai.input.messages
gen_ai.output.messages
gen_ai.system_instructions
gen_ai.prompt.*
gen_ai.completion.*
gen_ai.retrieval.*
```

### Layer 4 — CI

`apps/text/src/text/tests/unit/test_phi_safe_telemetry.py` runs as part of
`pnpm text:test`, which is a CI gate (`test-text`). It scans every non-test `.py` file
under `apps/text/src/text` for `gen_ai.*` string literals and asserts the found set is a
subset of the allow-list and disjoint from the banned list above. No OTel runtime is
started — it is a pure static/regex scan, so it is cheap and cannot flake.

---

## 2. OTel Collector allow-list (layer 3)

The deployed collector is an **allow-list for spans and metrics** (`redaction/phi`): a new attribute does not survive by default. **Log records** use a key
deny-list plus a PHI value scrub in the `logs` pipeline (`transform/logs_contract`, then `redaction/phi_logs` with `allow_all_keys: true`), so for logs the
emitter-side rules in [log-line-contract.md](observability/log-line-contract.md#4-noise-budget-what-we-do-not-log) are the first control.

Even with layers 1, 2 and 4 in place, a dependency upgrade or a newly auto-instrumented library
could start emitting a content-bearing attribute before a human notices. The collector is the layer
that catches that in a running system, independent of application code.

**What is deployed** (`hope-v2-deployment` → `deployment/k8s/base/observability/otel-collector-config.yaml`):

```yaml
processors:
  redaction/phi:
    allow_all_keys: false
    allowed_keys: [ service.name, http.route, trace_id, hope.tenant_id, ... ]  # ~35 keys
    blocked_values:                       # belt-and-braces, even among allowed keys
      - "(?i)^(data|blob|file):.*"        # an inlined recording
      - "^[A-Za-z0-9+/]{512,}={0,2}$"     # a long base64 blob

service:
  pipelines:
    logs:    { processors: [memory_limiter, transform/logs_contract, resource, redaction/phi_logs, batch] }
    traces:  { processors: [memory_limiter, resource, redaction/phi, batch] }
    metrics: { processors: [memory_limiter, resource, redaction/phi, batch] }
```

Three properties worth knowing before you add an emitter:

1. **Redaction runs on all three pipelines, and before `batch`** — nothing unredacted is ever buffered in
   memory or flushed on shutdown (the allow-list on traces and metrics, the deny-list and value scrub on logs).
2. **On spans and metrics, anything not allow-listed is dropped, silently.** This is not hypothetical: `apps/nlp`'s OTel
   metrics carried `model`, `entity_type` and `label`, none of which were on the list, and arrived
   stripped of every dimension that made them useful (TASK-987 F-18). Use `hope.*` (§3) and add the
   key to `allowed_keys` **in the same change** as the emitter.
3. **`exception.message` and `exception.stacktrace` are excluded on purpose** — both routinely embed
   the offending payload. An exception's *type* reaches Tempo; its message does not. Put the
   PHI-free detail on the log line instead, and do not "fix" this by adding them.

**Attempt spans (TASK-1150 AC-33).** Every inference service writes one `hope.inference.attempt`
span per attempt, and `allowed_keys` must carry these names, or the attributes are dropped silently.
All are enums, ids or numbers, and `test_phi_safe_telemetry.py` fails on any other name:

```
hope.inference.attempt          hope.inference.tier          hope.inference.candidate_kind
hope.inference.operation        hope.inference.provider      hope.inference.locality
hope.inference.funding_tier     hope.inference.status        hope.inference.error_class
hope.inference.http_status      hope.inference.ttft_ms       hope.inference.total_ms
```

`hope.inference.window_failure` is a span name, not an attribute: STT writes one per failed streaming
window instead of a row (TASK-1150 A-3).

The row itself is the durable record: `AiInferenceAttempt` holds the rest, and its `traceId` and
`spanId` point here. No tenant or connection id is on these spans, and neither is a metric label.

It redacts **attributes**. A log *body* is not an attribute — which is one more reason Python
services emit logs to stdout for Alloy rather than over OTLP
([`observability/python-logging-and-tracing.md`](observability/python-logging-and-tracing.md) §7).

---

## 3. Naming conventions

| Namespace | Signal | Used by |
|---|---|---|
| `gen_ai.*` | LLM generation spans (chat/completion operations) — the OpenTelemetry GenAI semantic convention | `apps/text` (the only text-generation service) |
| `hope.*` | Everything the GenAI convention does not model: speech-to-text, text-to-speech, medical NER/classification | `apps/stt`, `apps/tts`, `apps/nlp` |

Why the split: per research-findings.md §2, the OTel GenAI convention has **no**
`speech_to_text` / `text_to_speech` / NER operation values today (open PRs exist but
are unmerged, `Development` maturity throughout, no pinnable schema version). Stamping
STT/TTS/NLP spans under `gen_ai.*` would misrepresent them as chat/completion
operations and would inherit `gen_ai.*`'s (still-evolving) content-capture surface for
signals that were never in scope for it. `hope.*` is HOPE's own namespace for exactly
this gap — e.g. `hope.stt.audio_seconds`, `hope.tts.characters`,
`hope.nlp.entities_extracted` — non-content-bearing usage/duration facts only, same
allow-list discipline as `gen_ai.*` applies to any new `hope.*` attribute.

Both namespaces are attribute/span-name namespaces only. Neither is a place for
prompt text, transcript text, entity text, or any other clinical content — that
restriction is layer 1–4 above, not a naming convention.

---

## 4. Standing rule: Prometheus metrics never carry tenant labels

**No Prometheus metric (counter, histogram, gauge) may carry a `tenant_id` label, or
any other per-tenant identifier, in any service.** Verified as the current practice
across `apps/text/src/text/core/metrics.py` and `apps/stt/src/stt/core/metrics.py` —
label sets are `provider`, `model`, `status`, `direction`, `error_type`, and similar
low-cardinality operational dimensions, never a tenant or user identifier.

Two independent reasons this is a hard rule, not a style preference:

1. **Cardinality.** A `tenant_id` label multiplies every time series by the tenant
   count. On a multi-tenant platform this is an unbounded-cardinality footgun that
   degrades or crashes Prometheus at scale — the standard operational reason to keep
   tenant identifiers out of labels regardless of the PHI question.
2. **PHI adjacency.** Per research-findings.md §10, `consultation_id` is PHI-adjacent
   under HIPAA Safe Harbor's "unique identifying number" prong, and `tenant_id` is an
   organization identifier that becomes sensitive once cross-referenced with other
   signals. Prometheus is a shared, broadly-queryable surface (Grafana dashboards,
   on-call access) — not the place to introduce that correlation risk even at the
   organization-identifier level.

Per-tenant analytics belong in the tenant-scoped **Postgres** usage ledger (the
`AiUsageEvent`/rollup tables, a different lane), never in a
Prometheus label. If a dashboard needs a per-tenant breakdown, it queries Postgres;
Prometheus stays aggregate-only.

---

## 5. Relationship to the HIPAA audit log and the usage ledger

Three parallel systems, easy to conflate — kept explicitly separate:

| System | Carries PHI? | Legal basis | Retention | Mutability |
|---|---|---|---|---|
| OTel telemetry (this page) | No — enforced by the 4 layers above | Operational health, not compliance | Standard telemetry retention (short) | N/A — no PHI to protect |
| HIPAA audit log (`AuditLog`/sys-events) | Yes — PHI *references* | §164.312(b) audit controls | 6 years (§164.316(b)(2)(i)) | Tamper-evident |
| Usage ledger (`AiUsageEvent`) | No — enums/ids only, no free text | Billing/FinOps | Long (no PHI, no BAA complication) | Re-ratable |

Keeping the separation clean is what lets the usage ledger have long retention and
broad analyst access without a BAA — the moment free-text or content sneaks into any
of these three, that property is gone for whichever system it landed in.

---

## 6. Checklist for a new emitter

Before adding a new span, metric, or log field anywhere in the platform:

- [ ] Attribute/label names use `gen_ai.*` (LLM generation only) or `hope.*`
      (everything else) — never a bespoke prefix.
- [ ] No attribute name or value carries prompt text, completion text, transcript
      text, entity text, or any other clinical content.
- [ ] No Prometheus label is a tenant, user, patient, or consultation identifier.
- [ ] If the emitter is `gen_ai.*` in a NEW service (TEXT is the only one today), add
      the same `NO_CONTENT` production boot guard as `apps/text` and extend
      `test_phi_safe_telemetry.py`'s scan (or an equivalent test in that service) to
      cover it.
- [ ] New `gen_ai.*` attributes are added to `ALLOWED_GEN_AI_ATTRIBUTES` only after
      confirming against the banned list in §1 that they are not content-bearing.
