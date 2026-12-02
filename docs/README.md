# HOPE documentation — start here

Index of `docs/` in the HOPE monorepo. Each folder has its own `README.md` index (one line per doc);
each doc carries a `Last verified` line.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (TASK-1191).

## Folders

| Folder | Holds | Index |
|---|---|---|
| `architecture/` | System design, data and config model, normative contracts, code patterns | [architecture/README.md](architecture/README.md) |
| `guides/` | User guides (admin console, tenant admin) and client / service integration guides | [guides/README.md](guides/README.md) |
| `implementation/` | Work-in-progress tickets only (`TASK-n-<Name>/README.md`); finished tickets move to `archive/` | — |
| `operations/` | Development processes and instructions: onboarding, local dev, testing, CI, releases, runbooks | [operations/README.md](operations/README.md) |
| `research/` | Point-in-time research, assessments, brainstorming and homelab records (each doc has a status banner) | [research/README.md](research/README.md) |
| `traceability/` | Capability → code → tests maps, checked by `scripts/verify-traceability.mjs` | [traceability/README.md](traceability/README.md) |
| `archive/`, `backlog/` | Closed tickets; parked residuals. Read-only history | — |

## Start here, by role

| You are | Read first |
|---|---|
| New engineer | [operations/development-guide.md](operations/development-guide.md) → [operations/local-development.md](operations/local-development.md) → [`infrastructure/README.md`](../infrastructure/README.md) |
| Changing code in a layer | [architecture/development-patterns-and-standards.md](architecture/development-patterns-and-standards.md), [operations/implementation-and-development.md](operations/implementation-and-development.md) |
| Understanding the system | [architecture/overview.md](architecture/overview.md), [architecture/data-and-domain-model.md](architecture/data-and-domain-model.md), [architecture/model-and-config-plane.md](architecture/model-and-config-plane.md) |
| Integrating a client (SDK / API) | [guides/client-integration-guide.md](guides/client-integration-guide.md), [guides/consultation-session-lifecycle.md](guides/consultation-session-lifecycle.md) |
| Administering a tenant | [guides/tenant-admin-user-guide.md](guides/tenant-admin-user-guide.md), [guides/admin-console-user-guide.md](guides/admin-console-user-guide.md) |
| Testing or releasing | [operations/testing/README.md](operations/testing/README.md), [operations/release-runbook.md](operations/release-runbook.md) |
| Deploying to a cluster | `hope-v2-deployment` → `README.md`, `docs/README.md`, `docs/deployment-runbook.md` (separate repo) |

## Conventions

- **Owner rules win.** `.claude/rules/*` hold the owner rules (config tiers, tenancy, content vs
  configuration). A doc that contradicts them is wrong; fix the doc.
- **One home per fact.** Ports, commands and env vars are stated once (ports: root
  [`README.md`](../README.md#ports); commands: root `package.json`); other docs link there.
- **Pointing.** Doc → doc: relative link to the section anchor. Doc → code: link the file and name
  the symbol (no line numbers in living docs). Cross-repo: `hope-v2-deployment` → `<path>`.
  Ticket: link its README in `implementation/` or `archive/`.
- **Tickets.** One README per ticket in `implementation/`; see
  `.claude/rules/01-development-workflow.md`.
