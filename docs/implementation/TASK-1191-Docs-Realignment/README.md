# TASK-1191 — Documentation re-alignment (hope-v2 `dev-2.3` + hope-v2-deployment `main`)

| | |
|---|---|
| **Status** | Review — committed locally, not pushed: hope-v2 `dev-2.3` `b95942fa4` (archive moves) + `07a2fcae4`; hope-v2-deployment `main` `0a3126d` (dashboard) + `635154c`. Lane worktrees and branches removed |
| **Type** | docs · Standard (no code behaviour change; code-comment path updates only) |
| **Opened** | 2026-11-30 (owner request in chat) |
| **Repos** | `hope-v2` @ `dev-2.3` (9454ba28f) · `hope-v2-deployment` @ `main` |

## Summary
Audit every doc surface against the current code and deployment manifests, remove stale/invalid
content, and fold the loose top-level docs into the six-folder taxonomy below. Work runs as
isolated subagent lanes (worktrees), each owning disjoint files; the orchestrator applies their
diffs to the primary checkouts UNCOMMITTED for owner review, then fixes cross-lane links.

## Requirement

Target taxonomy for `hope-v2/docs/` (owner):

| Folder | Holds |
|---|---|
| `architecture/` | architecture, design, normative contracts, code patterns |
| `guides/` | user guides, system/service integration guides |
| `implementation/` | WIP tickets only |
| `operations/` | dev operations, processes, instructions (incl. local dev + onboarding) |
| `research/` | research and brainstorming |
| `traceability/` | capability → code → tests |

Do not touch: `docs/archive/`, `docs/backlog/`. Remove: `docs/instructions`, `docs/test-result`,
`docs/programs`, `docs/releases` (valid content relocated first).

Acceptance criteria
- AC-1 Every path, command, script, port, env var, package/app name in an edited doc exists in the
  current tree (`git ls-files`, root `package.json`, compose files).
- AC-2 No doc states as current a thing the code has removed (deprecated features → deleted or
  marked historical with the ticket that removed it).
- AC-3 `infrastructure/` lets a new engineer bring up local infra from its README alone
  (commands match `scripts/dev-infra.sh`, compose files, `.env.*.example`).
- AC-4 Each `apps/*/README.md`, `packages/*/README.md` and the root `README.md` match their
  `package.json` / `pyproject.toml` (name, scripts, port, entry points).
- AC-5 `hope-v2-deployment` READMEs and `docs/` match the manifests under `deployment/k8s/**`.
- AC-6 No broken relative markdown links in the touched files (link check run by orchestrator).

Out of scope: code changes; `docs/archive`, `docs/backlog`; ticket READMEs inside
`docs/implementation/` (owned by their tickets); committing/pushing (owner decides).

## Frozen move map (contract shared by all lanes)

| From | To |
|---|---|
| `docs/development-patterns-and-standards.md` | `docs/architecture/development-patterns-and-standards.md` |
| `docs/development-guide.md` | `docs/operations/development-guide.md` |
| `docs/instructions/local-development.md` | `docs/operations/local-development.md` |
| `docs/instructions/implementation-and-development.md` | `docs/operations/implementation-and-development.md` |
| `docs/instructions/admin-console-user-guide.md` | `docs/guides/admin-console-user-guide.md` |
| `docs/instructions/README.md` | deleted (index superseded by `docs/README.md`) |
| `docs/section-syntax.md` | `docs/guides/section-syntax.md` |
| `docs/consultation-context-schema-integration-guide.md` | deleted (stub → `docs/guides/client-integration-guide.md`) |
| `docs/programs/agentic-workflow-platform/{design,async-contract,product-brief,owner-decisions-2026-08-17,tenant-authoring-boundary}.md`, `conformance/` | `docs/architecture/agentic-workflow-platform/` (same names) |
| `docs/programs/agentic-workflow-platform/smr-task-key-findings.md` | `docs/research/architecture/smr-task-key-findings.md` |
| `docs/programs/agentic-workflow-platform/{backlog,execution-log,review-2026-08-16,ticket-template}.md` | deleted (historical; git history is the archive) |
| `docs/releases/dev-2.3-changelog.md` | `docs/operations/release-notes/dev-2.3-changelog.md` |
| `docs/test-result/ml-en-accuracy-report-01.md` | deleted (carries clinical transcripts — PHI) |

## Lanes

| Lane | Owns | Tier |
|---|---|---|
| L1 | `docs/architecture/**` + patterns + programs→architecture moves | opus · high |
| L2 | `docs/traceability/**` | sonnet · medium |
| L3 | `docs/guides/**` + admin-console guide, section-syntax, context-schema stub | sonnet · high |
| L4 | `docs/operations/**` + development-guide, local-development, implementation-and-development, releases | sonnet · high |
| L5 | `docs/research/**` + test-result delete, smr findings move | sonnet · low |
| L6 | `infrastructure/**` | opus · medium |
| L7 | `apps/*/README.md` | sonnet · medium |
| L8 | `packages/*/README.md`, root `README.md` | sonnet · medium |
| D1 | hope-v2-deployment: every `README.md`/`*.md` outside `docs/` | sonnet · medium |
| D2a | hope-v2-deployment: `docs/aws-eks/**`, `eks/` | sonnet · medium |
| D2b | hope-v2-deployment: `docs/*.md` (non-aws-eks) | opus · medium |
| Orchestrator | `docs/README.md`, cross-lane link rewrite (move map), code-comment path updates, `.claude/rules` path refs, link check | — |

## Decisions
- OD-1 (owner, 2026-11-30): agent-hub hope-v2 knowledge — durable product/deploy knowledge is
  MOVED into the repo docs and each migrated hub file is reduced to a one-line pointer. Agent
  behaviour notes, live items, handoffs and designs stay in the hub (no agent instructions in repos:
  GitHub mirror rule). Secrets/PHI are never copied.

## Implementation Summary

All lanes ran in isolated worktrees from `dev-2.3` @ `9454ba28f` (several worktrees were created on
a stale `dev`; each lane fast-forwarded to `dev-2.3` before editing). Their diffs are applied to the
primary checkouts **uncommitted** for owner review. Deviations from the move map:
`docs/section-syntax.md` deleted (no renderer consumes its markers);
`docs/architecture/clinician-integration-guide.md` deleted (moved stub);
`docs/operations/proxmox-mcp/` moved to the agent hub (agent tooling must not live in the repos);
`docs/operations/image-download/README.md` kept as the owner's local version (lane rewrite dropped
the live LAN-relay procedure), header stamped only.

| Lane | Result |
|---|---|
| L1 architecture | 34 files; controller inventory rebuilt from `route-manifest.json` (173 controllers / 937 routes); patterns doc moved + ~45 corrections; AWP docs moved with status; 5 folder indexes |
| L2 traceability | 20 files; `scripts/verify-traceability.mjs`: 1064 claims, 0 failures (was 15/752); every API module and console feature referenced |
| L3 guides | lifecycle guide rewritten to the 7-status model; admin-console guide moved + AI Platform sections rebuilt from `nav-config.ts` |
| L4 operations | 50 files; onboarding split into development-guide / local-development / implementation-and-development; CI gate table rebuilt; stale VM-era docs deleted |
| L5 research | status banner on every doc; index rebuilt; `test-result/` deleted (PHI); secrets scrubbed from `research/configs` |
| L6 infrastructure | fresh-clone local bring-up guide, 17-service table; `docker compose config -q` passes |
| L7 / L8 | all 10 app and 28 package READMEs on one skeleton; root README docs map on the new taxonomy |
| D1 / D2a / D2b | deployment READMEs vs rendered overlays; aws-eks set to the in-cluster data-tier direction; `docs/` 38 → 28 files, merges listed in `docs/README.md`; `vault-seal-migration.md` kept as a redirect stub because manifests cite it |
| Orchestrator | cross-lane link rewrite (23 files incl. code comments), `docs/README.md`, `.claude/rules/{00,08,09}` stale facts, ticket links repointed to `archive/` |

Agent-hub migration (OD-1): H1 moved 101 hub files into hope-v2 docs (`docs/research/lessons/`,
`docs/research/alaas/`, `docs/research/ai-platform/`, `docs/operations/testing/gotchas.md`, sections
in architecture/operations docs); H2 moved 29 (+4 partial) into hope-v2-deployment runbooks and a new
`docs/ci-registry-and-runner-capacity.md`. Hub files became one-line pointers; agent-behaviour,
live, sensitive and the detailed ALaaS security findings stay in the hub. Hub committed `d51e5ef`.
gitleaks over every changed file: no leaks (both repos).

Reference convention R-1…R-8 (owner ask, 2026-11-30): folder index per folder, doc header with
`Last verified`, section deep links, code refs = file + symbol (no line numbers in living docs),
cross-repo refs as `<repo>` → `<path>`, ticket links to READMEs, one home per fact, no dead links.

Gate evidence: link + anchor check (`linkcheck.py`, scratch) — hope-v2: 376 files, 8 pre-existing
problems left in `apps/api/docs`, `apps/nlp/docs`, `packages/agentic-sdk-v2/{docs,CHANGELOG.md}`
(not owned by any lane); hope-v2-deployment: 92 files, 0 problems.

## Follow-ups (not done here)
- **Rotate credentials** that were committed in `docs/research/configs/gitlab-runner/config.toml`
  (runner auth tokens, MinIO key pair) and `docs/research/configs/gitlab/gitlab.rb` (3 S3 key
  pairs, Azure AD OIDC client secret); placeholders now, but the values remain in git history.
- `docs/test-result/ml-en-accuracy-report-01.md` (clinical transcripts) is deleted from the tree but
  remains in git history — history purge is an owner decision.
- `hope-v2-deployment` `overlays/dev/kustomization.yaml`: leftover `hope-vllm` patch body makes the
  `hope-harness-worker` rollout patch a no-op (renders surge 1 / unavailable 0, intended 0 / 1).
- `eks/components/scale-30-users` sizes standalone `hope-redis`, which aws-prod's `redis-ha`
  deletes → Sentinel set runs at chart defaults (512 MB / 8 Gi).
- Stale manifest comments (deployment repo): `lab-multinode/kustomization.yaml` header,
  `components/vllm-instance` header (`base/vllm.yaml`), `aws-dev` ElastiCache / "six Ingresses",
  `scale-30-users` dead `guardrail-hf-cache` patch, `base/cloudflared.yaml`, `vllm-pool` header.
- Local dev: 9 Grafana dashboards use datasource uid `prometheus` / `${DS_PROMETHEUS}`, dev
  provisions `hope-prometheus`; `.env.sample` `VAULT_AUDIT_LOG_PATH` ≠ Vault bind mount.
- `scripts/gate.sh` defaults `GATE_BASE=origin/dev-2.2`; `scripts/env-sync.mts` comment stale.
- `apps/api/docs/*` and `apps/guardrail/GUARDIAN_INTEGRATION.md` predate current design;
  `packages/vox-node/examples/06,08` use deprecated `recording.*` / `summaries.approve`.
- `.cursor/rules/*` mirror has drifted from `.claude/rules/*` (e.g. TypeScript 5.9).
- Wire `scripts/verify-traceability.mjs` into CI.

## Change History
- 2026-11-30 — opened; inventory, move map and lanes recorded.
- 2026-11-30 — 11 doc lanes + 2 hub lanes applied uncommitted; link rewrite, rules facts, docs index; status → Review.
- 2026-11-30 — local verification before commit (owner request): doc command/path check over 265 changed docs
  (living docs clean; 8 cross-repo refs to merged deployment docs fixed); `pnpm infra:dev:up` +
  `infra:dev:validate` all 7 services healthy, then `infra:dev:down` (volumes kept); deployment repo: all 11
  overlays render, 18/18 CI check commands pass; typecheck+lint 17/17; pytest 44 + 24 + 394 passed;
  vitest related 20368 passed, 2 failed — `scripts/__tests__/env-sync.test.ts` "≤ 60 lines" fails on
  `dev-2.3` HEAD too (`.env.sample` and the test unchanged), `harness-tts-internal` funding test flaky (passes
  alone). Committed with the owner-approved pre-existing work; lane content verified present (0 missing).
