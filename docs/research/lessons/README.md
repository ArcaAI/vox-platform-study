# Research — lessons

Purpose: durable engineering lessons from HOPE tickets and live runs, grouped by topic: findings that were not visible from the code a developer would read first, each dated and linked to its ticket. Lessons describe what was found on the stated date; where a fix is named it landed in that ticket. Current design lives in [`../../architecture/`](../../architecture/README.md) and the rules in `.claude/rules/`.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (index only; each file states how it was verified).
See also: [research index](../README.md), [testing gotchas](../../operations/testing/gotchas.md), [ALaaS research](../alaas/README.md).

- [STT and ASR](stt-asr.md) — language declaration, stale session bundles, ml-en decode geometry, capture flags, Temporal sandbox, vLLM Whisper measurements
- [Consultation notes and the context flow](consultation-notes.md) — workflow publish pins, fact ledger, language policy, live summary, context-schema flow, cluster rollout of agent changes
- [Model platform](model-platform.md) — structured-output routes, create-only seeds, model registry, residency and GPU placement, LM Studio capacity
- [Guardrails and safety](guardrail-safety.md) — guard-model measurements, seeds versus running environments, GLiNER2 memory, egress decisions, injection classifiers
- [Observability](observability.md) — request-id contract, metric label shapes, name collisions, counters born at 1, log-noise checks
- [Gateway, tenancy and runtime](platform-runtime.md) — internal-route guards, tenant-scoped reads, WebSocket close codes, checkpoints, ETags, dev stack
- [Live proofs and e2e recipes](testing-and-verification.md) — what live runs caught that unit suites missed, per-ticket recipes
- [ALaaS integration](alaas.md) — realtime plane design, contract facts, local e2e stack, cluster recipes
