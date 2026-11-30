# Architecture

Architecture, design, normative contracts and code patterns for HOPE. Each doc states its own `Last verified` line.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [`../README.md`](../README.md) · [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md)

## Platform

- [HOPE Architecture Overview](overview.md) — what the platform does, which services run, the core data flows, deployment topologies.
- [Data & Domain Model](data-and-domain-model.md) — schema layout, field template, tenancy and soft delete, model families by module.
- [Model & Configuration Plane](model-and-config-plane.md) — task → model selection, provider connections, model registry, retention.
- [Configuration Storage Classification](configuration-storage-classification.md) — where an admin-controllable variable lives and who may edit it.
- [Environment Configuration Reference](environment-configuration-reference.md) — how env files are generated and what env does not select.
- [Guardrail model policy](guardrail-model-policy.md) — how guard models are measured, selected, configured and tested.
- [vLLM Whisper serving](vllm-whisper-serving.md) — the accepted standard for serving Whisper-family models on `apps/vllm`.

## API gateway

- [API request pipeline](api-request-pipeline.md) — guards, interceptors, pipe, filters and boot audits in execution order.
- [API controller inventory](api-controller-inventory.md) — every controller and gateway with routes and credential surface, rolled up from `route-manifest.json`.
- [API controller groupings](api-controller-groupings.md) — the same controllers grouped by capability and by plane.
- [API design conformance review](api-design-conformance-review.md) — dated 2026-08-18 plane/auth-model review, with what became of each finding.
- [@arcaai/vox-node gateway quirks](vox-node-gateway-gaps.md) — gateway behaviours the Node SDK surfaces rather than hides.

## Code patterns

- [Development Patterns and Standards](development-patterns-and-standards.md) — the conventions the code follows, with the file and symbol for each.

## Admin console

- [Capabilities matrix & Figma frame ledger](admin-console-capabilities-matrix.md) — allocated Figma frame numbers; not a current route list.

## Agentic workflow platform

- [agentic-workflow-platform/](agentic-workflow-platform/README.md) — design (shipped), async contract, owner brief and decisions, tenant authoring boundary, dated conformance reviews.

## Consultation workflow reference

- [consultation-session-workflow/](consultation-session-workflow/README.md) — the reference consultation workflow (`dataset.xml`, user stories) and the dated 2026-08-15 audit against it.

## Diagrams

- [`api-request-pipeline.drawio`](api-request-pipeline.drawio) — companion diagram to the request pipeline (not re-checked in this pass).
