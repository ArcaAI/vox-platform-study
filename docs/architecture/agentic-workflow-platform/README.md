# Agentic workflow platform

Design and normative contracts of the agentic workflow platform (workflow substrate, interpreter, Workflow Studio, exposure plane), with the owner brief and decisions that shaped it.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [`../README.md`](../README.md) · [`../api-controller-groupings.md`](../api-controller-groupings.md#consultation-agents-and-workflows)

- [Design](design.md) — shipped design: planes, data flow, decision log and YAGNI ledger (design-time record).
- [Async Task/Event Contract](async-contract.md) — the normative async envelope; artifacts in `packages/async-contract` and `packages/py-async-contract`.
- [Owner Product & Service Brief](product-brief.md) — the owner's specification, refined by later owner rules.
- [Owner Decisions — 2026-08-17](owner-decisions-2026-08-17.md) — the program's decision record.
- [Tenant authoring boundary](tenant-authoring-boundary.md) — decided: tenants author context schemas and workflows, never clinical safety rules.
- [conformance/](conformance/README.md) — dated 2026-08-17/18 conformance reviews of the admin console, gateway + SDKs and Python services.
