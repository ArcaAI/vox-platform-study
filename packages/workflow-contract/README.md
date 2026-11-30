# @arcaai/workflow-contract — workflow graph validator and deterministic compiler

The pure workflow-graph validator and deterministic compiler for the agentic-workflow platform:
the node/action vocabulary, port and binding model, publish-time rules, and the `compiledConfig`
(`CompiledWorkflowConfig`) artifact the harness interpreter executes. Zero runtime dependencies,
dual CJS/ESM output (tsup). Private workspace package (`@arcaai/workflow-contract`, version 0.1.0).

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Install / consume

Workspace dependency (`"@arcaai/workflow-contract": "workspace:*"`). Import from the package root only
(`exports` has the single entry `.`).

## Layout

| Path | What it holds |
|---|---|
| `src/index.ts` | The public barrel — the only supported import surface |
| `src/validate.ts`, `rule-catalogue.ts`, `platform-rules.ts`, `report.ts`, `publish-findings.ts` | `validate`, the rule sets (`ALL_DRAFT_RULES`, `DATA_CONTRACT_RULES`, `platformRules`), `WorkflowFinding` / `WorkflowValidationReport` |
| `src/compiler.ts`, `canonical-json.ts`, `sha256.ts` | `compile` — the deterministic compiler and the checksum over the canonical JSON |
| `src/graph-model.ts`, `graph-algorithms.ts`, `predicates/` | `WorkflowGraph` types, graph algorithms, the closed predicate catalogue |
| `src/node-registry.ts`, `node-config-schemas.ts`, `node-ports.ts`, `port-model.ts`, `port-validation.ts`, `action-catalogue.ts` | Node classes, per-node config schemas, port tables, the `core.action` catalogue |
| `src/node-io.ts`, `bindings.ts`, `template.ts`, `expressions.ts`, `derive-variable-declarations.ts`, `workflow-settings.ts`, `consultation-read-schema.ts` | The TASK-1036 data-contract mirrors (NodeIO, bindings, templates, workflow settings) |
| `src/agent-*.ts`, `prompt-*.ts`, `compose-messages.ts`, `version-*.ts` | Agent instruction/parameter schemas, prompt composition, version cascade planning |
| `src/portable-bundle.ts` | Portable workflow bundle shape |
| `schemas/compiled-config.schema.json` | The NORMATIVE machine artifact for `compiledConfig`, mirrored by `packages/py-workflow-contract` |
| `scripts/` | Snapshot regenerators (`regen-node-registry-snapshot.mjs`, `regen-action-catalogue-snapshot.mjs`) |
| `src/__tests__/` | Vitest suites, including the shared fixtures under `tests/contracts/` |

## Public API (summary)

| Export | Purpose |
|---|---|
| `validate(graph, options?)` | Run the rule sets against a `WorkflowGraph`; returns a `WorkflowValidationReport` of `WorkflowFinding`s |
| `compile(graph, ...)` | Deterministically compile a valid graph to `CompiledWorkflowConfig` (with `formatVersion` and checksum) |
| `ACTION_CATALOGUE`, `ACTION_KEYS` | The `core.action` vocabulary |
| `platformRules`, `PLATFORM_RULES_VERSION` | Platform rules and their version |
| `planAgentFollowCascade`, `planPromptCascade` | Version-cascade planning |

Browse `src/index.ts` for the full surface; the barrel is grouped by ticket with a comment per group.

The rule INSTANCES in `src/rule-catalogue.ts` are a draft not yet clinician-reviewed (see the header
of `src/index.ts`): safe to test against, not a validated safety boundary. The engine (graph
algorithms, predicates, compiler) is mechanism, not policy.

## Scripts

| Script | Effect |
|---|---|
| `build` / `dev` | tsup build / watch |
| `test` / `test:watch` / `test:cov` | Vitest |
| `lint` / `lint:fix` / `typecheck` | ESLint on `src` / `tsc --noEmit` |
| `regen:registry-snapshot`, `regen:action-snapshot` | Regenerate the committed node-registry and action-catalogue snapshots |
| `clean` / `nuke` | Remove build output (`nuke` also removes `node_modules`) |

From the repo root: `pnpm --filter @arcaai/workflow-contract <script>`.

## Used by

| Consumer | Uses |
|---|---|
| `packages/applications` | Publish-time validation and compilation |
| `apps/admin-console` | Studio-side validation and port/binding helpers |
| `packages/py-workflow-contract` | Python mirror (consumer half), checked against `schemas/compiled-config.schema.json` |

## Further docs

- [`packages/py-workflow-contract`](../py-workflow-contract/README.md) — the Python mirror
- [`@arcaai/json-schema-subset`](../json-schema-subset/README.md) — validates agent parameter and node config schemas
- [`docs/architecture/agentic-workflow-platform/design.md`](../../docs/architecture/agentic-workflow-platform/design.md) — the platform design
