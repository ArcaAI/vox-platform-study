# TASK-1182 — Version reference policy: `pinned` vs `latest`, one meaning in every lane

| Field | Value |
|---|---|
| Status | **In Progress** (Phase A pushed 2026-11-17 and deployed to dev 2026-11-18; Phase B committed 2026-11-17; Phase C implemented and gated to stage ② 2026-11-18 on `agent/task-1182-phase-c-impl`, not merged) |
| Type | feature + bugfix |
| Tier | **Major** — risk flags: public API / SDK contract (agent + workflow DTOs), workflow graph vocabulary (`core.agent` `agentRef`), tenancy (cascade is per tenant) |
| Branch | `dev-2.3` |
| Origin | TASK-1181 Step B regression on dev, 2026-11-16 (see that ticket's Change History) |
| Created | 2026-11-17 |

## Summary

An agent stores a fixed prompt version, and a workflow stores a fixed agent version. Changing a prompt or an agent therefore does nothing until every level above it is republished by hand. On top of that, the two runtime lanes disagree about what a pinned version means. On 2026-11-16 this broke every live summary for the BCMCH tenant. The proposal: every reference gets an explicit mode, either `pinned` or `latest`. `latest` is carried out by creating new versions whenever an approval or activation happens, never by looking the version up at run time. Both lanes then run exactly the recorded version. OD-1…OD-5 accepted by the owner on 2026-11-17 as recommended. Next step: Phase 2 (explore), then the Phase 3 plan gate.

## Requirement Analysis

### Problem

1. **No real "latest" for prompts.** Binding a prompt stamps its current approved version (`stampPromptPins`, `packages/applications/src/services/agent/agent.service.ts:1786`), and publishing refuses an unpinned binding (`PROMPT_VERSION_UNPINNED`). An admin who edits and approves a prompt sees nothing change until the agent is republished.
2. **Hidden second level.** Workflow publish freezes each `core.agent` `agentRef.versionNumber` into `compiledConfig`; an absent authored pin becomes the active version at publish time (`workflow-definition/publish-pins.ts:10`). Republishing an agent does not move any workflow.
3. **Lanes disagree.**
   - The harness and the internal agent-version route run a pinned PUBLISHED or DEPRECATED version, per owner decision OD-21: "a pinned version keeps running" (`apps/api/src/modules/internal/agent-version-internal.controller.ts:17`).
   - The realtime lane refuses any pin that is not the active version (`AGENT_VERSION_DRIFT`, `consultation/live-documentation/live-documentation.service.ts:8903`), and every flush fails before the LLM call (`LLM_CALL flush` ERROR 0 ms).
4. **Retirement is per lineage only.** `archiveBlockers` (`agent.service.ts:523`) checks whether published workflows reference the agent slug at all, not whether they pin a specific version. Nothing stops a pinned version from becoming unservable.
5. **Users can't see any of this.** Nothing in the UI shows that a binding is frozen, that newer versions exist, or which workflows an approval or publish will (or won't) reach.

### Principles (decided in discussion, 2026-11-17)

- **Every version is a fixed snapshot.** A published agent version or workflow version never changes behaviour after publish.
- **`latest` is a rule that creates new versions, not a run-time lookup.** Movement happens at an explicit gate (prompt approval, agent activation), goes through the normal publish path and its checks, and leaves a provenance record.
- **Drafts are never served.** "Latest" means latest APPROVED (prompt) or ACTIVE (agent).
- **One meaning of a pin in every lane.** A pin means "run exactly this version" as long as that version is servable (PUBLISHED or DEPRECATED). This is OD-21 applied everywhere.
- **Fail at configuration time, not during a consultation.** Unservable references are refused at publish, activate and archive time.
- **Record what ran.** Every execution records the exact agent, prompt and model versions it used.

### Reference modes

| Reference | Modes | What moves a `latest` reference |
|---|---|---|
| Agent → prompt (single template and each fragment) | `pinned` \| `latest-approved` | Approving a prompt version creates a new agent version bound to it |
| Workflow `core.agent` node → agent | `pinned` \| `follow-active` | Activating an agent version creates a new workflow version bound to it |

The resolved version number is always stored next to the mode, so every snapshot still names an exact version.

### Acceptance criteria (each becomes a test)

- **AC-1: lanes agree.** Given a workflow pinned to agent v1 while v5 is active, and v1 is PUBLISHED or DEPRECATED, when the realtime lane runs the node, then it runs v1 (no `AGENT_VERSION_DRIFT`) and records v1. The harness behaves identically (parity test over both lanes).
- **AC-2: unservable pin refused early.** Given an agent version that an ENABLED, PUBLISHED workflow pins, when an admin archives that version (or its lineage), then the request is refused with 409 `AGENT_VERSION_IN_USE` and the list of pinning workflows. The same applies to a prompt version that an active agent version pins.
- **AC-3: publish gate.** Given a workflow whose pin names a missing or archived agent version, when it is published or activated, then the request is refused with 409 naming the node and the version. Today this is found only at run time.
- **AC-4: prompt `latest-approved` moves forward.** Given an agent version whose binding is `latest-approved` on template T at v6, when T v7 is approved, then a new agent version is created through the normal publish path with T v7, and provenance `{ cause: 'prompt-approved', templateId, versionNumber: 7, approvedBy }`. It is activated per OD-2.
- **AC-5: `pinned` prompt does not move.** Given a `pinned` binding, when T v7 is approved, then no new agent version is created, and the agent read model reports `updateAvailable: { templateId, from: 6, to: 7 }`.
- **AC-6: eval gate holds.** Given an agent with an eval gate, when the moved-forward version fails the gate, then the previous version stays active, the new version stays unactivated, and the admin gets a notification and an audit event naming the failure.
- **AC-7: workflow `follow-active` moves forward.** Given a workflow node in `follow-active` mode, when a new agent version is activated, then a new workflow version is published and activated with the new pin and provenance `{ cause: 'agent-activated', slug, versionNumber }`. A `pinned` node only reports `updateAvailable`.
- **AC-8: impact preview.** Given a prompt template or an agent version, when an admin asks to preview approval or activation, then the response lists every agent and workflow that would move and every one that would only get `updateAvailable`.
- **AC-9: execution record.** Given any run on either lane, then each trajectory step stores the agent version id, the prompt template and version ids (every fragment) and the model id actually used.
- **AC-10: tenant boundary.** A cascade from tenant A never creates or touches versions in tenant B, and never touches the SYSTEM tier. SYSTEM content still moves only by `promote-to-system`. A cascade from SYSTEM content reaches tenants only via the reference-set sync, never automatically (content is cloned, not cascaded; TASK-890 OD-M).
- **AC-11: idempotent and race-safe.** Two approvals of the same template, or approval racing a manual agent edit, produce at most one new agent version per approved prompt version. The loser gets a 412 or a no-op, never a duplicate or a lost edit (`_version` OCC).
- **AC-12: migration keeps behaviour.** Existing bindings and nodes are migrated per OD-1 without changing what any active workflow runs on the day of deploy.

### Out of scope

- Run-time resolution of `latest`. It was rejected because it breaks reproducibility and skips the gates.
- Model and provider references (`AiModel`, fallbacks). Those are configuration and already cascade from tenant to SYSTEM.
- The ConsultationContextSchema and DocumentTemplate version references. A follow-up can apply the same pattern there.
- Admin-console UI build-out beyond the read-model fields and preview API (separate UI ticket, `12-design-workflow.md`).

### Assumptions

- The prompt approval event (`approveTemplate`, `prompt-management/prompt-management.service.ts:753`, which broadcasts `approvedVersionNumber`) is the single trigger for prompt movement.
- Agent and workflow publish already run every gate (prompt pins, eval gate, `AGENTS_NOT_IN_SYSTEM`). The cascade calls those paths and never writes rows directly.
- Trajectory steps already carry part of AC-9. Phase 2 confirms the gap.

## Owner decisions (accepted as recommended, 2026-11-17)

| Id | Question | Decision |
|---|---|---|
| OD-1 | Default mode for NEW bindings and nodes, and the migration of existing ones | New: prompt `latest-approved`, workflow node `follow-active`. Existing: authored explicit pins become `pinned`; bindings stamped automatically (no authored pin) become `latest-approved` / `follow-active`, without moving anything at migration time (AC-12) |
| OD-2 | Does a moved-forward agent version activate automatically? | Yes when the agent has no eval gate. With an eval gate: activate automatically on a pass, hold for one admin click on a fail (AC-6) |
| OD-3 | Should approval in a tenant cascade synchronously or in a queued job? | Queued (BullMQ), one job per approved version, keyed by it so it is idempotent. Approval returns at once with the impact list (AC-8) |
| OD-4 | Realtime lane fix (AC-1) ahead of the rest? | Yes, as Phase A, released on its own. It is the live-incident risk and needs no new vocabulary |
| OD-5 | Does a SYSTEM prompt or agent approval notify tenants whose clones derive from it? | Show `updateAvailable` on the tenant clone via provenance (`source*` columns); never move it automatically |
| OD-7 | Re-approving an APPROVED template whose content moved past `approvedVersionNumber` is a no-op today (C-F1). Fix it in Phase C? | Accepted as recommended, 2026-11-18. Yes, as step C1: `approveTemplate` returns early only when the approved version already matches the live content; otherwise it runs the full approval path and pins the new version, and the template keeps serving the old one meanwhile |
| OD-8 | What is "the eval gate" in OD-2 / AC-6 (C-F2)? | Accepted as recommended, 2026-11-18. The approval's own verdict. `block` + fail: approval refused, nothing cascades. `warn` + failed: the agent version is published, not activated, and the admin is notified and audited. `off`, no golden set, or pass: activate. Agent `instruction.evalGate` stays unread; workflow moves run no eval |
| OD-9 | Does `follow-active` follow a rollback (`activate` of an older agent version)? | Accepted as recommended, 2026-11-18. Yes, every activation. Deprecating the active version moves nothing |
| OD-10 | Do SYSTEM approvals or activations cascade inside SYSTEM, or move tenant agents bound to SYSTEM templates? | Accepted as recommended, 2026-11-18. No to both; such bindings get `updateAvailable` in Phase D (OD-5) |
| OD-11 | The AC-6 notification needs a new `NotificationCategory` value (additive Prisma enum migration). Accept it? | Accepted as recommended, 2026-11-18. Yes: `VERSION_CASCADE_HELD`, fixed catalogue copy, sent to the user who approved or activated |
| OD-12 | Must a cascade check the trigger's own permissions before it moves a lineage? (review S1) | Decided by the owner, 2026-11-18: yes. The job carries the actor's identity (the credential: user, API key or service account), never a permission list. The worker re-resolves the actor's permissions in the trigger tenant and moves an agent only with `manage:Agent` and a workflow only with `manage:WorkflowDefinition` (or the matching scope). A lineage the actor cannot manage is held, not moved: counted as held, listed on the audited summary event (`heldForPermission`) and in the `VERSION_CASCADE_HELD` notification |

## Current State Evaluation

Verified 2026-11-17:

| Concern | Where | Today |
|---|---|---|
| Prompt pin stamping | `agent.service.ts:1786` `stampPromptPins` / `pinFor` | Stamps the APPROVED version at bind; an author's pin is kept; publish refuses unpinned |
| Prompt pin read at publish | `workflow-definition/publish-pins.ts:77` `agentPromptPins` | Reads the frozen template and version per fragment |
| Workflow agent pin | `publish-pins.ts:10` | Authored pin kept; absent pin is the active version, frozen |
| Realtime lane | `live-documentation.service.ts:8893–8903` `resolveRealtimeAgentView` | Refuses a non-active pin (`AGENT_VERSION_DRIFT`) |
| Harness / internal route | `apps/api/src/modules/internal/agent-version-internal.controller.ts:17` | Serves PUBLISHED or DEPRECATED (OD-21) |
| Archive guard | `agent.service.ts:523` `archiveBlockers` | Per lineage (slug), not per version |
| Operator workaround | `packages/database/scripts/task-1181-republish-agents.ts` phase 2 | Republishes stale workflows; this ticket makes it unnecessary |

## Phase 2 findings (Phase A scope, 2026-11-17)

Read-only exploration of the code Phase A touches. Every claim below was checked against the code on `dev-2.3`.

### F-1 — The realtime lane refuses pins in TWO places, and a pinned resolver already exists

| Site | What it does |
|---|---|
| `live-documentation.service.ts:8889` `resolveRealtimeAgentView` | Describes the node (task, schema, parameters) through `AgentResolverService.resolve` (ACTIVE version only); throws `AGENT_VERSION_DRIFT` on a non-active pin |
| `agent/text-agent-resolver.service.ts:166` `TextAgentResolverService.resolve` | Builds the generation spec (assignment cascade, models, fallbacks, credentials, routing tiers 2–3) from the ACTIVE version; throws `AGENT_VERSION_DRIFT` on a non-active pin. The cache key leaves out the pin by design (line 117) |
| `agent/agent-version-resolver.service.ts:40` `AgentVersionResolverService.resolveVersion` | **Already serves an exact PUBLISHED or DEPRECATED version** (OD-21) by running the shared resolver against a pinned view of the row; 404 otherwise. The harness uses it through `GET /internal/agents/:slug/versions/:n/resolved` |

**Fix shape:** both realtime sites take their agent from `AgentVersionResolverService` when a pin is present. The text resolver then runs its unchanged `resolveFromAgent(agent, tenantId)` on that agent. A pinned spec needs its own cache entry: append `@v<n>` to the key, keeping `tenantId` first. The drift throw is removed, and a pin that is no longer servable becomes a named 404, `AGENT_VERSION_UNSERVABLE`. The harness needs no change: `apps/harness/.../nodes/core.py:3697` `agent_version_mismatch` only catches a gateway answering for the wrong version, which is correct and stays.

### F-2 — Retirement guards: one version-level gap on each side

| Operation | File | Guard today | Gap |
|---|---|---|---|
| Deprecate agent version | `agent.service.ts:967` | none needed: a deprecated version stays servable (OD-21) | — |
| **Delete agent version** | `agent.service.ts:797` `deleteById` | refuses only the ACTIVE version | **Soft-deletes a non-active PUBLISHED or DEPRECATED version that a published workflow pins.** That workflow then degrades at run time |
| Archive agent lineage | `agent.service.ts:477` | `AGENT_IN_USE` when any PUBLISHED workflow names the slug (`archiveBlockers`, `:523`) | Lineage-level and already sufficient for whole-lineage removal |
| **Delete prompt template** | `prompt-management.service.ts:1589` `softDeletePromptTemplate` | ownership and mutability only | **No check that a PUBLISHED or DEPRECATED agent version, or a published workflow binding, pins it** |
| Prompt version | — | versions are immutable and have no per-version delete | — |

Protected set (for both new guards): pins held by any PUBLISHED workflow version, active or not, because rollback re-activates them; and any PUBLISHED or DEPRECATED agent version, for prompts.

### F-3 — Workflow publish already checks pins; activate (rollback) does not

- `workflow-definition.service.ts:2930` `resolvePublishPins` already blocks an unresolvable pin (`AGENT_PIN_UNRESOLVED`) and warns on a deprecated one (`agentPinDeprecatedFinding`).
- `activate` (`:1762`) re-checks nothing. Re-activating an old version whose pinned agent version was since deleted would succeed and fail at run time.
- With the F-2 guards in place this can only happen through data written before the guards. Recommendation: still re-run the compiled-pin check on `activate` and refuse with 409 `AGENT_PIN_UNRESOLVED`. It is cheap, and it makes AC-3 hold without assuming history is clean.

### F-4 — Existing tests that change with Phase A (test-impact map, first cut)

| Test | Today asserts | Phase A |
|---|---|---|
| `agent/__tests__/text-agent-resolver.service.test.ts:152` | a drifted pin is a 409 | **Update**: a pinned non-active PUBLISHED/DEPRECATED version resolves to that version; an unservable pin is 404 |
| `agent/__tests__/text-agent-resolver.service.test.ts:469` | pin enforced against the cached spec | **Update**: pinned and active specs are separate entries, keyed by tenant and version |
| `live-documentation/__tests__/live-documentation.core-agent.task876.test.ts:316` | drift degrades the node, no TEXT call | **Keep** the fail-closed shape for an UNSERVABLE pin; add the case where a non-active pinned version RUNS |
| `seed/__tests__/task-1045-arcaai-agent-pins.test.ts` | a fresh seed pins the active version | **Keep** (still desirable); fix the header comment, which says the harness refuses non-active pins (stale since TASK-1038) |
| `agent/__tests__/agent-version-resolver.task1038.test.ts` | the by-version contract | **Keep**; it becomes the shared contract for both lanes |
| `workflow-definition/__tests__/workflow-definition.publish-pins.task1036.test.ts` | publish pin findings | **Keep**; add the `activate` re-check next to it (`workflow-definition.lifecycle.task1036.test.ts`) |
| `agent/__tests__/agent.archive.task1094.test.ts`, `apps/api/tests/e2e/agent-archive-cross-tenant.spec.ts` | lineage archive `AGENT_IN_USE` | **Keep**; the new per-version delete guard mirrors its 409 shape |
| `apps/api/src/modules/agent-admin/__tests__/agent-admin.controller.test.ts` (delete) | delete passthrough | **Add** the 409 `AGENT_VERSION_IN_USE` case |
| `prompt-management/__tests__/prompt-management.service.test.ts`, `apps/api/src/modules/prompt-management/__tests__/prompt-management.controller.test.ts` | soft delete | **Add** the 409 `PROMPT_TEMPLATE_IN_USE` case |
| Harness `test_core_agent_resolution.py:235` | a pin behind active runs the pinned version | **Keep**; it becomes the parity reference for AC-1 |

### F-5 — Contract surface touched by Phase A

- New 409 codes on existing routes: `DELETE admin/agents/:id` (`AGENT_VERSION_IN_USE`), prompt-template delete (`PROMPT_TEMPLATE_IN_USE`), workflow `activate` (`AGENT_PIN_UNRESOLVED`).
- `AGENT_VERSION_DRIFT` is retired from the realtime lane, replaced by 404 `AGENT_VERSION_UNSERVABLE` for a pin that cannot be served.
- No schema change, no new routes, no workflow vocabulary change. The `apps/api` OpenAPI 4xx documentation and the five generated artifacts are regenerated for the new responses.
- Stage-3 gates: affected e2e (`agent-archive-cross-tenant`, agent-management contract, the `task-776` authz matrix), `api:openapi:check`, harness suite unchanged (parity reference only).

### F-6 — Risks noted

- **Cache.** A pinned spec cached apart from the active spec doubles the entries at most per pinned slug. The cap (`TEXT_SPEC_CACHE_MAX_ENTRIES = 500`) and the 15 s TTL still bound it.
- **Behaviour change on dev.** Workflows pinned behind the active version, if any were left after TASK-1181 phase 2, start RUNNING their pinned version instead of degrading. That is the intended meaning of a pin, but it means old prompts run until the workflow is republished. Phase C's `follow-active` addresses this.
- **The live summary keeps running the version it started with.** A consultation that started on v5 keeps v5 even after v6 is activated, as long as its workflow pins v5. This is intended (a fixed version per workflow), and it removes the mid-consultation break.

## Implementation Plan (draft; finalised after Phase 2, approval gate before code)

- **Phase A — lanes agree (OD-4).** Realtime lane serves pinned PUBLISHED or DEPRECATED versions (AC-1). Per-version archive guard (AC-2). Publish and activate check pins (AC-3). No new vocabulary.
- **Phase B — modes.**
  - Add `versionPolicy` on prompt bindings and fragments, and on `core.agent` `agentRef`. These are JSON fields with no Prisma column; confirm in Phase 2.
  - Update the DTOs, contract parity (`@arcaai/workflow-contract`) and the five generated API artifacts.
  - Migration per OD-1 (AC-12).
- **Phase C — cascade.**
  - A queued cascade on prompt approval and agent activation, through the existing publish services (AC-4, AC-5, AC-7, AC-10, AC-11).
  - Eval-gate handling (AC-6).
  - Provenance and audit events.
- **Phase D — visibility.** `updateAvailable` read-model fields, the impact-preview endpoint (AC-8), and the AC-9 execution-record gaps. Hand off to the UI ticket.

### Phase A plan (Phase 3, approved by the owner 2026-11-17)

Scope: AC-1, AC-2, AC-3 only. No schema change, no new routes, no graph vocabulary change. One writer, in this checkout on `dev-2.3`. No fan-out: the steps share `agent.service.module.ts` and the resolver chain.

#### Decisions taken in this plan (veto any before approval)

| Id | Decision |
|---|---|
| P-1 | A pin that can no longer be served is **404 `AGENT_VERSION_UNSERVABLE`** in the realtime lane, the same answer the harness gets from the by-version route. The node still degrades by name; nothing is substituted |
| P-2 | **Protected pins** = pins held by workflow versions in status PUBLISHED or DEPRECATED (the set `AgentUsageService.usage` already reads). DEPRECATED workflows are included because rollback can re-activate them |
| P-3 | Delete guards answer **409** with the blocking list, the same shape as `AGENT_IN_USE` (`agent.service.ts:483`): `AGENT_VERSION_IN_USE {workflows:[{slug,versionNumber}]}`; `PROMPT_TEMPLATE_IN_USE {agents:[{slug,versionNumber}], workflows:[{slug,versionNumber}]}` |
| P-4 | Workflow `activate` re-checks the compiled pins and refuses with **409 `AGENT_PIN_UNRESOLVED`** naming the node, slug and version |
| P-5 | `AgentVersionResolverService` moves into `AgentServiceModule` (provided and exported); `apps/api` `internal.module.ts:80` drops its local provider |

#### Steps, in file order (layer chain: services, then API)

| # | File | Change |
|---|---|---|
| A1 | `packages/applications/src/services/agent/agent.service.module.ts`, `apps/api/src/modules/internal/internal.module.ts` | P-5 |
| A2 | `agent/agent-version-resolver.service.ts` | `resolveVersion` accepts optional resolve options (`task`, `primaryBinding`) and forwards them to the shared resolver, so the text plane can ask for `TEXT_GENERATION` + `primaryBinding: 'mark'`. A miss throws `NotFoundException({ code: 'AGENT_VERSION_UNSERVABLE' })`. The internal route's response is unchanged (still 404) |
| A3 | `agent/text-agent-resolver.service.ts` | With `versionNumber`: take the agent from `AgentVersionResolverService`, run the unchanged `resolveFromAgent`, cache under `tenantId::dept::slug::selector@v<n>` (tenant first). Remove the drift throw. Without a pin, behaviour is unchanged |
| A4 | `consultation/live-documentation/live-documentation.service.ts` `resolveRealtimeAgentView` | With a pin, describe the pinned version through `AgentVersionResolverService` and drop the drift throw. The executor already turns a throw into a named degrade |
| A5 | `agent/agent.service.ts` `deleteById` | Before the soft delete, `AgentUsageService.usage(slug, versionNumber)`; any workflow gives 409 `AGENT_VERSION_IN_USE` (P-3). Existence is resolved first (`loadOwned`), so a foreign id is still 404 |
| A6 | `prompt-management/prompt-management.service.ts` `softDeletePromptTemplate` | After the ownership checks, collect the agent versions (PUBLISHED or DEPRECATED, same tenant) whose `agentPromptPins(instruction, compiledConfig)` names the template, plus the workflow versions (P-2) whose `compiledConfig.policyBindings.promptTemplateRefs` name it. Any hit gives 409 `PROMPT_TEMPLATE_IN_USE`. Reads go through `AgentRepository` / `WorkflowDefinitionRepository` from `@arcaai/domains` (no Prisma in the service) |
| A7 | `workflow-definition/workflow-definition.service.ts` `activate` | After the status check and before the transaction, for each `core.agent` pin in `compiledConfig`, require a PUBLISHED or DEPRECATED version in the tenant; otherwise 409 `AGENT_PIN_UNRESOLVED` (P-4) |
| A8 | `apps/api` agent-admin, prompt-template and workflow-definition controllers | `@ApiResponse(409)` documented on `DELETE admin/agents/:id`, the prompt-template `DELETE :id` routes (`prompt-template.controller.ts:139`, `prompt-management.controller.ts:259`) and `POST …/:id/activate` (`workflow-definition.controller.ts:468`). No decorator or authz change |
| A9 | `seed/__tests__/task-1045-arcaai-agent-pins.test.ts` header | Comment fix only: the harness runs a non-active pin since TASK-1038 |

#### Test list (each seen RED first, lowest sufficient layer)

| AC | Test (new unless marked) | Layer | RED today because |
|---|---|---|---|
| AC-1 | `text-agent-resolver.service.test.ts`: a pin on a non-active PUBLISHED version resolves THAT version's spec (models, prompt) — **replaces** the drift case at `:152` | unit | throws `AGENT_VERSION_DRIFT` |
| AC-1 | same file: a pin on a DEPRECATED version resolves | unit | drift |
| AC-1 | same file: a pin on a draft, deleted or unknown version is 404 `AGENT_VERSION_UNSERVABLE`; nothing is cached | unit | drift 409 |
| AC-1 | same file: pinned and active specs are separate cache entries; tenant B never gets tenant A's pinned entry — **replaces** `:469` | unit | one shared entry |
| AC-1 | `live-documentation.core-agent.task876.test.ts`: a node pinned behind active RUNS (TEXT called with the pinned spec, step OK, no degrade); the existing `:316` stays for the unservable case, now with 404 | unit | degrade |
| AC-1 | `agent-version-resolver.task1038.test.ts`: resolve options are forwarded; the default call is unchanged | unit | option not accepted |
| AC-1 parity | Harness `test_core_agent_resolution.py:235` unchanged; cited as the reference | — | — |
| AC-2 | `agent.archive.task1094.test.ts` (or a new `agent.delete-guard.task1182.test.ts`): deleting a non-active version pinned by a PUBLISHED workflow, or by a DEPRECATED one, is 409 `AGENT_VERSION_IN_USE` with the list; unpinned is still allowed; foreign id 404 | unit | delete succeeds |
| AC-2 | `prompt-management.service.test.ts`: deleting a template pinned by a PUBLISHED agent version, a DEPRECATED agent version, or a workflow binding is 409 `PROMPT_TEMPLATE_IN_USE`; unpinned is allowed; foreign id 404 before the guard | unit | delete succeeds |
| AC-2 | `agent-admin.controller.test.ts`, `prompt-management.controller.test.ts`: the 409 passes through unchanged | unit | — (pass-through pin) |
| AC-3 | `workflow-definition.lifecycle.task1036.test.ts`: activating a PUBLISHED version whose compiled pin names a deleted agent version is 409 `AGENT_PIN_UNRESOLVED`; a DEPRECATED pin activates; nothing is demoted on refusal | unit | activates |
| AC-2/3 e2e | `apps/api/tests/e2e/agent-version-pin-guards.task1182.spec.ts`: one live case each for agent delete 409, prompt delete 409 and activate 409, with the tenant-admin JWT, plus a cross-tenant 404 probe on each | e2e | routes return 200 |

#### Test-impact map (existing tests that change)

| Test | Action | Reason |
|---|---|---|
| `text-agent-resolver.service.test.ts:152`, `:469` | Update | The drift contract is retired (AC-1) |
| `live-documentation.core-agent.task876.test.ts:316` | Update the error (409 drift becomes 404 unservable); keep the fail-closed assertion | Same fail-closed rule, new cause |
| `internal.module` / `agent-version-internal.controller` tests | Re-run; the provider moved (P-5) | DI wiring |
| `apps/api/route-manifest.json`, `openapi.json`, portal, `vox-node` admin | Regenerate (five artifacts) | New 409 responses documented; no authz metadata change, so the `task-776` matrix assertions are unchanged |
| `task-1045-arcaai-agent-pins.test.ts` | Comment only | Stale statement |

Grepped for `AGENT_VERSION_DRIFT`, `AGENT_PIN_UNRESOLVED`, `AGENT_IN_USE`, `archiveLineage`, `softDeletePromptTemplate`, `AgentVersionResolverService`, `deleteById` and workflow `.activate(` in `*.test.ts`, `*.spec.ts` and harness `*.py`; nothing else asserts on these paths.

#### Gates

- **Stage 1:** each touched test file.
- **Stage 2:** `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`; `typecheck` and `lint` for `@arcaai/applications` and `@arcaai/api`.
- **Stage 3:**
  - `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`;
  - `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `api:openapi:check`, `api:portal:check`, `gen:admin:check`;
  - e2e: the new spec plus `agent-archive-cross-tenant` and `agent-management-contract` (`npx dotenv -e .env.test -- npx playwright test <filter>`, `RESET_DB=false` once seeded).
- **Harness suite:** not required (no harness change); run `pnpm harness:test:unit -k core_agent_resolution` as the parity check.

#### Rollout and rollback

- Ships on its own as the first Phase A release on `dev-2.3`.
- Effect on dev: workflows pinned behind the active version run their pinned version instead of degrading (F-6). After TASK-1181 phase 2 there are none in BCMCH.
- Rollback: revert the commit. There is no data migration.

### Phase B findings and plan (Phases 2–3, approved by the owner 2026-11-17)

Scope: AC-12 plus the storage and save-time half of the modes. Phase B changes **no runtime behaviour**: both lanes keep running `versionNumber` exactly as after Phase A. It gives every reference an explicit, stored mode so that Phase C has something to act on.

#### Findings (checked on `dev-2.3` @ `9bdf3af1d`)

| Id | Finding | Consequence |
|---|---|---|
| B-F1 | `core.agent` `agentRef` is a strict JSON schema (`packages/workflow-contract/src/node-config-schemas.ts:1034`, `additionalProperties: false`, `versionNumber` optional) | A new `versionPolicy` property is a contract change. It must be optional |
| B-F2 | `registryChecksum` (`node-registry.ts:578`) hashes only the semantic surface since TASK-1036; an additive OPTIONAL config property does not move it | No published workflow is flagged NEEDS_REVIEW by adding the property |
| B-F3 | The harness (`nodes/core.py:3655`) and the realtime lane read `agentRef` from the compiled artifact as a plain dict and use only `slug` / `versionNumber` | Unknown keys are ignored, so no Python or vocabulary change and no drain is needed |
| B-F4 | Workflow pins are recoverable: an authored graph carries `versionNumber` only when the author pinned; publish adds it only to the COMPILED copy (`publish-pins.ts:10`) | Workflows need **no data migration**: the mode is derived from the authored graph (OD-1 holds as written) |
| B-F5 | Prompt pins are NOT recoverable: `stampPromptPins` (`agent.service.ts:1786`) writes the stamped number into the AUTHORED instruction, with no marker, and `PromptVersion` keeps no approval history (only `PromptTemplate.approvedVersionNumber`) | A stamped pin cannot be told apart from one an admin chose. OD-1's "stamped → latest-approved" cannot be applied to existing rows. This needs **OD-6** |
| B-F6 | The request DTO takes `instruction` as `@IsObject()`, but **corrected during implementation**: the agent gate validates it against the strict `AGENT_INSTRUCTION_SCHEMAS` in `workflow-contract/src/agent-schemas.ts` (`additionalProperties: false`, single-template and fragment schemas) | `promptVersionPolicy` is added to both schemas, with the same placement rules as `promptVersionNumber` (only beside a template; per fragment in a composite) |
| B-F7 | Bindings are copied by the bundle export/import (`agent-bundle.ts`, kept only when the same row resolves), `cloneFromSystem` and reference-set sync | Each copy path must carry the policy |

#### Owner decision needed

| Id | Question | Recommendation |
|---|---|---|
| **OD-6** (decided 2026-11-17: **`pinned`**, as recommended) | Existing prompt bindings carry a number but no policy, and B-F5 means we cannot tell which were stamped. How should they be classed? | **Treat them as `pinned`**, so no existing agent ever moves without an admin choosing it. Phase B ships a read-only report (script, dry run) listing every binding whose pin equals the template's current approved version, the likely "was latest" candidates, for an admin to switch in bulk. New bindings default to `latest-approved` (OD-1 unchanged for new work). Alternative: treat them as `latest-approved`; then every such agent moves at its next prompt approval once Phase C ships |

#### Decisions taken in this plan (veto any before approval)

| Id | Decision |
|---|---|
| P-6 | Field names: a prompt binding (single-template form and each fragment) gets `promptVersionPolicy: 'pinned' \| 'latest-approved'`. `agentRef` gets `versionPolicy: 'pinned' \| 'follow-active'`. The resolved number stays stored next to the mode (`promptVersionNumber` / `versionNumber`) |
| P-7 | Effective mode when the key is absent. Agent binding: `pinned` if it has a number (OD-6), `latest-approved` if it has none (new binding). `agentRef`: `pinned` if the authored graph has `versionNumber`, `follow-active` if not. One pure helper per side in `@arcaai/workflow-contract` (`effectivePromptVersionPolicy`, `effectiveAgentRefPolicy`) |
| P-8 | Save-time behaviour, the only behaviour Phase B adds: `stampPromptPins` RE-STAMPS a `latest-approved` binding to the template's current approved version on every draft save, import or clone, and keeps a `pinned` number as authored. Publish freezes as today |
| P-9 | Contradictions are blocking publish findings: `versionPolicy: 'pinned'` without `versionNumber` → `AGENT_REF_POLICY_CONFLICT`; `follow-active` with an authored `versionNumber` → the same finding. On the prompt side, `pinned` without a number is already refused (`PROMPT_VERSION_UNPINNED`) |
| P-10 | The compiled artifact records the effective policy on every `core.agent` `agentRef` (`pinAgentNodes`) and per prompt pin (`policyBindings.promptTemplateRefs[].policy`), so Phase C reads intent from the ACTIVE published artifact and never from a draft |

#### Steps, in file order

| # | Package / file | Change |
|---|---|---|
| B1 | `workflow-contract`: `node-config-schemas.ts` (`versionPolicy` enum, optional), `agent-instruction.ts` (`BoundTemplateRef.policy` + `effectivePromptVersionPolicy`), new pure `effectiveAgentRefPolicy`, `publish-findings.ts` (`AGENT_REF_POLICY_CONFLICT`), and the compiled-config schema if `compiled-config-schema.data-contract.task1036.test.ts` shows `agentRef` / `promptTemplateRefs` are strict there |
| B2 | `applications`: `agent.service.ts` `stampPromptPins` / `pinFor` (P-8); `publish-pins.ts` `pinAgentNodes` and the `promptTemplateRefs` builder (`workflow-definition.service.ts:2828`) (P-10) |
| B3 | `applications`: copy paths carry the policy: `agent-bundle.ts` (a `latest-approved` binding re-stamps in the target tenant; `pinned` keeps today's same-row rule), `cloneFromSystem`, reference-set sync |
| B4 | `packages/database/scripts/task-1182-prompt-policy-report.ts`: read-only report for OD-6 (dry run only, no writes, same runner shape as TASK-1181) |
| B5 | `apps/api` DTO descriptions for `instruction` and the graph `agentRef`; regenerate the five artifacts |

#### Test list (each seen RED first)

| AC / decision | Test | Layer |
|---|---|---|
| AC-12, P-7 | `effectiveAgentRefPolicy` / `effectivePromptVersionPolicy`: every absent / present / number combination | unit (workflow-contract) |
| P-9 | publish findings: `pinned` without a number and `follow-active` with a number are blocking `AGENT_REF_POLICY_CONFLICT`; valid combinations raise nothing | unit (workflow-contract) |
| B-F1/B-F2 | `core.agent` schema accepts `versionPolicy` and rejects other values; `registryChecksum` unchanged (extend `node-registry.semantic-checksum.task1036.test.ts`) | unit |
| P-8 | `agent.prompt-pin.task1036.test.ts`: a `latest-approved` binding re-stamps to the current approved version on update; a `pinned` binding keeps its number; a binding with a number and no key (OD-6) keeps it | unit |
| P-10 | `workflow-definition.publish-pins.task1036.test.ts`: the compiled `agentRef` carries the effective policy; `promptTemplateRefs[].policy` is recorded | unit |
| B3 | `agent.portability.task884.test.ts` and `tenant-reference-set.service.test.ts`: the policy survives export/import and clone; `latest-approved` re-stamps in the target | unit |
| AC-12 | migration proof: an existing published workflow (no `versionPolicy`) compiles to the SAME pins as before, and its derived mode is `pinned` / `follow-active` from the authored graph; a seeded agent's derived prompt mode is `pinned` | unit (seed fixtures) |
| B4 | the report lists only bindings whose pin equals the approved version and writes nothing | unit |

#### Test-impact map

| Test | Action |
|---|---|
| `workflow-contract` schema tests (`agent-schemas.task890/1036`, `core-contract.test.ts`) | Extend for the new property; existing assertions unchanged |
| `compiled-config-schema.data-contract.task1036.test.ts`, `compiler.data-contract.task1036.test.ts` | Update if the compiled shape gains `policy` (P-10) |
| `seed-safety.task1036.test.ts` (`pinAgentNodes`) | Update the expected compiled `agentRef` to include `versionPolicy` |
| `agent.prompt-pin.task1036.test.ts`, `agent.composite-publish.task947.test.ts` | Extend (P-8); the "re-binding without a number re-stamps" behaviour is kept |
| `workflow-definition.clone-from-system-publish.task930.test.ts`, `…promote-to-system-publish.task930.test.ts` | Re-run; update if the compiled snapshot includes the policy |
| Seeded workflow library (`28-…`, `29-…`, `30c-…generated.ts`) | **Corrected during implementation: regenerated** (`seed:regen:workflows`). `seed-safety.task1036` requires the committed artifact to equal what regen compiles, and compiled refs now carry the mode. The diff is the mode fields only (prompt refs `policy: pinned`, graph refs `versionPolicy: follow-active`) plus each blob's checksum |
| Five API artifacts | Regenerate (DTO descriptions change) |

#### Gates

- **Stage 2:** `vitest related`; typecheck and lint for `@arcaai/workflow-contract`, `@arcaai/applications`, `@arcaai/api`.
- **Stage 3:** the turbo filter, the five artifacts and their checks, e2e `agent-management-contract`.
- **Harness:** `test_replay_compat` plus the two pin modules, as proof that B-F3 holds (no Python change expected).

#### Rollout

Ships on its own after Phase A. It moves nothing at deploy: existing rows derive `pinned` / `follow-active` and no version changes. Rollback is a revert. Policy keys written by Phase B into drafts are ignored by older code.

Test-impact map for Phases C–D: produced when each phase is planned. Grep at least `AGENT_VERSION_DRIFT`, `PROMPT_VERSION_UNPINNED`, `stampPromptPins`, `resolvePublishPins`, `archiveBlockers`, `agentRef`, the `task-776-*` e2e matrix, the harness replay-compat tests, and the workflow-contract parity fixture.

Stage-3 gates (from the risk flags): e2e for the changed admin routes plus the regenerated five artifacts; workflow-contract parity; harness replay-compat if the harness resolver changes; cross-tenant e2e for the cascade.

## Phase C plan

**Approved by the owner, 2026-11-18:** the plan is approved as written. OD-7…OD-11 were accepted as recommended, and P-11…P-21 stand with no vetoes. Implementation waits until Phase B (`fbbb579f8`, `d275631b3`) is pushed and the owner says go.

Written 2026-11-18 on `agent/task-1182-phase-c-plan-c9bf9c`, based on `7b3963e43`, which includes Phase B `fbbb579f8`.

**Summary.** Phase C makes the modes act. Approving a prompt version moves every `latest-approved` binding of an ACTIVE agent version in the same tenant: a new agent version is published through the normal paths, and activated per OD-2. Activating an agent version, the cascade's own activations included, moves every `follow-active` node of an ACTIVE workflow version in the same tenant: a new workflow version is published and activated. One queued job runs per trigger (OD-3), is keyed on the trigger so it is idempotent, and coalesces so one approval gives at most one new version per lineage. `pinned` never moves. Two blocking gaps were found in today's code (C-F1, C-F2). Each needs an owner answer before code (OD-7, OD-8).

Scope: AC-4, AC-5 (moves only: the `updateAvailable` read model is Phase D), AC-6, AC-7, AC-10, AC-11. AC-8 (impact preview) and AC-9 (execution record) stay in Phase D. **Depends on Phase B.** It reads the stored modes and the compiled `versionPolicy` (P-10), so it ships after Phase B or together with it, never alone.

### Phase C findings (checked on this branch, 2026-11-18)

| Id | Finding | Consequence |
|---|---|---|
| **C-F1** | `approveTemplate` (`prompt-management.service.ts:789`) returns early when the template is `APPROVED` **and** `approvedVersionNumber != null`. A content edit of an APPROVED template (`updatePromptTemplate`, `:655` `wasApprovedLiveEdit`) mints v7 and keeps `status: APPROVED`, so a later Approve click is a no-op and `approvedVersionNumber` stays at v6. The other route, PATCHing the status back to DRAFT first (the console offers DRAFT/PUBLISHED, `template-form-dialog.tsx:531`), takes the template out of clinical resolution until it is approved again | **The Phase C trigger cannot fire for a re-approval**, and re-approval is the main case. Needs **OD-7** |
| **C-F2** | The only eval gate that runs is the one at template approval (`EvalPromotionGateService.evaluatePromotion`, `eval-promotion-gate.service.ts:157`). It finds `config.evalGate` on workflow NODES bound to the template, and in `block` mode it refuses the approval itself with 409 `EVAL_GATE_FAILED`. The agent's `instruction.evalGate` is stored, stripped on copy (`agent-bundle.ts:157`) and evaluated **nowhere**. Agent `publish` (`agent.service.ts:887`) runs no eval | "An agent with an eval gate" (OD-2, AC-6) has no runner. Needs **OD-8** |
| C-F3 | Prompt movement has a single source: approval. Agent activation has two writers, `publish` with `activate !== false` (`agent.service.ts:915`) and `activate` (rollback, `:1004`). Both broadcast `ResourceUpdated` (`action: 'publish'` / `'activate'`) after the write | Two enqueue sites on the agent side. Rollback is an activation (**OD-9**) |
| C-F4 | `AgentService.newVersion` (`:931`) copies `instruction` verbatim and does **not** call `stampPromptPins` (which only `create` `:731`, `update` `:803` and bundle import `:1726` call). `publish` does not re-stamp either. An admin draft saved while T was at v6, and published after T v7's cascade, would therefore publish v6 again: a silent move backwards | The cascade must stamp explicitly, and `publish` must re-stamp `latest-approved` bindings (P-14) |
| C-F5 | Agent `publish` is deliberately not a CAS ("a publish never 412s on unrelated metadata drift", `:921`). `demoteExistingActive` demotes whatever is active | Without a guard, a cascade built on base v5 could demote an admin's v6, published in the meantime, and lose that edit. AC-11 needs an explicit base check (P-13) |
| C-F6 | Workflow `createDraft` refuses while a draft is open (`OPEN_DRAFT_EXISTS`, `workflow-definition.service.ts:671`). A `follow-active` node carries no number in the AUTHORED graph (P-7/P-9), and publish freezes the active agent version into the compiled copy only (`publish-pins.ts:10`) | A workflow move = mint a new version whose authored graph is the ACTIVE version's graph, unchanged, then publish. The compile does the moving. No graph rewrite is needed, and an open draft is safe to leave alone (P-15) |
| C-F7 | The reference graph is acyclic. Prompt → agent (binding) → workflow (`core.agent`) are the only versioned edges. Agent → agent fallback (`parameters.fallback.agentSlug`, `agent-schemas.ts:197`) is resolved by slug at run time and carries no version, and no node references a workflow version | "A follows B, which follows A" cannot arise from today's vocabulary. The cascade still enforces it structurally (P-17), so a future edge cannot add a loop silently |
| C-F8 | Provenance can live on the existing `_metadata` JSONB of `Agent` and `WorkflowDefinition` (`agent.prisma`, `workflow-definition.prisma`); no column is needed. `NotificationCategory` IS a Prisma enum (`enums.prisma:191`), so a new notification kind needs a migration | No schema change for provenance. The AC-6 notification forces **OD-11** |
| C-F9 | Queue pattern to copy: `GateEditMiningQueue` / `GateEditMiningProcessor` (port interface, `JobQueue` enum member, `QUEUE_CONCURRENCY` row pinned by `queue-concurrency.test.ts`, `jobId` without `:`, `postponeIfTenantLocked`, `createWorkerSession`). Processors run in the API process | Plumbing exists; one new queue |
| C-F10 | A tenant agent can bind a SYSTEM library template (`approveTemplate` authorization note, `:742`), and Phase A's template guard does not see those cross-tenant bindings (Known limitation A6) | A SYSTEM approval must not move tenant agents (AC-10, OD-5). Under **OD-10**, Phase C moves nothing in SYSTEM or across tenants |
| C-F11 | `task-1182-prompt-policy-report.ts` lists `pinned` bindings of active versions whose pin equals the approved version ("was latest" candidates). After Phase C an admin's switch of a candidate to `latest-approved` has a real effect: it moves at the next approval | The report gains a second, read-only listing: `latest-approved` bindings BEHIND their approved version (a stale move, i.e. a lost or failed job). It is the operator's reconcile check (P-18) |

### Owner decisions needed (each with a recommendation)

| Id | Question | Recommendation |
|---|---|---|
| **OD-7** | C-F1: re-approving an APPROVED template whose content moved past `approvedVersionNumber` does nothing today. Fix it in Phase C? | **Yes, as step C1.** `approveTemplate` short-circuits only when `approvedVersionNumber` already equals the latest version matching the live content. Otherwise it runs the full approval path (syntax check, screen, eval gate, OCC) and pins the new version. The template keeps serving v6 throughout, never going dark. Without this, `latest-approved` only moves after the DRAFT detour, which takes the prompt offline. Alternative: keep the no-op and document the DRAFT flip, which is worse for clinical continuity |
| **OD-8** | C-F2: what is "the eval gate" in OD-2 / AC-6? | **The approval's own verdict.** It already ran on exactly this prompt version, so the cascade reuses it rather than running a second eval. `block` + fail: the approval is refused, so nothing cascades (unchanged). `warn` + evaluated and failed: the cascade CREATES and publishes the agent version but does NOT activate it (AC-6 "held"), then notifies and audits. `off`, no golden set, or pass: activate. The agent's `instruction.evalGate` stays unread, and wiring an agent-level eval runner is a separate ticket. For a workflow move (agent activation), no eval runs, as with a manual workflow publish today; the publish gate's blocking findings still stop it |
| **OD-9** | Does `follow-active` follow a ROLLBACK (`activate` of an older agent version) as well as a forward publish? | **Yes, every activation.** The name says it, and it is what makes an agent rollback actually roll back live workflows (otherwise the TASK-1181 class of surprise returns in reverse). Deprecating the active version activates nothing, so nothing moves; the workflow keeps running its DEPRECATED pin (OD-21) |
| **OD-10** | Do approvals or activations in the **SYSTEM** tenant cascade inside SYSTEM, and do they move tenant agents that bind SYSTEM templates? | **No to both.** SYSTEM content changes only by `promote-to-system` (TASK-930 D-8), and an automatic SYSTEM cascade would change what every new tenant clones next with no promotion act. A tenant binding to a SYSTEM template gets `updateAvailable` in Phase D (OD-5), never a move. The job refuses any trigger whose tenant is SYSTEM (no-op plus a log line) |
| **OD-11** | C-F8: the AC-6 admin notification needs a new `NotificationCategory` value, which is an additive Prisma enum migration (`ALTER TYPE … ADD VALUE`). Accept it? | **Yes, `VERSION_CASCADE_HELD`**, one value with fixed catalogue copy (no PHI), sent to the user who approved or activated. The audit sys-event is written whatever the answer. Alternative: no notification in Phase C, only the audit event plus Phase D's read model. That drops the "notification" half of AC-6 |

### Decisions taken in this plan (veto any before approval)

| Id | Decision |
|---|---|
| P-11 | **Who moves.** Agent side: only the ACTIVE, PUBLISHED, ENABLED version of each lineage in the trigger's tenant whose AUTHORED `instruction` has a `latest-approved` binding (single template or any fragment) on the approved template, read with `effectivePromptVersionPolicy`. A non-active version never moves. Workflow side: only the ACTIVE, PUBLISHED, ENABLED version of each lineage whose COMPILED `agentRef` (P-10) has `versionPolicy: 'follow-active'` on the activated slug and a frozen number ≠ the activated one. A binding already at the target version is a no-op (AC-11) |
| P-12 | **How it moves, through the normal paths.** Agent: `newVersion(activeId)` → stamp the `latest-approved` bindings to the template's CURRENT approved version (the same `stampPromptPins` rule as P-8) → `publish(id, { activate: <OD-8 verdict> })`. All publish findings run. Workflow: mint `maxN + 1` with the active version's authored `graph` unchanged and `parentVersionId` = active (C-F6) → `publishEntity(…, { activate: true })`. Every publish gate runs, `AGENT_PIN_UNRESOLVED` included. New internal service methods: `AgentService.advancePromptPins` and `WorkflowDefinitionService.advanceAgentPins`. No new HTTP route, and no row is ever edited in place |
| P-13 | **Race safety (AC-11).** (a) The BullMQ `jobId` is the trigger: `prompt__<tenantId>__<templateId>__v<n>` / `agent__<tenantId>__<slug>__v<n>` (no `:`, C-F9). (b) Before creating, the executor checks the lineage for a version whose `_metadata.versionCascade.key` equals the trigger key, so a retry after a partial run is a no-op. (c) The activation re-reads the lineage inside the publish transaction and refuses if the active version is no longer the base it was built from (`VERSION_CASCADE_BASE_MOVED`). The job then rebuilds once from the new active version, so an admin's concurrent publish is never demoted by a stale copy. (d) Queue concurrency is **1** (single-flight, added to the `queue-concurrency.test.ts` table), so two triggers on one lineage never interleave |
| P-14 | **Publish re-stamps `latest-approved` (C-F4).** `AgentService.publish` re-applies P-8 to `latest-approved` bindings before compiling, so whatever is published names the approved version at publish time, the way a workflow freezes `follow-active` at publish. `pinned` bindings are untouched. This is the one behaviour change to an existing route |
| P-15 | **Open drafts are left alone.** The cascade does not touch, rebase or refuse an open agent or workflow draft. With P-14 and C-F6 a later publish of that draft cannot move a `latest-*` reference backwards. Its `pinned` references are the author's choice. The workflow cascade bypasses `OPEN_DRAFT_EXISTS` because it mints a PUBLISHED version, not a draft |
| P-16 | **Coalescing.** A prompt job moves all its agents first, then runs the workflow step ONCE for the whole set of slugs it activated. A workflow that pins two moved agents therefore gets one new version, not two. The agent activations inside a prompt job do NOT enqueue separate agent jobs: the job's own workflow step covers them. Manual activations enqueue an agent job |
| P-17 | **Loops and bounds.** A cascade job carries `cause` (the root trigger key) and a visited set of `(kind, tenantId, slug, targetVersion)`. A lineage is moved at most once per job, and the walk depth is fixed at 2 (prompt → agent → workflow). Anything else is refused as `VERSION_CASCADE_CYCLE` with an audit event. Today this cannot fire (C-F7); it exists so that a future versioned edge cannot loop silently |
| P-18 | **Provenance and audit.** Each cascade-created version stores `_metadata.versionCascade = { key, cause: 'prompt-approved' \| 'agent-activated', templateId?, versionNumber, slug?, triggeredBy, jobId, at }`, plus the normal `parentVersionId`. The normal service paths emit their usual `ResourceCreated` / `ResourceUpdated` events, with `data.cascade = { key, cause }` added. One summary `ResourceUpdated` event per job on the trigger resource (`action: 'versionCascade'`) lists `moved`, `held`, `failed` and `skippedPinned` counts, so audit can answer "what did approving v7 do" |
| P-19 | **Actor.** The job runs in `createWorkerSession({ kind: 'version-cascade', tenantId, userId: <approver or activator> })` with the CLS tenant set (roleless, no super-admin bypass). Rows are attributed to the human who triggered them. Every repository read is tenant-scoped by that CLS tenant, and the executor asserts `row.tenantId === job.tenantId` on every row it loads (AC-10) |
| P-20 | **Failure.** Transient errors (DB, Redis) retry 3× with exponential backoff. A blocking publish finding is terminal: no retry, the lineage keeps its current version, and the item lands in `failed` with the finding codes, then gets a notification (OD-11) and an audit event. One lineage's failure never stops the others. `postponeIfTenantLocked` defers the job during a checkpoint restore |
| P-21 | **Enqueue.** Trigger sites call an injected `IVersionCascadeQueue.enqueue` AFTER their transaction commits, as an optional trailing dependency (the fixture-arity rule other ports follow). A failed enqueue never fails the approval or activation: the response gains `cascade: { queued: false }`, an error is logged, and the P-18 report finds the stale bindings (C-F11). A successful one returns `cascade: { queued: true, jobId }`. The queue port lives in its own small `VersionCascadeQueueModule`, so `AgentServiceModule` / `PromptManagementServiceModule` never import the processor module (which imports them back: no DI cycle) |

### Acceptance criteria added by this plan (Given/When/Then; each becomes a test)

- **AC-C1 (OD-7).** Given an APPROVED template serving v6 whose content was edited (v7 exists), when it is approved, then v7 is screened and gated, `approvedVersionNumber` becomes 7, and the cascade is enqueued once. Given no newer content, the approval is still a no-op and nothing is enqueued.
- **AC-C2 (P-14).** Given an agent draft whose `latest-approved` binding was stamped v6 at save, when T v7 is approved and then the draft is published, then the published version names v7.
- **AC-C3 (P-13c).** Given a prompt job built on agent base v5, when an admin publishes v6 before the job activates, then v6 stays active and the job rebuilds on v6 (or stops if v6 already names T v7). No version is lost and none is duplicated.
- **AC-C4 (P-16).** Given a workflow whose two nodes follow agents A and B, both of which bind T `latest-approved`, when T v7 is approved, then exactly one new workflow version is published, pinning the new A and the new B.
- **AC-C5 (OD-9).** Given a workflow following agent X at v5, when an admin activates X v3 (rollback), then a new workflow version pins v3. When X v5 is deprecated with nothing else active, then no workflow version is created.
- **AC-C6 (OD-10).** Given a SYSTEM template approval, or a tenant agent bound `latest-approved` to a SYSTEM template, then no version is created in any tenant or in SYSTEM.
- **AC-C7 (P-20).** Given two agents moving on one approval, where one's publish has a blocking finding, then the other still moves, the failing lineage keeps its active version, and the summary event lists one `moved` and one `failed` with the finding code.

### Steps, in file order (layer chain)

| # | Package / file | Change |
|---|---|---|
| C0 | `packages/database`: `enums.prisma` `NotificationCategory` + migration (only if OD-11 = yes), `gen:*` | Additive enum value; `02-database-prisma.md` migration workflow |
| C1 | `domains`: `JobQueue.enum.ts` (`VersionCascade`); generated `NotificationCategory` | Enum members |
| C2 | `workflow-contract`: `version-policy.ts` | Pure helpers: `bindingsFollowingTemplate(instruction, templateId)` → paths of `latest-approved` bindings, and `compiledFollowActiveRefs(compiledConfig, slug)` → node ids. Pure planner `planVersionCascade(facts)` → `{ moves, skippedPinned, noops }`, which applies P-11, P-16 and P-17 to facts the service reads |
| C3 | `applications/prompt-management/prompt-management.service.ts` `approveTemplate` | OD-7 short-circuit fix (AC-C1). Pass the approval verdict (`mode`, `evaluated`, `passed`) and `cascade` enqueue (P-21). SYSTEM tenant: no enqueue (OD-10) |
| C4 | `applications/agent/agent.service.ts` | P-14 re-stamp in `publish`. New `advancePromptPins(activeId, trigger)` (P-12, P-13b/c, P-18). Enqueue an agent job after `publish(activate)` and `activate` (C-F3, OD-9), except inside a cascade job (P-16) |
| C5 | `applications/workflow-definition/workflow-definition.service.ts` | New `advanceAgentPins(activeId, trigger)` (P-12, C-F6, P-13b/c, P-18) |
| C6 | `applications/version-cascade/` (new: `IVersionCascadeQueue.ts`, `version-cascade.queue.ts`, `version-cascade.queue.module.ts`, `version-cascade.service.ts`, `version-cascade.processor.ts`, `version-cascade.service.module.ts`, `index.ts`) | The queue port, the executor (reads facts → `planVersionCascade` → calls C4/C5 → summary event, notifications), and the processor (worker session P-19, tenant lock, retries P-20). `QUEUE_CONCURRENCY[VersionCascade] = 1` |
| C7 | `applications/notification/notification-catalogue.ts` | `VERSION_CASCADE_HELD` copy (OD-11) |
| C8 | `apps/api` | Import `VersionCascadeServiceModule`. Response DTO field `cascade` on approve, publish and activate (`@ApiPropertyOptional`); regenerate the five artifacts. No new route, no authz change |
| C9 | `packages/database/scripts/task-1182-prompt-policy-report.ts` | Second read-only listing: `latest-approved` bindings behind their approved version, and `follow-active` refs behind the active agent version (C-F11). Still writes nothing |

### Test list (each seen RED first, lowest sufficient layer)

| AC | Test (new unless marked) | Layer | RED today because |
|---|---|---|---|
| AC-4, AC-5, P-11, P-16, P-17 | `workflow-contract/__tests__/version-cascade-plan.task1182.test.ts`: `latest-approved` single and fragment bindings move; `pinned` → `skippedPinned`; already at target → noop; non-active versions ignored; two nodes on two moved agents → one workflow move; a synthetic cycle → `VERSION_CASCADE_CYCLE` | unit | module missing |
| AC-C1 | `prompt-management.service.test.ts`: re-approval of an edited APPROVED template pins v7 and enqueues once; an unchanged one stays a no-op with no enqueue; **update** the existing idempotency expectation it supersedes | unit | no-op returns early |
| AC-4, AC-6 (OD-8) | `prompt-management.service.test.ts`: approval enqueues `{ templateId, versionNumber, verdict }` with the `prompt__…` jobId after commit; a failed enqueue returns 200 with `cascade.queued: false`; a SYSTEM approval enqueues nothing | unit | no port |
| AC-C2 | `agent.prompt-pin.task1036.test.ts`: publish re-stamps `latest-approved` to the current approved version; `pinned` is untouched | unit | publish does not stamp |
| AC-4, AC-11, AC-C3 | `agent.advance-prompt-pins.task1182.test.ts` (new): new version via `newVersion` + stamp + publish; provenance on `_metadata`; a retry with the same key → noop; base moved → `VERSION_CASCADE_BASE_MOVED`, then one rebuild | unit | method missing |
| AC-6 | same file: `warn` + failed verdict → published, NOT active, previous version still active | unit | — |
| AC-7, AC-C5 | `workflow-definition.advance-agent-pins.task1182.test.ts` (new): new version with an unchanged authored graph whose compiled pin is the activated version; an open draft is untouched and not refused; `pinned` nodes are unchanged; a blocking finding leaves the active version as it was | unit | method missing |
| AC-C5 (OD-9) | `agent.lineages.task965.test.ts` (extend): `activate` and `publish(activate)` enqueue an agent job; `deprecate` and `publish({activate:false})` do not | unit | no port |
| AC-10, AC-C6, P-19 | `version-cascade.service.task1182.test.ts` (new): a tenant-A job reads and writes only tenant-A rows (a foreign row in the fixture → refused); SYSTEM job → no-op; worker session roleless with the triggering userId | unit | module missing |
| AC-C4, AC-C7, P-18, P-20 | same file: coalesced workflow move; partial failure keeps going; summary event counts; held → notification (OD-11) | unit | — |
| P-13d, C-F9 | `queue-concurrency.test.ts`: `VersionCascade` declared, 1, added to the single-flight assertion (**update** "keeps the three single-flight queues at 1" to four) and to the DB-bound pool budget it checks | unit | queue undeclared |
| AC-10 e2e | `apps/api/tests/e2e/version-cascade-cross-tenant.task1182.spec.ts`: approve in tenant A, poll A's agent versions until moved, and assert tenant B's twin lineage and SYSTEM are unchanged. Same shape for an agent activation → workflow | e2e | no cascade |
| AC-12 | seed proof: running the planner over the seeded library moves nothing (every legacy binding is `pinned` under OD-6, and every seeded `follow-active` ref already equals the active version) | unit (seed fixtures) | — |
| C9 | `task-1182-prompt-policy-report.test.ts` (extend): the stale listing lists only bindings behind their target and writes nothing | unit | listing missing |

### Test-impact map (existing tests that change)

Grepped in `*.test.ts(x)`, `*.spec.ts` and harness `*.py` for `approveTemplate(`, `.activate(`, `stampPromptPins`, `latest-approved`, `follow-active`, `OPEN_DRAFT_EXISTS`, `QUEUE_CONCURRENCY`, `JobQueue)`, `prompt-policy-report`, `AGENT_VERSION_DRIFT`, `PROMPT_VERSION_UNPINNED`, `resolvePublishPins`, `archiveBlockers`, `agentRef`.

| Test | Action | Reason |
|---|---|---|
| `prompt-management.service.test.ts` (idempotent approve cases; TASK-983 R5 self-heal `:3418`) | Update the "already approved" expectation for edited content; keep the self-heal | OD-7 |
| `prompt-management.approve-screening.task1047`, `.syntax-gate.task1094`, `.screening-override.task1131`, `.action-confirmation.task1057` | Re-run. Add one case each where needed: a re-approval now reaches the screen and the syntax gate | OD-7 widens the path they guard |
| `agent.prompt-pin.task1036.test.ts`, `agent.composite-publish.task947.test.ts` | Extend (P-14). The compiled-prompt expectations may gain the re-stamped number | Publish now stamps |
| `agent.lineages.task965.test.ts`, `apps/api/.../agent-admin.lineages.task965.test.ts`, `workflow-definition.lineages.task965.test.ts` (+ api twin) | Extend for enqueue; response shape gains optional `cascade` | C-F3 |
| `workflow-definition.lifecycle.task1036.test.ts`, `workflow-definition.controller.task1036.test.ts` (`OPEN_DRAFT_EXISTS`) | Keep unchanged: `createDraft` still refuses; only the internal cascade path bypasses it | P-15 |
| `workflow-definition.publish-pins.task1036.test.ts` | Keep; reused as the fixture source for C5 | — |
| `queue-concurrency.test.ts`, `queue-admin.service.test.ts` | Update for the new queue | C-F9 |
| `notification-*.task1104` catalogue tests | Update if they pin the category list (OD-11) | New enum value |
| `apps/api/tests/e2e/task-776-*` authz matrix, route manifest | Unchanged: no new route, no authz change | — |
| Harness `test_replay_compat`, pin modules | Unchanged: no harness change, no vocabulary change | — |
| `workflow-contract` parity fixture, `seed-safety.task1036` | Unchanged unless C2 changes an exported compiled shape; it does not (new pure functions only) | — |
| Admin-console `finding-fixes.ts` / `problem-row.task1080.test.tsx` | Add a fix hint if `VERSION_CASCADE_BASE_MOVED` / `VERSION_CASCADE_CYCLE` become publish-finding codes. Plan: they are job outcomes, not findings, so no change is expected | Lesson from the Phase B turbo gate |

### Gates

- **Stage 2:** `vitest related` over the changed files; typecheck and lint for `@arcaai/workflow-contract`, `@arcaai/domains`, `@arcaai/applications`, `@arcaai/database`, `@arcaai/api`.
- **Stage 3:**
  - turbo `build lint typecheck test --filter=...[dev-2.3]`;
  - DB (only with OD-11): migration per `02-database-prisma.md`, drift diff empty, `gen:*:check`;
  - five artifacts plus `api:openapi:check`, `api:portal:check`, `gen:admin:check`;
  - e2e `version-cascade-cross-tenant.task1182`, `agent-version-pin-guards.task1182`, `agent-management-contract`. The cascade e2e needs a publishable stack (guardrail screen and staged weights; Phase A gates); if they are absent it is NOT RUN with that reason;
  - harness `-k replay_compat` as a no-change proof.

### Lanes

One writer, sequential (C0 → C9). C3, C4 and C5 share the trigger port and the provenance shape, and C4/C5 are called by C6, so splitting them would need a frozen contract for little gain. If time matters, the only safe split, after C2 and the `IVersionCascadeQueue` interface are committed, is lane P (C3 + C4, prompt → agent) and lane W (C5 + its tests, workflow), each in its own worktree. C6 lands last, after both merge.

### Rollout and rollback

- On deploy nothing moves by itself. Every pre-Phase-B binding is `pinned` (OD-6), and seeded `follow-active` refs already equal the active version (AC-12 seed proof). Run C9's report before and after on dev.
- The first real moves come from new or switched `latest-approved` bindings, and from manual agent activations of workflows that `follow-active` (which is most seeded workflows, P-7). **This is the visible change:** after Phase C, activating an agent republishes the workflows that follow it, which removes the TASK-1181 phase-2 republish step.
- Kill switch: none proposed (no dead knobs). Rollback is a revert. Versions already created by the cascade stay as ordinary published versions and can be rolled back with `activate`.

Open questions for the owner: **OD-7, OD-8, OD-9, OD-10, OD-11** above, plus a veto window on P-11…P-21.

## Implementation Summary

### Phase C (2026-11-18, branch `agent/task-1182-phase-c-impl` off `dev-2.3@05469a4cf`, not merged)

| Step | Change |
|---|---|
| C0 (OD-11) | `NotificationCategory.VERSION_CASCADE_HELD` (`enums.prisma`) + migration `20261118120000_task_1182_notification_category_version_cascade_held` (one `ALTER TYPE … ADD VALUE`); generated domain enum; fixed catalogue copy in `notification-catalogue.ts` |
| C1 | `JobQueue.VersionCascade`. **Correction against the plan (C-F8):** `AgentEntity` and `WorkflowDefinitionEntity` did NOT surface the existing `_metadata` column (the base declares `metaData` but does not wire it), so a provenance write was silently dropped. Both entities now carry it, the `PromptTemplateEntity` precedent. Still no schema change |
| C2 | `workflow-contract/src/version-cascade.ts`: `planPromptCascade`, `planAgentFollowCascade`, `compiledAgentRefFacts` (compiled `versionPolicy`, else derived from the authored graph, else `pinned`), `VERSION_CASCADE_CYCLE` |
| C3 (OD-7) | `approveTemplate`: returns early only when no snapshot newer than `approvedVersionNumber` exists; otherwise the full approval path runs and pins the newer version. After the commit it enqueues `prompt-approved` with the approval's own eval verdict (OD-8); never for SYSTEM (OD-10). Response gains optional `cascade` |
| C4 | `AgentService`: `publish` re-stamps NUMBERED `latest-approved` bindings (P-14; an unpinned binding is still refused `PROMPT_VERSION_UNPINNED`) and records `_metadata.versionCascade` when called by the cascade (P-18); `publish(activate)` and `activate` enqueue `agent-activated` (OD-9) except inside a prompt cascade (P-16) and in SYSTEM; new `advancePromptPins` (P-12, P-13b/c, draft withdrawn on refusal) |
| C5 | `WorkflowDefinitionService`: `createDraft`'s mint extracted to `mintDraftFrom`; new `advanceAgentPins` mints from the ACTIVE version's authored graph unchanged and publishes it (P-12, C-F6), bypassing `OPEN_DRAFT_EXISTS` (P-15); `publishEntity` gains internal options: provenance (P-18) and `expectedActiveId`, checked inside the publish transaction before anything is demoted (`VERSION_CASCADE_BASE_MOVED`, P-13c) |
| C6 | `services/version-cascade/`: `IVersionCascadeQueue` (port, key, provenance helpers), `VersionCascadeQueue` (jobId = trigger key, 3 attempts, never throws), `VersionCascadeService` (executor: tenant-pinned, planner-driven, rebuild-once on base moved, refusals reported, transient errors retried, one summary event, held/failed notification), `VersionCascadeProcessor` (CLS tenant + roleless `version-cascade` worker session attributed to the triggering user, CONFIG_CONTENT tenant lock); `VersionCascadeQueueModule` (enqueue half, imported by the agent and prompt modules) and `VersionCascadeServiceModule` (worker, hosted by the API `WorkflowDefinitionModule`). `QUEUE_CONCURRENCY[VersionCascade] = 1`, DB-bound |
| C7 | Catalogue copy (with C0) |
| C8 | `cascade` on `AgentResponse` and `PromptTemplateResponse`; `openapi.json`, both portal specs and `vox-node` admin schemas regenerated. Route manifest unchanged (no route or authz change) |
| C9 | `task-1182-prompt-policy-report.ts`: `planStalePromptMoves` and `planStaleFollowMoves`, printed as a second read-only section |

Deviation from P-13c, recorded: the AGENT base check runs immediately before `publish`, not inside one transaction, because agent publish is not transactional (`agent.service.ts`, "Not a CAS on purpose"). The window is the publish write itself; the single-flight queue (P-13d) means only an admin can race it. The WORKFLOW check is inside the publish transaction as planned.

### Phase C review fixes (2026-11-18)

Two independent reviewers found the defects below. Each fix landed test-first.

| Finding | Fix |
|---|---|
| **C1** (HIGH) A retried prompt job never moved the workflows: an agent moved on attempt 1 was a no-op on the retry and never reached the workflow step | The executor feeds the workflow step with (a) a planner no-op whose ACTIVE version carries this trigger's provenance key, and (b) an `advancePromptPins` no-op that reports `active: true`. A HELD earlier version (`active: false`) still moves nothing |
| **C2** (HIGH) The agent base check ran before `publish`, whose gates (guardrail screening) take time, and `demoteExistingActive` then demoted whatever was active, possibly an admin's v6 | `publish(…, { expectedBase: { id, version } })`: with `activate`, the base is demoted by compare-and-set on its `_version` (`updateWithVersion`) inside the same transaction as the activation write. An admin activation meanwhile re-versions the base, so the CAS fails, nothing is written, and the draft is withdrawn (`base-moved`). The pre-publish read is gone |
| **C3** (MEDIUM) `PROMPT_SCREENING_UNAVAILABLE` was treated as a final refusal | Transient = no refusal payload, a 5xx-class status, or any `…_UNAVAILABLE` code: the job rethrows and BullMQ retries it. On the LAST attempt (`finalAttempt`, from the processor's `attemptsMade` / `opts.attempts`) it is recorded as failed and notified, so it never vanishes |
| **C4** (LOW) The workflow `assertActiveIs` read through the cached repository, outside the transaction | Replaced by the same compare-and-set as C2 (`demoteCascadeBase`), on the transaction client, before anything else is written |
| **S1** (MEDIUM, OD-12) A cascade moved lineages its actor could not manage | Trigger gains `actor` (`currentVersionCascadeActor`, the `RunPrincipalAccessService` principal: API key, then service account, then user). New `VersionCascadeActorAuthorizer` re-resolves it in the worker. User: `PolicyEngine.buildAbility({ userId, tenantId })`. API key: ACTIVE, unexpired, same tenant, `admin:{agent,workflow-definition}:manage` (the `hasScope` matching) AND its bound human. Service account: ENABLED, own tenant or a platform account's allow-list, `svc:*` scope rules. Resolved once per subject per job; no actor fails closed |
| **S2** (LOW) Single flight is per process, and `hope-api` scales | No lock added. C2 and C4 make the publish itself race-safe across replicas: two cascades (or a cascade and an admin) that build on the same base cannot both activate, because the loser's CAS fails and it rebuilds once from the winner. A lineage that loses twice is now REPORTED as failed (`VERSION_CASCADE_BASE_MOVED`), never dropped silently. The worst case is a reported failure the admin re-runs, never a lost or duplicated version |
| **S3** (LOW) The notification targeted the actor even when they are not a member of the tenant | The actor first. When that write fails (not a member, e.g. a super admin) or there is no human (a service account), every ENABLED `TENANT_ADMIN` of the tenant is notified instead, the `AiEndpointGovernanceNotifier` audience pattern |
| Wiring (found by the artifact boot, not the review) | `VersionCascadeService` injects the authorizer with an explicit `@Inject(...)`: a `Pick<>` parameter type carries no runtime token, and the API failed to boot (`UnknownDependenciesException`, index [4]) |

| Finding | Test | RED seen | GREEN |
|---|---|---|---|
| C1 | `version-cascade.service.task1182.test.ts` › review C1 (3 cases) | fix disabled: `expected "vi.fn()" to be called with arguments: [ 'wf-a-v2', Anything ]` | 30/30 executor |
| C2 | `agent.prompt-pin.task1036.test.ts` › review C2 (2 cases) | `promise resolved "{ id: 'agent-1', …(39) }" instead of rejecting` | 22/22 |
| C2 (orchestration) | `agent.advance-prompt-pins.task1182.test.ts` (base-moved from inside publish; held retry reports `active: false`) | expectations updated to the new contract | 8/8 |
| C3 | executor › review C3 (3 cases) | fix disabled: `promise resolved "{ …(5) }" instead of rejecting` | 30/30 |
| C3 (processor) | `version-cascade.queue.task1182.test.ts` › last attempt | `finalAttempt` missing | 5/5 |
| C4 | `workflow-definition.advance-agent-pins.task1182.test.ts` (CAS on the tx client; moved base) | `TypeError: Cannot read properties of undefined (reading '1')`; `expected { outcome: 'moved', …(2) } to deeply equal { outcome: 'base-moved' }` | 8/8 |
| S1 | executor › review S1 (4 cases) | fix disabled: the four cases failed | 30/30 |
| S1 | `version-cascade-actor.authorizer.task1182.test.ts` (new, 14 cases) | `Cannot find module '../version-cascade-actor.authorizer'` | 14/14 |
| S1 (enqueue) | `agent.lineages.task965.test.ts` (API-key actor), `prompt-management.service.test.ts` (actor on the job) | enqueue called without `actor` | 13/13, 442/442 |
| S2 | executor › review S2 | fix disabled: `expected [] to deeply equal [ { kind: 'agent', slug: 'a', …(1) } ]` | 30/30 |
| S3 | executor › review S3 (2 cases) | fix disabled: `expected [ 'approver-1' ] to deeply equal [ 'approver-1', 'ta-1', 'ta-2' ]` | 30/30 |
| Pinned never moves | executor › pinned references (prompt trigger first run + final attempt; activation trigger) | characterisation | 30/30 |

Expectation updates (reason in each test): the executor C7 case and the `advancePromptPins` refusal case now use a real refusal code (`PROMPT_VERSION_UNPINNED`), because `PROMPT_SCREENING_UNAVAILABLE` is transient (C3). The processor fixture carries `attemptsMade` / `opts.attempts`, as a real job does.

#### Gates (review fixes)

- **Stage 2 `vitest related`** over the 9 source files changed by the fixes: `Test Files  1520 passed (1520)`, `Tests  19317 passed | 1 skipped (19318)`, exit 0. (A first run overlapped an `api:build` that rewrote `dist` underneath it and showed 2 failures in `workflow-definition.settings-first-compile.task1036.test.ts`; that file passes 6/6 alone and the clean re-run above is green.)
- **Typecheck** exit 0 for `@arcaai/applications` and `@arcaai/api`. **ESLint** over the changed files: 0 errors; the warnings are the pre-existing `no-silent-catch` lines in `agent.service.ts`, none on a changed line.
- **Artifacts:** `api:build`, then `api:route-manifest` and `api:openapi` (both boot the app, which is how the DI bug above was found) leave `route-manifest.json` and `openapi.json` unchanged; `api:openapi:check` OK, `api:portal:check` and `gen:admin:check` no drift. No DTO change in this round.
- **NOT RUN:** gate ③, the cross-tenant e2e, harness replay (the orchestrator's).

### Test evidence (Phase C)

| AC / decision | Test | RED seen | GREEN |
|---|---|---|---|
| AC-4, AC-5, AC-7, P-11, P-16, P-17 | `workflow-contract/src/__tests__/version-cascade-plan.task1182.test.ts` (new) | `Cannot find module '../version-cascade'` | 12/12 |
| AC-C1 (OD-7), AC-4, P-21, OD-8, OD-10 | `prompt-management.service.test.ts` (new describe) | `AssertionError: expected 6 to be 7`; enqueue not called (4 failed) | prompt-management suites 442/442 |
| AC-C2, P-14, P-18 | `agent.prompt-pin.task1036.test.ts` (new describes) | `expected { kept: true } to deeply equal { kept: true, …(1) }`; RED again against HEAD `agent.service.ts` | 20/20 |
| AC-4, AC-6, AC-11, AC-C3, AC-C7, AC-10 (agent) | `agent.advance-prompt-pins.task1182.test.ts` (new) | `TypeError: service.advancePromptPins is not a function` (against HEAD) | 7/7 |
| AC-C5 (OD-9), OD-10 | `agent.lineages.task965.test.ts` (new describe) | `expected "vi.fn()" to be called with arguments: [ { kind: 'agent-activated', …(5) } ]` (enqueue removed) | 12/12 |
| AC-7, P-15, AC-11, AC-C3, AC-C7, AC-10 (workflow) | `workflow-definition.advance-agent-pins.task1182.test.ts` (new, real `publishEntity`) | `TypeError: makeService(...).advanceAgentPins is not a function` | 8/8 |
| AC-4…AC-7, AC-10, AC-C3, AC-C4, AC-C6, AC-C7, P-17, P-18, P-19, P-20, OD-11 | `version-cascade.service.task1182.test.ts` (new) | `Cannot find module '../version-cascade.service'`; P-20 transient case failed before `isRefusal` | 15/15 |
| P-13a, P-21, P-19 | `version-cascade.queue.task1182.test.ts` (new) | `Cannot find module '../version-cascade.processor'` | 4/4 |
| P-13d | `queue-concurrency.test.ts` (updated: four single-flight queues) | `expected [ 'AiUsageOutboxDrain', …(13) ] to deeply equal [ … (12) ]` | 7/7 |
| C-F8 | `domains/.../version-cascade-metadata.task1182.test.ts` (new) | `expected undefined to deeply equal { kept: true }` | 2/2 |
| C9 | `scripts/__tests__/task-1182-prompt-policy-report.test.ts` (extended) | `planStalePromptMoves is not a function` | 5/5 |
| AC-12 | `seed/__tests__/task-1045-arcaai-agent-pins.test.ts` (new describe): a fresh seed has no stale cascade moves in any tenant | characterisation (pins current behaviour) | 4/4 |

Expectation updates (reason in each test): `queue-concurrency.test.ts` (a fourth single-flight queue). The `createDraft` refactor and the publish changes left every existing agent and workflow-definition suite green (140 files, 1380 tests).

### Gates (Phase C)

- **Stage 2 `vitest related`** over the 28 changed source files (`pnpm exec dotenv -e .env.test -- vitest related <files> --run`): `Test Files  1735 passed (1735)`, `Tests  21360 passed | 1 skipped (21361)`, exit 0.
- **Typecheck** exit 0 for `@arcaai/workflow-contract`, `@arcaai/domains`, `@arcaai/database`, `@arcaai/applications` and `@arcaai/api`.
- **ESLint** over the changed files: 0 errors in all five packages; the 27 warnings in `@arcaai/applications` are all on pre-existing lines (`no-silent-catch`), none on a changed line.
- **Migration (OD-11):** authored against a throwaway database `hope_shadow_task1182c` on the test server (the dev Postgres was down; orchestrator's choice), every migration replayed into it, then `npx prisma migrate diff --from-config-datasource --to-schema src/prisma/db_main --script` printed `-- This is an empty migration.`; the database was dropped. `hope_test` was not touched. `gen:check`: model, entity and factory "no drift", schema coverage OK.
- **Artifacts:** `api:build`, `api:route-manifest` (unchanged), `api:openapi`, `api:portal`, `vox-node gen:admin`; then `api:openapi:check` OK, `api:portal:check` no drift, `gen:admin:check` no drift.
- **NOT RUN (stage 3, orchestrator):** turbo over the affected packages, the cross-tenant e2e `version-cascade-cross-tenant.task1182` (not written in this lane: it needs a live stack that can publish, which needs the guardrail screen and staged weights, the Phase A environment limit), and harness `-k replay_compat`. The local dev DB was not synced (`db:push` is the orchestrator's).

### Phase A (2026-11-17, uncommitted on `dev-2.3`)

| Step | Change |
|---|---|
| A1 | `AgentVersionResolverService` provided and exported by `agent.service.module.ts`; local provider removed from `apps/api/src/modules/internal/internal.module.ts` |
| A2 | `agent-version-resolver.service.ts`: `resolveVersion(input, options?)` forwards `task` / `primaryBinding`; a miss is `NotFoundException({ code: 'AGENT_VERSION_UNSERVABLE' })` |
| A3 | `text-agent-resolver.service.ts`: a pinned slug resolves through the version resolver and caches under `…@v<n>` (tenant first); no drift throw when wired |
| A4 | `live-documentation.service.ts` `resolveRealtimeAgentView`: a pinned node describes its pinned version (new trailing optional injection `agentVersions`) |
| A5 | `agent.service.ts` `deleteById`: 409 `AGENT_VERSION_IN_USE` with `workflows` (PUBLISHED + DEPRECATED pins); `agent-usage.service.ts` exports `pinsAgentVersion` and the new `compiledAgentPins` |
| A6 | `prompt-management.service.ts` `softDeletePromptTemplate`: 409 `PROMPT_TEMPLATE_IN_USE` with `agents` / `workflows`; new trailing optional `AgentRepository` / `WorkflowDefinitionRepository` |
| A7 | `workflow-definition.service.ts` `activate`: 409 `AGENT_PIN_UNRESOLVED` with `pins`, checked before the demote transaction |
| A8 | 409 documented on `DELETE admin/agents/:id`, both prompt-template deletes, `POST admin/workflow-definitions/:id/activate`; `openapi.json` and the portal specs regenerated (route manifest and `vox-node` unchanged: no authz change) |
| A9 | Stale header comment fixed in `task-1045-arcaai-agent-pins.test.ts` |

### Phase B (2026-11-17, uncommitted on `dev-2.3`)

| Step | Change |
|---|---|
| B1 | `workflow-contract`: new `version-policy.ts` (`effectivePromptVersionPolicy`, `effectiveAgentRefPolicy`, `agentRefPolicyConflict`, `dropPromptVersionPin`, declared readers, constants), exported from `index.ts`. `BoundTemplateRef.policy`. `core.agent` schema `agentRef.versionPolicy` (optional enum). Agent instruction schemas `promptVersionPolicy` (template + fragment) with placement rules. Publish finding `AGENT_REF_POLICY_CONFLICT`. `CompiledPolicyBindings.promptTemplateRefs[].policy?` + `schemas/compiled-config.schema.json` |
| B2 | `agent.service.ts` `stampPromptPins` / `pinFor` / `withStampedPin` (P-8: a new binding is written `latest-approved`; `latest-approved` re-stamps on every save; `pinned` and OD-6 legacy keep their number). `publish-pins.ts`: compiled `agentRef.versionPolicy` from the AUTHORED ref; `agentPromptPins` returns `policy` (P-10) |
| B3 | `dropPromptVersionPin` in `mapBoundTemplateRefs` (clone) and the bundle import re-resolution (`agent-bundle.ts`), so a legacy binding stays `pinned` when its number is dropped. The mode is removed together with the binding where the template goes away (bundle export of an unreadable template, promotion, cross-tenant inline) |
| B4 | `packages/database/scripts/task-1182-prompt-policy-report.ts`: read-only OD-6 report (`planPromptPolicyReport`) |
| B5 | `create-agent.request.ts` / `update-agent.request.ts` descriptions; `openapi.json`, portal specs, `vox-node` admin schemas regenerated |

Scope note (P-10): a WORKFLOW-level prompt binding (a node or `core.action` delegate `promptTemplateId`) carries no `policy` in `promptTemplateRefs`. Phase C cascades agent → prompt and workflow → agent only.

### Test evidence (Phase B)

| Item | Test | RED seen | GREEN |
|---|---|---|---|
| P-7, P-9, B-F1, B-F2, B3 | `workflow-contract/src/__tests__/version-policy.task1182.test.ts` (new) | `Cannot find module '../version-policy'`; `dropPromptVersionPin is not a function`; schema acceptance failed against the HEAD schema | 19/19 |
| P-6 placement | same file (instruction schema) | acceptance case RED against HEAD `agent-schemas.ts`; refusal cases already held (unknown keys were refused) | included |
| P-8 | `agent.prompt-pin.task1036.test.ts`: re-stamp, pinned kept, explicit pinned stamped once, OD-6 legacy untouched (3 existing expectations updated to include the written mode) | `BadRequestException: The agent configuration is not valid.` (schema refused the key), then assertion diffs | 40/40 with composite-publish |
| P-10 | `workflow-definition.publish-pins.task1036.test.ts`: compiled `versionPolicy`; `promptTemplateRefs[].policy` | 2 failed | 31/31 |
| B3 | `agent.portability.task884.test.ts`: import re-resolve keeps `pinned`; declared `latest-approved` survives; clone and composite import expectations updated | `re-resolves a tenant template BY NAME…` failed | 52/52 |
| B4 | `scripts/__tests__/task-1182-prompt-policy-report.test.ts` (new) | `Cannot find module` | 3/3 |
| AC-12 | seed suites (`seed-safety.task1036` after regen, `task-1140-uat-agents-workflows` pin projection) and the unchanged runtime suites (Phase A tests, harness replay) | checksum mismatch before regen | contract 1454/1454, seed 1588/1588 |

Expectation updates (outdated by design, reason in each test): `agent-instruction.task947(-fixes)` (+`policy` on `BoundTemplateRef`; dropped legacy pin keeps `pinned`), `node-config-schemas` summary copy (no backticks), `task-1140-uat-agents-workflows` (compares the pin alone).

### Gates (Phase B)

- **Stage 2 `vitest related`** over the 18 changed source files: `Test Files 1597 passed (1597)`, `Tests 20772 passed | 1 skipped`.
- **Typecheck** exit 0 for `@arcaai/workflow-contract`, `@arcaai/applications`, `@arcaai/database` and `@arcaai/api`. **ESLint:** 0 findings on changed lines in all four.
- **Artifacts:** regenerated; `api:openapi:check` OK, `api:portal:check` no drift, `gen:admin:check` no drift.
- **Harness:** pin modules `24 passed`; `-k replay_compat` `58 passed`. No Python change (B-F3 holds).
- **E2E** (`agent-management-contract`, `agent-version-pin-guards.task1182`, test API on the Phase B build): `17 passed, 1 skipped` (the known environment skip).
- **Stage 3 turbo** (`--filter='...[HEAD]' --continue`, 9m32s): 38 of 39 tasks succeeded. `@arcaai/admin-console#test` failed `problem-row.task1080.test.tsx > covers every publish-gate code the contract declares`. That was a **real gap from this change**: the studio's "how to fix" map had no entry for the new `AGENT_REF_POLICY_CONFLICT`. Fixed in `apps/admin-console/src/features/workflow-studio/lib/finding-fixes.ts`; the test went from RED (turbo) to GREEN (3/3), `vitest related` on the file 13 files / 119 tests passed, admin-console typecheck exit 0.

Known limitation (A6): the template guard reads the template's OWN tenant. A SYSTEM template bound by a tenant's agent is not covered; deleting a SYSTEM template is super-admin only. Phase C's cross-tenant provenance closes it.

### Test evidence (Phase A)

| AC | Test | RED seen | GREEN |
|---|---|---|---|
| AC-1 | `agent-version-resolver.task1038.test.ts`: options forwarded; named 404 | `expected last "resolve" call…`, `expected {…} to match object { code: 'AGENT_VERSION_UNSERVABLE' }` | 9/9 |
| AC-1 | `text-agent-resolver.service.test.ts`: pinned non-active runs; unservable 404 not cached; separate cache entries per tenant and version (replaces the two drift tests) | `expected ConflictException… to be an instance of NotFoundException` | 29/29 |
| AC-1 | `live-documentation.realtime-agent-task.task930.test.ts`: node pinned behind active runs, no degrade | `expected [ { nodeId: 'n_asr', …(3) }, …(2) ] to deeply equal []` | 8/8 |
| AC-1 | `live-documentation.core-agent.task876.test.ts:316`: unservable pin fails closed (retargeted from drift) | — (retarget) | 10/10 |
| AC-2 | `agent.delete-guard.task1182.test.ts` (new) | `expected { id: 'a-v2', …(39) } to be an instance of ConflictException` | 4/4 (+7 archive) |
| AC-2 | `prompt-management.service.test.ts` pinned-template guard | `expected { id: 'template-id-1', …(22) } to be an instance of ConflictException` | 211/211 |
| AC-2 | controller pass-through (`agent-admin`, `prompt-management`) | — (pass-through pin) | 83/83 |
| AC-3 | `workflow-definition.lifecycle.task1036.test.ts` activate re-check | `expected WorkflowDefinitionResponse{ …(30) } to be an instance of ConflictException` | 35/35 (+ lineages) |
| AC-2 e2e | `apps/api/tests/e2e/agent-version-pin-guards.task1182.spec.ts` (new) | see Gates | see Gates |

Extra fixture change: `live-documentation.template-resolution.task1102.test.ts` places `templateResolution` by counting back from `LiveDocumentationService.length`; the new trailing injection moved it by one (`- 4` → `- 5`).

### Gates (Phase A)

- **Stage 2 `vitest related`** over the 13 changed source files: `Test Files 1 failed | 1520 passed (1521)`. The one failure was the TASK-1102 fixture offset above; after the fix it is 7/7 GREEN.
- **Typecheck:** `@arcaai/applications` exit 0, `@arcaai/api` exit 0.
- **ESLint:** 0 findings on changed lines in either package. Untouched lines carry earlier `no-silent-catch` warnings.
- **Artifacts:** `api:build`, `api:route-manifest`, `api:openapi`, `api:portal`, `vox-node gen:admin`, then `api:openapi:check` OK, `api:portal:check` no drift, `gen:admin:check` no drift.
- **Stage 3 turbo** (`pnpm turbo run build lint typecheck test --filter='...[HEAD]' --continue`, 11m17s):
  - 32 of 33 tasks succeeded.
  - `@arcaai/admin-console#test` reported `Test Files 2 failed | 812 passed (814)`, in `connection-models-editor.limit.test.tsx` (a 5 s timeout) and `settings-registry-screen.test.tsx`.
  - Re-run in isolation: one different case failed once, then `Tests 51 passed (51)` twice in a row.
  - Diagnosis: flaky under load, in UI features Phase A does not touch, and they import nothing Phase A changed. **Not caused by this change**; reported, not fixed.
- **E2E** (`RESET_DB=false npx dotenv -e .env.test -- npx playwright test agent-version-pin-guards.task1182 agent-archive-cross-tenant agent-management-contract`): `19 passed, 2 skipped`. The test API booted with the moved provider (P-5 DI proven).
  - **PASS:** `PROMPT_TEMPLATE_IN_USE` 409 with a foreign 404, and the cross-tenant 404 on a pinned agent version.
  - **SKIP (environment):** the agent `AGENT_VERSION_IN_USE` case needs a branch to publish. Publishing needs the guardrail screen and staged weights, and the local test stack has neither (`PROMPT_SCREENING_UNAVAILABLE`, `MODEL_UNAVAILABLE`, probed per candidate). It runs where those exist; the unit test pins the guard.
  - **SKIP (pre-existing):** `agent-archive-cross-tenant` foreign-slug case.
  - **Seed finding (not fixed):** the Global tenant's seeded `case-notes-pre-summary` v1 binds prompt template `71000000-…0040`, which that tenant cannot see (`TEMPLATE_NOT_FOUND` on republish).
- **Harness parity:** `test_core_agent_resolution.py` + `test_task1038_pinned_agent_version.py`, `24 passed`.

### Phase A closure checklist (2026-11-17)

- [x] Every Phase A acceptance criterion (AC-1, AC-2, AC-3) maps to a test seen RED, now GREEN (§Test evidence).
- [x] Test-impact map done; related tests were updated in the same commit: the two drift tests rewritten, the task876 test retargeted, the task1102 fixture offset fixed, the seed test comment corrected.
- [x] Stage 2 and stage 3 gates run once each, with output recorded in §Gates. Reported rather than fixed: the admin-console UI flake (unrelated) and the environment skip of the agent 409 e2e case.
- [x] Barrels and modules: `AgentVersionResolverService` is exported from `services/agent/index.ts` and provided and exported by `AgentServiceModule`. `LiveDocumentationServiceModule` and the prompt-management module receive their new optional injections from modules they already import (`AgentServiceModule`, `CoreDatabaseModule`). Test-API boot proves the wiring.
- [x] Approval recorded (Phase 1, Phase 2 and Phase 3 gates in Change History).
- [x] Committed on `dev-2.3`: `d7fe1559b`. TASK-1181's companion script fix: `e4ad6e795`.
- [x] Pushed to `origin/dev-2.3` (`51f0e473f..9bdf3af1d`, 2026-11-17).
- [x] **Deploy unblocked (2026-11-18).** Pipeline #1714's first `promote-dev` (job 32693) refused: the deployment repo's `promotion-state/dev.state` named `dccc99542`, which history rewritten after the 2026-11-14 deploy no longer contains (rewritten twin `fd0f4500f`). With the owner's yes, `dev.state` was re-pointed by hand (`hope-v2-deployment@a9986fe`, said in the commit) and job 32713 promoted `dev-9bdf3af1` (`be96588`).
- [x] Deployed to dev: `hope-api` runs the promoted digest `sha256:1b2de2d2…`, 1/1 ready, Loki `service_version 0.0.0-dev-2-3.9bdf3af1`; no `AGENT_VERSION_DRIFT` degrade since the rollout. Not yet seen live: a pinned-behind realtime flush end to end (blocked by the LM Studio incident below) and a pinned-version delete 409 on dev.
- [x] **AC-1 seen live 2026-11-18.** hope-api logs for the whole Phase A pod (16:22Z on 2026-11-17 to 04:51Z on 2026-11-18): zero `AGENT_VERSION_DRIFT`, zero `AGENT_VERSION_UNSERVABLE`. A BCMCH realtime flush at 04:37Z (`bcmch_gen_consultation`, node `n_summary_new`, which pins `general-medicine-new-visit` v1 while v6 is active) got past version resolution and reached prompt rendering; before Phase A it failed at 0 ms with drift. Dev has many such pinned-behind nodes (BCMCH and UAT: 40+ published workflow versions). That flush still failed, for a different reason: `prompt_variable_unresolved: context.dna_redaction_rules_text`, which TASK-1181's follow-up investigates. It is not a Phase A defect.
- [x] **AC-2 seen live 2026-11-18.** Owner-run check against `api-dev`: DELETE of the UAT tenant's `uat-bren-pre-summary` v1 (PUBLISHED, not active) returned HTTP 409 `AGENT_VERSION_IN_USE` with `workflows: [{slug: uat-bren-consultation, versionNumber: 1}]`. The row is unchanged afterwards (ENABLED, `_version` 3, `updatedAt` 2026-11-05). AC-3 has no live case (no unresolvable pin exists on dev); unit and e2e tests cover it.
- **Deploy side effect, LM Studio (2026-11-18).** The same promotion rolled `hope-lmstudio` to a rebuilt image `sha256:8b9ad3d8…` (was `e7911e49…`, no source change). It failed to load `gemma-4-E2B_q4_0-it.gguf` and crash-looped, so dev had no LLM (`hope-text` connection errors, guardrail `GUARDRAIL_UNAVAILABLE` 503s). The pod-template diff was the image only; GPUs were free; llmster unchanged (0.0.27+1). Suspected cause: the CUDA base image is a mutable tag. Owner-approved hand pin back to `e7911e49…` (`hope-v2-deployment@6c95f1a`); `dev.state` untouched. **The next `promote-dev` overwrites that pin** unless the lmstudio build pins its base image by digest first (follow-up). **Update 2026-11-18: the rollback did NOT restore LM Studio.** The new pod on `e7911e49…` stops earlier, in its `s3fs` model-mount sidecar: `There is no enough disk space ... Requires 50337 MB, already has 46137 MB` (s3fs keeps 10% of the disk free). The node's `/mnt/data` (500 GB: containerd images, PVCs, model cache) fell from 105 GB to 28–48 GB free between 2026-11-13 and 2026-11-18, in steps that match image pulls; the old pod was already evicted for low ephemeral storage on 2026-11-15. So node disk, not the image, may be the real cause of the original model-load failure too. Then it needed a node-side cleanup or an s3fs `ensure_diskfree` change (owner decision). **Resolved 2026-11-18 04:04Z:** 20 GitHub Actions runners in `/mnt/data/github-runners` on the same node were the space consumer. With owner approval they were cut to 10 (`gpu-11..20` deregistered, folders deleted), `/mnt/data` went to 68 GB free, s3fs mounted, and the pod became Ready on `e7911e49…`; `hope-text` generate + judge returned 200 and the guardrail NLP circuit closed. **`8b9ad3d8…` is not a bad image** (build logs, CI jobs 32463 and 32674): both builds resolve `nvidia/cuda:12.8.1-runtime-ubuntu24.04@sha256:ebef3c17…`, steps 2–16 are cache hits on the same layer set, and the two images differ only in the final `/app/build-info.json` layer. Its crash-loop was the same full disk, so the next `promote-dev` replacing the hand pin is safe and no build fix is needed. Disk headroom was then raised to 107 GB free: unused Docker build cache and images on the node were pruned, and the runners' nightly cleanup now prunes images unused for 3 days and caps build cache at 15 GB.

Follow-ups found during Phase A (not in scope):
- Seed: Global's `case-notes-pre-summary` v1 binds template `71000000-…0040`, which Global cannot see. Republishing it fails with `TEMPLATE_NOT_FOUND`.
- The `AGENT_VERSION_IN_USE` e2e case can only run on a stack with the guardrail screen and staged weights.

## Change History

- 2026-11-17: ticket created from the TASK-1181 regression analysis and the owner discussion on pin semantics and `latest` prompts. Owner direction: "follow the recommendation". Phase 1 written; OD-1…OD-5 open.
- 2026-11-17: **Phase 1 gate passed.** Owner accepted OD-1…OD-5 exactly as recommended ("Accept all five"). Phase A (lanes agree) ships first and on its own (OD-4).

- 2026-11-17: Phase 2 (explore) for Phase A done: two realtime drift sites, with `AgentVersionResolverService` reusable for both; two retirement gaps (agent version delete, prompt template delete); workflow activate re-checks no pins; first-cut test-impact map. See §Phase 2 findings.
- 2026-11-17: Phase 2 findings accepted by the owner ("Write Phase 3 plan"). Phase 3 plan for Phase A written: steps A1–A9, decisions P-1…P-5, test list per AC, test-impact map, gates. Awaiting the plan approval gate.
- 2026-11-17: **Phase 3 gate passed.** Owner approved the Phase A plan as written, P-1…P-5 included ("Approve, implement"). Implementation started on `dev-2.3`.
- 2026-11-17: Phase A implemented (A1–A9) with TDD, all ACs RED then GREEN. Gates: stage 2 green, artifacts regenerated with no drift, turbo 32/33 (one flaky admin-console UI file, unrelated, green in isolation), e2e 19 passed / 2 skipped (one environment skip explained), harness parity 24 passed. Not committed.
- 2026-11-17: Phase A committed (`d7fe1559b`), with TASK-1181's script fix as `e4ad6e795`. Owner chose "Phase A closure + plan Phase B": close Phase A, push, then plan Phase B.
- 2026-11-17: pushed `dev-2.3` (`9bdf3af1d`, pipeline #1714). Phase B explored (B-F1…B-F7) and planned (P-6…P-10, B1–B5, test list, impact map). New owner question OD-6: existing prompt pins cannot be told apart from stamped ones. Awaiting the Phase B gate.
- 2026-11-17: **Phase B gate passed.** Owner: "Yes, pinned, approve". OD-6 = existing prompt bindings with a number and no policy are `pinned`; the Phase B plan is approved as written (P-6…P-10).
- 2026-11-17: Phase B implemented (B1–B5) with TDD and gated. Corrections recorded against the plan: B-F6 (the instruction schema is strict) and the seed library is regenerated. Turbo surfaced a missing studio fix hint for the new finding code; fixed. Committed on `dev-2.3`, not pushed.
- 2026-11-17: Phase B committed `fbbb579f8` (local). Phase A deploy found blocked: `promote-dev` refused on a stale promotion stamp (`dccc99542` → rewritten `fd0f4500f`). Nothing deployed; awaiting the owner on the stamp re-point.
- 2026-11-18: owner "Yes, re-point and deploy". `dev.state` re-pointed to `fd0f4500f` (`hope-v2-deployment@a9986fe`); `promote-dev` job 32713 promoted `dev-9bdf3af1` (`be96588`). Phase A live on dev (`hope-api` digest and `service_version` checked, no drift degrades). The same promotion broke LM Studio (rebuilt image crash-loops on model load); owner "Yes, roll back image": `hope-lmstudio` pinned back to `e7911e49…` (`6c95f1a`). Also seen: `rheumatology-revisit` v3 flushes degrade on `prompt_variable_unresolved: context.dna_redaction_rules_text` (TASK-1181 scope, not this ticket).
- 2026-11-18: follow-up (seed defect found 2026-11-17 while testing Phase B): Global's `case-notes-pre-summary` v1 bound SYSTEM's `…0040`, which Global cannot read (content is never read across tenants), so branching or republishing it failed `TEMPLATE_NOT_FOUND`. The seed now gives Global its own copy, `71000000-…0053` (same name as `…0040`, so phase 26 skips the clone), and the Global agent binds it. The regenerated Global `general-medicine-consultation` workflow now references `…0053` for `n_presummary`. New guard `agent-template-ownership.task1182.test.ts` checks that no seeded agent binds another tenant's template. Six tests changed with stated reasons. Dev (read-only check) has the same defect: the Global agent v1 and the Global workflow v1 still reference `…0040`. Global's phase-26 clone `14baeb2c-…` exists there. Not fixed on dev; that waits on the owner and the admin API.
- 2026-11-18: owner "go" for Phase C. Implemented C0–C9 with TDD on `agent/task-1182-phase-c-impl` (from `dev-2.3@05469a4cf`); every AC seen RED, then GREEN. Correction recorded: `Agent` / `WorkflowDefinition` entities did not surface `_metadata`, so they now do (no schema change). Deviation recorded: the agent P-13c check sits immediately before publish, not in one transaction. Migration `20261118120000_task_1182_notification_category_version_cascade_held` drift-checked empty on a throwaway DB. Gate ② green (1735 files, 21360 tests). Not merged; gate ③ and the cross-tenant e2e are the orchestrator's.
- 2026-11-18: Phase C review (two independent reviewers): C1–C4 and S1–S3 fixed test-first on `agent/task-1182-phase-c-impl`. OD-12 (owner, 2026-11-18): the cascade checks the trigger's own permissions, re-resolved in the worker. S2 needed no lock: the compare-and-set base demote (C2, C4) makes publish race-safe across replicas, and a doubly-lost race is reported. The artifact boot caught a DI token bug in the executor (fixed). Gate ② re-run; not merged.

### Phase C deploy (2026-11-18)
- Gate ③ on the merge (`merge/task-1182-phase-c`, Phase C + review fixes `5a611be26` + promote fix `39e22f5c8`): `Tasks: 39 successful, 39 total`, `Time: 9m16.658s`, exit 0. An earlier run had 7 admin-console browser-test timeouts under machine load; those 5 files passed 49/49 when re-run on their own.
- Pushed as a fast-forward to `dev-2.3`. Pipeline #1720 failed because the new `promote-pin-idempotence` job had no runner tag; fixed in `fbeebd532` (`tags: [fast]`). Pipeline #1153 then promoted to `hope-v2-deployment@c0a5181`, which changed only 14 digest lines, so the promote fix holds in real use. The overlay cleanup `18ac995` followed (97,639 → 625 lines, rendered output byte-identical).
- On dev: migration `20261118120000_task_1182_notification_category_version_cascade_held` applied 12:27Z, and `VERSION_CASCADE_HELD` is present. `hope-api` reports `0.0.0-dev-2-3.fbeebd53`; Nest started with `VersionCascade*` wired and no error logs. All 28 Deployments are ready.
- NOT RUN: the cross-tenant e2e (`version-cascade-cross-tenant.task1182.spec.ts`). The local stack cannot publish agents. Tenant isolation is covered by unit tests and the security review. No live cascade has fired on dev yet; the first prompt approval on a `latest-approved` binding will be the live proof.

### After deploy (2026-11-18, evening)
- **Defect found and fixed: the harness refused every workflow published after Phase B.** Phase B freezes `promptTemplateRefs[].policy` into the compiled config, but both Python models (`apps/harness/.../compiled_config.py`, `packages/py-workflow-contract`) are `extra='forbid'` and lacked the field, so `load_config` failed with `invalid_shape`. The parity test and `test_seeded_consultation_graph_task930` already failed on it; neither was in Phase B's gate (TypeScript only). Fix `ff07a6ab4`. RED: those tests plus a new `test_compiled_config_prompt_policy_task1182.py` (3 failing). GREEN: harness suite 5747 passed, py-workflow-contract 193 passed. Deployed in pipeline #1154 (promote `99a847d`, API `0.0.0-dev-2-3.d94a3e95`). On dev only one workflow carried the field: Global `general-medicine-consultation` v2. **Lesson:** a contract change on the TypeScript side needs the Python parity and harness suites in its gate.
- **Dev Global seed defect fixed, and the first live Phase C cascade.** Runner `rig/rebind-global-pre-summary.sh` steps 1–4 ran against dev as the seeded Global `tenant_admin`: `case-notes-pre-summary` v2 (`01a1eeac-3fac…`) binds Global's own clone `14baeb2c-…`, PUBLISHED and active. Activation cascaded with no further call: `general-medicine-consultation` v2 (`01a1eeac-442f…`) was published and activated, `n_presummary` pinned to agent v2 (`follow-active`), and the prompt ref moved to the clone. `_metadata.versionCascade = {cause: agent-activated, key: agent__50000000…__case-notes-pre-summary__v2__r2, triggeredBy: 70000000-…-0002}`. Rows created in the 3 h window: those two, both in Global and no other tenant (AC-7 and AC-10 seen live).
- **Cross-tenant probes, live.** As Global `tenant_admin`, against the UAT agent `01a19888-…`: GET 404, GET with a foreign `x-tenant-id` 404, DELETE 404. The e2e spec `version-cascade-cross-tenant.task1182.spec.ts` remains unwritten; these probes and the security review stand in for it.
- **`promote.sh` fix:** promotes `c0a5181` and `99a847d` changed digest lines only; the dev overlay stays at 625 lines after the cleanup `18ac995`.
