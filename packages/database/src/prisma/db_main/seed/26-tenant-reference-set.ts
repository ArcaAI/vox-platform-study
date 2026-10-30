/**
 * TASK-890 §3.4 (OD-H / OD-J / OD-M) — provision every non-SYSTEM tenant with the platform
 * REFERENCE SET.
 *
 * ## Why this exists as a seed phase at all
 *
 * The runtime copier is `TenantReferenceSetService` (`@arcaai/applications`), and it runs inside
 * `TenantService.create`, so every tenant created THROUGH THE API is provisioned by
 * construction. The seeded tenants are not created that way: `05-tenant.ts` writes Global and
 * ArcaAI directly. After L13 step v nothing widens a CONTENT read to SYSTEM, so a seeded tenant
 * with no reference set resolves `AGENT_NOT_ASSIGNED` / `PROMPT_DEFAULT_NOT_PROVISIONED` on its
 * first consultation — which is exactly what the whole e2e suite would then report.
 *
 * `pnpm db:seed` and `pnpm test:db:reset` therefore have to leave the seeded tenants provisioned,
 * and they can only do that from here.
 *
 * ## Why it is raw Prisma, and what that costs
 *
 * `packages/database` cannot import `@arcaai/applications` (that is the dependency direction
 * inverted), and the applications service needs a Nest container — Vault, Redis, CLS — that a
 * seed process has no business booting. So this file is a SECOND implementation of the copy, and
 * that is a real, acknowledged cost. Two things bound it:
 *
 *  - it writes the SAME provenance columns the service writes (`sourceAgentId` /
 *    `sourceTenantId` / `sourceSlug` / `sourceVersionNumber`, `sourceTemplateId`,
 *    `sourceTemplateSlug` + `templateLocked`), so proof #9 cannot tell the two apart and the
 *    re-sync route treats a seeded clone exactly like a provisioned one;
 *  - it copies `compiledConfig` VERBATIM rather than recompiling. A compiled artifact is a
 *    frozen snapshot by design (invariant 4): its models are SYSTEM `AiModel` rows, which stay
 *    shared-read (OD-O), and its `resolvedPrompt` carries the prompt CONTENT rather than a
 *    reference — so a copied artifact is servable in the target tenant without re-resolving
 *    anything. That is what makes a raw copy honest here and would not be true of a graph.
 *
 * The one thing it does NOT do is decide anything: the SET it copies, the ORDER it copies in and
 * the provenance it stamps all mirror `TenantReferenceSetService`.
 *
 * ## Idempotency
 *
 * Every clone's id is DERIVED from `(targetTenantId, sourceId)`, so a re-seed addresses the same
 * row and `create`-only semantics make the phase a no-op on the second run. Nothing is updated:
 * a tenant that has edited its copy keeps the edit.
 */
import { createHash } from 'node:crypto';
import type { CorePrismaClient } from '../../../client';
import { PLATFORM_HIDDEN_AGENT_SLUGS, SYSTEM_TENANT_ID, SYSTEM_USER_ID } from './00-constants';
import { NOTE_CONTEXT_SCHEMA_SLUG, canonicalJson } from './07e-consultation-note-context-schema';

/** Per-tenant, per-kind counts — the same shape the service's summary reports. */
export interface ReferenceSetSeedSummary {
  tenantId: string;
  contextSchemas: number;
  promptTemplates: number;
  agents: number;
  agentAssignments: number;
  documentTemplates: number;
  workflowDefinitions: number;
  workflowAssignments: number;
  documentTemplateAssignments: number;
}

/**
 * A STABLE id for the clone of `sourceId` in `tenantId`.
 *
 * Derived rather than random so the phase is idempotent by primary key: a re-seed writes the
 * same id, the create is refused as a duplicate, and nothing is overwritten. The shape is a
 * valid UUID (version nibble forced to 8, variant to 8) so it is indistinguishable from any
 * other id at the type level while never colliding with a generated UUIDv7.
 */
export function cloneId(tenantId: string, kind: string, sourceId: string): string {
  const hex = createHash('sha256').update(`task-890:${kind}:${tenantId}:${sourceId}`).digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), `8${hex.slice(13, 16)}`, `8${hex.slice(17, 20)}`, hex.slice(20, 32)].join('-');
}

/** Clone the SYSTEM legacy-bridge context schema (and its pinned version) into one tenant. */
async function copyContextSchemas(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.consultationContextSchema.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, resourceStatus: 'ENABLED' },
  });
  let added = 0;
  for (const source of sources) {
    const existing = await client.consultationContextSchema.findFirst({
      where: { tenantId, slug: source.slug, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (existing) continue;

    const version =
      source.pinnedVersionNumber === null
        ? null
        : await client.consultationContextSchemaVersion.findFirst({
            where: { schemaId: source.id, versionNumber: source.pinnedVersionNumber },
          });
    // An unpinned source would clone into an unservable row that discovery silently skips —
    // the same refusal `ConsultationContextSchemaService.cloneFromSystem` makes.
    if (!version) continue;

    const id = cloneId(tenantId, 'context-schema', source.id);
    await client.consultationContextSchema.create({
      data: {
        id,
        tenantId,
        slug: source.slug,
        name: source.name,
        description: source.description,
        // A DEPARTMENT-scoped reference cannot cross a tenant boundary (the department ids
        // differ), so the reference set carries TENANT-scoped schemas only.
        scope: 'TENANT',
        departmentId: null,
        status: source.status,
        pinnedVersionNumber: 1,
        isDefault: source.isDefault,
        sourceTemplateSlug: source.slug,
        templateLocked: true,
        createdBy: SYSTEM_USER_ID,
      },
    });
    await client.consultationContextSchemaVersion.create({
      data: {
        id: cloneId(tenantId, 'context-schema-version', version.id),
        tenantId,
        schemaId: id,
        // The clone's history restarts at 1: a tenant's version lineage is its own.
        versionNumber: 1,
        definition: version.definition as never,
        checksum: version.checksum,
        changeReason: 'Provisioned from the platform reference set',
        createdBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

/**
 * Clone the SYSTEM prompt library into one tenant, stamping `sourceTemplateId`.
 *
 * Exported so the copy is testable without a database (TASK-1001: the output-language policy must
 * reach a new tenant as its own APPROVED row) — the same reason `copyAgents` is.
 */
export async function copyPromptTemplates(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.promptTemplate.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, resourceStatus: 'ENABLED', scope: { not: 'USER_PERSONAL' } },
  });
  let added = 0;
  for (const source of sources) {
    const byProvenance = await client.promptTemplate.findFirst({
      where: { tenantId, sourceTemplateId: source.id, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (byProvenance) continue;
    // `(tenantId, name)` is how the authoring path addresses a template, so a tenant that
    // already owns that name keeps it rather than gaining a second row it cannot tell apart.
    const byName = await client.promptTemplate.findFirst({
      where: { tenantId, name: source.name, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (byName) continue;

    // The APPROVED snapshot, not the mutable column — the same content the runtime serves.
    const approved =
      source.approvedVersionNumber === null
        ? null
        : await client.promptVersion.findFirst({ where: { promptTemplateId: source.id, versionNumber: source.approvedVersionNumber } });
    const content = approved?.content ?? source.content;
    const variables = (approved?.variables ?? source.variables) as never;

    const id = cloneId(tenantId, 'prompt-template', source.id);
    await client.promptTemplate.create({
      data: {
        id,
        tenantId,
        name: source.name,
        description: source.description,
        content,
        category: source.category,
        status: source.status,
        variables,
        currentVersionNumber: 1,
        approvedVersionNumber: source.status === 'APPROVED' ? 1 : null,
        departmentId: null,
        sourceTemplateId: source.id,
        templateLocked: true,
        scope: 'TENANT_DEFAULT',
        ownerUserId: null,
        // Tags TRAVEL on a prompt, unlike an agent's (see `copyAgents` below).
        // A template's tags are descriptive CONTENT — the specialty, the
        // document kind — and they are part of what the reference set exists to
        // hand a tenant. Omitting the column here left a seeded tenant with
        // untagged copies while `PromptManagementService.cloneFromSystem` gave
        // a synced tenant tagged ones, from the same source rows.
        tags: source.tags ?? [],
        createdBy: SYSTEM_USER_ID,
      },
    });
    await client.promptVersion.create({
      data: {
        id: cloneId(tenantId, 'prompt-version', source.id),
        tenantId,
        promptTemplateId: id,
        versionNumber: 1,
        content,
        variables,
        changeReason: 'Provisioned from the platform reference set',
        changedBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

/** A prompt-template clone the target tenant carries for one SYSTEM template. */
export interface PromptTemplateClone {
  readonly id: string;
  readonly approvedVersionNumber: number | null;
}

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * TASK-947 — every template id a TEXT_GENERATION instruction binds: form 1's single
 * `promptTemplateId`, or each TEMPLATE fragment's of a composite (`fragments[]`); nothing for an
 * inline instruction. In authored order, de-duplicated.
 *
 * This is the one deliberate twin of `boundTemplateRefs` in `@arcaai/workflow-contract`: this
 * package carries no contract dependency (see the file header), so the traversal is repeated
 * here and pinned by `__tests__/task-947-reference-set-agent-fragments.test.ts`.
 */
export function boundTemplateIdsOf(instruction: Record<string, unknown> | null): string[] {
  if (!instruction) return [];
  if (Array.isArray(instruction['fragments'])) {
    const ids: string[] = [];
    for (const raw of instruction['fragments'] as unknown[]) {
      const id = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>)['promptTemplateId'] : undefined;
      if (nonEmptyString(id) && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  return nonEmptyString(instruction['promptTemplateId']) ? [instruction['promptTemplateId']] : [];
}

/**
 * Re-point every bound template at the tenant's clone (`clones` keyed by the SOURCE id); a
 * binding with no clone travels verbatim and `publish()` names it in its findings. The clone's
 * version lineage restarts at 1, so the SOURCE's pin numbers a version the target does not have:
 * the pin becomes the clone's approved version, or is dropped when it has none. Pure — a NEW
 * object; the input is never mutated.
 *
 * TASK-1001 (OD-8) — only a pin that EXISTS is translated. An UNPINNED binding stays unpinned: it
 * says "whatever version of this template is approved when I am published", and the tenant's own
 * lineage honours that exactly. Pinning it at the clone's v1 — what this function used to do for
 * every binding — would freeze the clone's output-language policy fragment on v1 across every
 * republish, so a tenant admin's approved edit to its ONE policy row would never reach a note.
 * The runtime twin is `AgentService.referenceInstruction` (`@arcaai/applications`).
 */
export function repointInstructionTemplates(
  instruction: Record<string, unknown> | null,
  clones: ReadonlyMap<string, PromptTemplateClone>,
): Record<string, unknown> | null {
  if (!instruction) return instruction;
  const repoint = (holder: Record<string, unknown>): Record<string, unknown> => {
    const boundId = holder['promptTemplateId'];
    const clone = nonEmptyString(boundId) ? clones.get(boundId) : undefined;
    if (!clone) return holder;
    const next: Record<string, unknown> = { ...holder, promptTemplateId: clone.id };
    if (next['promptVersionNumber'] === undefined || next['promptVersionNumber'] === null) return next;
    if (clone.approvedVersionNumber === null) delete next['promptVersionNumber'];
    else next['promptVersionNumber'] = clone.approvedVersionNumber;
    return next;
  };
  if (Array.isArray(instruction['fragments'])) {
    return {
      ...instruction,
      fragments: (instruction['fragments'] as unknown[]).map((raw) =>
        raw !== null && typeof raw === 'object' ? repoint(raw as Record<string, unknown>) : raw,
      ),
    };
  }
  return repoint(instruction);
}

/**
 * Clone every PUBLISHED + ACTIVE SYSTEM agent into one tenant, PUBLISHED and ACTIVE.
 *
 * A DRAFT reference set would leave the tenant's assignments pointing at a slug
 * `findPublishedActiveBySlug` cannot serve — the fail-closed hole provisioning exists to
 * prevent. `compiledConfig` travels verbatim (see the file header for why that is sound); every
 * prompt binding in `instruction` — the single template, or each template fragment of a
 * composite (TASK-947) — is re-pointed at the tenant's own clone when it has one.
 *
 * EXCEPT a PLATFORM HIDDEN agent (TASK-974 D-1), which is deliberately not part of any tenant's
 * content: it is CONFIGURATION the platform admin owns, resolved for every tenant from the one
 * SYSTEM row by an explicit allow-listed read. Cloning it would let a tenant edit the model of
 * its copy and would strand the platform admin's next model change in SYSTEM. Exported so the
 * skip is testable without a database — the same reason `boundTemplateIdsOf` is.
 */
export async function copyAgents(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.agent.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED' },
    orderBy: { slug: 'asc' },
  });
  let added = 0;
  for (const source of sources) {
    // The runtime copier (`TenantReferenceSetService.copyAgents`) skips these; so must this one,
    // or `pnpm db:seed` reintroduces by hand the clone the service refuses to make.
    if (PLATFORM_HIDDEN_AGENT_SLUGS.includes(source.slug)) continue;
    const existing = await client.agent.findFirst({ where: { tenantId, slug: source.slug }, select: { id: true } });
    if (existing) continue;

    let instruction = source.instruction as Record<string, unknown> | null;
    const boundTemplateIds = boundTemplateIdsOf(instruction);
    if (boundTemplateIds.length > 0) {
      const clones = new Map<string, PromptTemplateClone>();
      for (const boundTemplateId of boundTemplateIds) {
        const clone = await client.promptTemplate.findFirst({
          where: { tenantId, sourceTemplateId: boundTemplateId, resourceStatus: 'ENABLED' },
          select: { id: true, approvedVersionNumber: true },
        });
        if (clone) clones.set(boundTemplateId, clone);
      }
      instruction = repointInstructionTemplates(instruction, clones);
    }

    const id = cloneId(tenantId, 'agent', source.id);
    await client.agent.create({
      data: {
        id,
        tenantId,
        slug: source.slug,
        name: source.name,
        description: source.description,
        task: source.task,
        versionNumber: 1,
        parentVersionId: null,
        sourceAgentId: source.id,
        sourceTenantId: source.tenantId,
        sourceSlug: source.slug,
        sourceVersionNumber: source.versionNumber,
        status: 'PUBLISHED',
        isActive: true,
        modelId: source.modelId,
        // A context pin cannot travel by id; the clone's own schema is bound by the console when
        // the tenant edits the agent. (The runtime reads the FROZEN snapshot in `compiledConfig`.)
        contextSchemaId: null,
        contextSchemaVersionNumber: null,
        instruction: instruction as never,
        parameters: source.parameters as never,
        inputSchema: source.inputSchema as never,
        outputSchema: source.outputSchema as never,
        tools: source.tools as never,
        compiledConfig: source.compiledConfig as never,
        compiledConfigChecksum: source.compiledConfigChecksum,
        validationReport: source.validationReport as never,
        validatedAt: source.validatedAt,
        publishedAt: new Date(),
        // The platform's tags assert something about the PLATFORM's row, not a tenant's copy.
        tags: [],
        createdBy: SYSTEM_USER_ID,
      },
    });

    const fallbacks = await client.agentModelFallback.findMany({ where: { agentId: source.id, resourceStatus: 'ENABLED' } });
    for (const link of fallbacks) {
      await client.agentModelFallback.create({
        data: {
          id: cloneId(tenantId, 'agent-fallback', link.id),
          tenantId,
          agentId: id,
          priority: link.priority,
          modelId: link.modelId,
          enabled: link.enabled,
          createdBy: SYSTEM_USER_ID,
        },
      });
    }
    added += 1;
  }
  return added;
}

/**
 * One TENANT-scope assignment per SYSTEM TENANT-scope assignment.
 *
 * This is what REPLACES the cascade's SYSTEM tier (OD-M): `AgentAssignmentService.resolve` walks
 * department → tenant and stops, so the platform default has to exist AS the tenant's own row.
 * An assignment is only written when the slug actually resolves in the tenant — a row pointing
 * at nothing is worse than no row, because it looks provisioned.
 */
async function copyAgentAssignments(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.agentAssignment.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, scope: 'TENANT', resourceStatus: 'ENABLED' },
  });
  let added = 0;
  for (const source of sources) {
    const existing = await client.agentAssignment.findFirst({
      where: { tenantId, scope: 'TENANT', scopeId: null, task: source.task, selectorKey: source.selectorKey, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (existing) continue;

    const resolvable = await client.agent.findFirst({
      where: { tenantId, slug: source.agentSlug, task: source.task, status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (!resolvable) continue;

    await client.agentAssignment.create({
      data: {
        id: cloneId(tenantId, 'agent-assignment', source.id),
        tenantId,
        scope: 'TENANT',
        scopeId: null,
        task: source.task,
        agentSlug: source.agentSlug,
        selectorKey: source.selectorKey,
        createdBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

/**
 * Clone the SYSTEM document-template reference library — the visit-type case-note SHAPES seeded by
 * `27-document-template-library.ts` — into one tenant.
 *
 * `DocumentTemplate` is CONTENT: it is absent from `SYSTEM_SHARED_READ_MODELS` and
 * `resolveForGeneration` reads the REQUEST tenant only, so a SYSTEM row is invisible to a tenant at
 * runtime. The copy is the only thing that makes the shape reachable, exactly as for the four kinds
 * above — which is why it lives HERE rather than in the phase that seeds the source rows. Phase 27
 * owns the SYSTEM library; provisioning a tenant is this file's single job.
 *
 * Two departures from the copiers above, both forced by the model:
 *
 *  - the existence probe is deliberately NOT filtered by `resourceStatus`. `@@unique([tenantId,
 *    slug])` is absolute, so a SOFT-DELETED row still occupies the slug and a create would violate
 *    the constraint. (`copyPromptTemplates` may filter on ENABLED because `PromptTemplate` carries
 *    no such unique.)
 *  - `compiled` / `compilerVersion` / `checksum` travel VERBATIM rather than being recompiled, for
 *    the reason the file header gives for an agent's `compiledConfig`: they are frozen artifacts
 *    DERIVED from the same `shape`, and `platform-reference-shapes.task891.test.ts` pins them equal
 *    to what the real `compileDocumentTemplate` emits for these shapes. Copying them is therefore
 *    indistinguishable from the `create` + `publish` pair `TenantReferenceSetService` runs, which
 *    is what makes a raw copy honest here.
 */
async function copyDocumentTemplates(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.documentTemplate.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, resourceStatus: 'ENABLED' },
    orderBy: { slug: 'asc' },
  });
  let added = 0;
  for (const source of sources) {
    const existing = await client.documentTemplate.findFirst({ where: { tenantId, slug: source.slug }, select: { id: true } });
    if (existing) continue;

    const pinned =
      source.pinnedVersionNumber === null
        ? null
        : await client.documentTemplateVersion.findFirst({
            where: { templateId: source.id, versionNumber: source.pinnedVersionNumber },
          });
    // An unpinned source would clone into a row `resolveForGeneration` refuses to serve — the same
    // refusal `TenantReferenceSetService.copyDocumentTemplates` makes.
    if (!pinned) continue;

    const id = cloneId(tenantId, 'document-template', source.id);
    await client.documentTemplate.create({
      data: {
        id,
        tenantId,
        slug: source.slug,
        name: source.name,
        description: source.description,
        status: 'PUBLISHED',
        pinnedVersionNumber: 1,
        // Never the tenant default — the workflow node's `documentTemplateSlug` is the selector,
        // and a lane that names none must keep falling open to the platform shape.
        isDefault: false,
        sourceTemplateSlug: source.slug,
        templateLocked: true,
        createdBy: SYSTEM_USER_ID,
      },
    });
    await client.documentTemplateVersion.create({
      data: {
        id: cloneId(tenantId, 'document-template-version', pinned.id),
        tenantId,
        templateId: id,
        // The clone's history restarts at 1 — a tenant's version lineage is its own.
        versionNumber: 1,
        shape: pinned.shape as never,
        compiled: pinned.compiled as never,
        compilerVersion: pinned.compilerVersion,
        checksum: pinned.checksum,
        changeReason: 'Provisioned from the platform reference set',
        createdBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

// =============================================================================
// Workflow definitions + assignments (TASK-930 §6.3)
// =============================================================================

/** A compiled artifact, re-stamped for its new owner. */
export interface RestampTarget {
  definitionId: string;
  tenantId: string;
  /** The tenant's clone of the context schema the trigger references, and its pinned version. */
  schemaId: string;
  versionId: string;
}

const TRIGGER_NODE_TYPE = 'core.trigger';

/**
 * Re-stamp a frozen `compiledConfig` for a clone: `definitionId` / `tenantId`, the trigger's
 * context-schema reference (on the compiled trigger node AND in `policyBindings.contextSchemaRefs`
 * / `contextSchemaVersionId`), then the checksum — sha256 over the contract's canonical JSON of
 * every other field, exactly as `compile()` computes it. PURE: the source object is not touched.
 *
 * Why re-stamp rather than copy verbatim (the agent copier's posture): a workflow's artifact
 * NAMES its owner (`definitionId`, `tenantId`) and its tenant's schema row, so a verbatim copy
 * would be a SYSTEM artifact wearing a tenant's row id. The resolved payload schema inside stays —
 * the clone's definition is byte-identical to its source. `task-930-reference-set-workflows.test.ts`
 * proves the result equals a real `compile()` of the re-pointed graph in the target tenant.
 */
export function restampCompiledConfig(compiled: Record<string, unknown>, target: RestampTarget): Record<string, unknown> {
  const next = JSON.parse(JSON.stringify(compiled)) as Record<string, unknown>;
  next.definitionId = target.definitionId;
  next.tenantId = target.tenantId;
  const policyBindings = (next.policyBindings ?? {}) as Record<string, unknown>;
  if (policyBindings.contextSchemaVersionId !== undefined) policyBindings.contextSchemaVersionId = target.versionId;
  if (Array.isArray(policyBindings.contextSchemaRefs)) {
    policyBindings.contextSchemaRefs = (policyBindings.contextSchemaRefs as Array<Record<string, unknown>>).map((ref) => ({
      ...ref,
      schemaId: target.schemaId,
      versionId: target.versionId,
    }));
  }
  next.policyBindings = policyBindings;
  for (const stage of (next.stages ?? []) as Array<{ nodes?: Array<Record<string, unknown>> }>) {
    for (const node of stage.nodes ?? []) {
      if (node.type !== TRIGGER_NODE_TYPE) continue;
      const config = (node.config ?? {}) as Record<string, unknown>;
      const contextSchema = config.contextSchema as Record<string, unknown> | undefined;
      if (contextSchema && typeof contextSchema.contextSchemaId === 'string') contextSchema.contextSchemaId = target.schemaId;
    }
  }
  delete next.checksum;
  return { ...next, checksum: createHash('sha256').update(canonicalJson(next)).digest('hex') };
}

/** The graph with its trigger re-pointed at `schemaId`; `null` when the trigger binds no reference. */
function repointTriggerGraph(graph: unknown, schemaId: string): { graph: Record<string, unknown>; sourceSchemaId: string } | null {
  const next = JSON.parse(JSON.stringify(graph)) as { nodes?: Array<Record<string, unknown>> };
  const trigger = (next.nodes ?? []).find((node) => node.type === TRIGGER_NODE_TYPE);
  const contextSchema = ((trigger?.config as Record<string, unknown> | undefined)?.contextSchema ?? null) as Record<string, unknown> | null;
  if (!contextSchema || typeof contextSchema.contextSchemaId !== 'string') return null;
  const sourceSchemaId = contextSchema.contextSchemaId;
  contextSchema.contextSchemaId = schemaId;
  return { graph: next as Record<string, unknown>, sourceSchemaId };
}

/**
 * Clone every PUBLISHED + ACTIVE SYSTEM workflow definition into one tenant, PUBLISHED + ACTIVE
 * (the same posture as `copyAgents`: an assignment must resolve, and a DRAFT would not), with
 * the provenance `WorkflowDefinitionService.cloneFromSystem` stamps (`sourceTemplateSlug`,
 * `templateLocked`). The trigger's context-schema reference is re-pointed by SLUG at the
 * tenant's own clone — the schema was copied first (`copyContextSchemas`) — and the artifact is
 * re-stamped (see `restampCompiledConfig`). A source whose schema the tenant does not hold is
 * skipped: a workflow whose trigger cannot resolve is unservable, and looks provisioned.
 */
async function copyWorkflowDefinitions(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.workflowDefinition.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED' },
    orderBy: { slug: 'asc' },
  });
  let added = 0;
  for (const source of sources) {
    const existing = await client.workflowDefinition.findFirst({ where: { tenantId, slug: source.slug }, select: { id: true } });
    if (existing) continue;

    const id = cloneId(tenantId, 'workflow-definition', source.id);
    let graph = source.graph as Record<string, unknown>;
    let compiledConfig = source.compiledConfig as Record<string, unknown> | null;
    // TASK-982 — the clone's own binding column, rebound to the TENANT's schema row below; stays
    // `null` when the trigger binds no reference at all (the `else` branch, same as the source).
    let contextSchemaId: string | null = null;

    // Resolve the SYSTEM schema the trigger names → its slug → the tenant's clone of that slug.
    const probe = repointTriggerGraph(source.graph, '');
    if (probe) {
      const sourceSchema = await client.consultationContextSchema.findFirst({
        where: { id: probe.sourceSchemaId },
        select: { id: true, slug: true },
      });
      const clone = sourceSchema
        ? await client.consultationContextSchema.findFirst({
            where: { tenantId, slug: sourceSchema.slug, resourceStatus: 'ENABLED' },
            select: { id: true, pinnedVersionNumber: true },
          })
        : null;
      const version =
        clone && clone.pinnedVersionNumber !== null
          ? await client.consultationContextSchemaVersion.findFirst({
              where: { schemaId: clone.id, versionNumber: clone.pinnedVersionNumber },
              select: { id: true },
            })
          : null;
      if (!clone || !version) continue;
      graph = repointTriggerGraph(source.graph, clone.id)!.graph;
      compiledConfig = compiledConfig
        ? restampCompiledConfig(compiledConfig, { definitionId: id, tenantId, schemaId: clone.id, versionId: version.id })
        : null;
      contextSchemaId = clone.id;
    } else if (compiledConfig) {
      compiledConfig = restampCompiledConfig(compiledConfig, { definitionId: id, tenantId, schemaId: '', versionId: '' });
    }

    await client.workflowDefinition.create({
      data: {
        id,
        tenantId,
        slug: source.slug,
        name: source.name,
        description: source.description,
        paletteKey: source.paletteKey,
        versionNumber: 1,
        parentVersionId: null,
        status: 'PUBLISHED',
        isActive: true,
        sourceTemplateSlug: source.slug,
        templateLocked: true,
        graph: graph as never,
        graphChecksum: createHash('sha256').update(canonicalJson(graph)).digest('hex'),
        compiledConfig: compiledConfig as never,
        compiledConfigChecksum: compiledConfig ? (compiledConfig.checksum as string) : null,
        registryChecksum: source.registryChecksum,
        // TASK-982 — the same three binding columns `WorkflowDefinitionService.publish` stamps,
        // rebound to the TENANT's own clone exactly as the graph's trigger is rebound above.
        // `contextSchemaVersionNumber`/`contextSchemaFollowsLatest` copy verbatim from the source:
        // cloning moves which SCHEMA the trigger points at, never which binding the author chose.
        contextSchemaId,
        contextSchemaVersionNumber: contextSchemaId !== null ? source.contextSchemaVersionNumber : null,
        contextSchemaFollowsLatest: contextSchemaId !== null && source.contextSchemaFollowsLatest,
        validationReport: source.validationReport as never,
        needsReview: false,
        validatedAt: source.validatedAt,
        publishedAt: new Date(),
        // The platform's tags assert something about the PLATFORM's row, not a tenant's copy.
        tags: [],
        createdBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

/**
 * Every live SYSTEM TENANT-scope workflow assignment, with its `isDefault` and its WORM change row
 * (DEPARTMENT rows are tenant topology and are skipped — §6.3).
 *
 * TASK-1102 (OD-12): a tier may now hold SEVERAL workflows for one `(scope, scopeId, palette,
 * selector)` key, exactly one of them the default, so this copies EVERY row of a set rather than one
 * per key, keyed on `(scope, paletteKey, selectorKey, workflowDefinitionSlug)`. Defaults go first.
 * A key the tenant holds a row for that SYSTEM's set does not carry is DECIDED and left alone (a
 * re-seed must not grow a decided tenant's picker); a source default lands as a plain sibling when
 * the tenant already holds one (the live-row partial unique index on `isDefault` would refuse it).
 *
 * Written only when the slug resolves to a PUBLISHED + ACTIVE definition in the tenant, and never
 * over a row the tenant already holds for that `(palette, selector, slug)`. Mirrors
 * `TenantReferenceSetService.copyWorkflowAssignments`.
 */
async function copyWorkflowAssignments(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.workflowAssignment.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, scope: 'TENANT', resourceStatus: 'ENABLED' },
  });
  // A "set" is the SYSTEM rows of one (palette, selector) key, defaults first.
  const sets = new Map<string, typeof sources>();
  for (const source of [...sources].sort((a, b) => Number(b.isDefault) - Number(a.isDefault))) {
    const key = `${source.paletteKey}\u0000${source.selectorKey}`;
    sets.set(key, [...(sets.get(key) ?? []), source]);
  }

  let added = 0;
  for (const members of sets.values()) {
    const { paletteKey, selectorKey } = members[0]!;
    const held = (
      await client.workflowAssignment.findMany({
        where: { tenantId, scope: 'TENANT', scopeId: null, paletteKey, selectorKey, resourceStatus: 'ENABLED' },
      })
    ).map((row) => ({ workflowDefinitionSlug: row.workflowDefinitionSlug, isDefault: row.isDefault }));

    // The tenant DECIDED this key when it holds a row SYSTEM's set does not carry (ArcaAI's phase-29
    // TENANT default): leave the whole key alone. A tenant holding only members of the set is
    // incomplete, not decided, and is filled in.
    const systemSlugs = new Set(members.map((member) => member.workflowDefinitionSlug));
    if (held.some((row) => !systemSlugs.has(row.workflowDefinitionSlug))) continue;

    for (const source of members) {
      if (held.some((row) => row.workflowDefinitionSlug === source.workflowDefinitionSlug)) continue;

      const resolvable = await client.workflowDefinition.findFirst({
        where: { tenantId, slug: source.workflowDefinitionSlug, status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED' },
        select: { id: true },
      });
      if (!resolvable) continue;

      const isDefault = source.isDefault && !held.some((row) => row.isDefault);
      await client.workflowAssignment.create({
        data: {
          id: cloneId(tenantId, 'workflow-assignment', source.id),
          tenantId,
          scope: 'TENANT',
          scopeId: null,
          paletteKey: source.paletteKey,
          workflowDefinitionSlug: source.workflowDefinitionSlug,
          selectorKey: source.selectorKey,
          isDefault,
          createdBy: SYSTEM_USER_ID,
        },
      });
      await client.workflowAssignmentChange.create({
        data: {
          id: cloneId(tenantId, 'workflow-assignment-change', source.id),
          tenantId,
          scope: 'TENANT',
          scopeId: null,
          paletteKey: source.paletteKey,
          changedBy: SYSTEM_USER_ID,
          assignmentVersion: 1,
          beforeSlug: null,
          afterSlug: source.workflowDefinitionSlug,
          reason: 'Provisioned from the platform reference set',
        },
      });
      held.push({ workflowDefinitionSlug: source.workflowDefinitionSlug, isDefault });
      added += 1;
    }
  }
  return added;
}

/**
 * TASK-1102 (OD-2, OD-7, AC-16) — one TENANT-tier document-template binding per SYSTEM TENANT-tier
 * binding (`new-visit` / `revisit` -> the library templates, seeded by phase 27). DEPARTMENT and
 * DOCTOR rows name topology of the source tenant and are never copied.
 *
 * CREATE-ONLY on `(scope, scopeId, departmentId, visitTypeKey)`: a tenant that already holds a live
 * row at the key — whatever slug it points at — keeps it. Written only when the tenant holds a
 * SERVABLE template of that slug (the document-template kind ran first), the same rule the runtime
 * service enforces at write time (`DOCUMENT_TEMPLATE_NOT_SERVABLE`). Mirrors
 * `TenantReferenceSetService.copyDocumentTemplateAssignments`.
 */
async function copyDocumentTemplateAssignments(client: CorePrismaClient, tenantId: string): Promise<number> {
  const sources = await client.documentTemplateAssignment.findMany({
    where: { tenantId: SYSTEM_TENANT_ID, scope: 'TENANT', resourceStatus: 'ENABLED' },
  });
  let added = 0;
  for (const source of sources) {
    const existing = await client.documentTemplateAssignment.findFirst({
      where: { tenantId, scope: 'TENANT', scopeId: null, departmentId: null, visitTypeKey: source.visitTypeKey, resourceStatus: 'ENABLED' },
      select: { id: true },
    });
    if (existing) continue;

    const template = await client.documentTemplate.findFirst({
      where: { tenantId, slug: source.documentTemplateSlug, resourceStatus: 'ENABLED' },
      select: { status: true, pinnedVersionNumber: true },
    });
    const servable = template && template.pinnedVersionNumber !== null && (template.status === 'PUBLISHED' || template.status === 'APPROVED');
    if (!servable) continue;

    await client.documentTemplateAssignment.create({
      data: {
        id: cloneId(tenantId, 'document-template-assignment', source.id),
        tenantId,
        scope: 'TENANT',
        scopeId: null,
        departmentId: null,
        visitTypeKey: source.visitTypeKey,
        documentTemplateSlug: source.documentTemplateSlug,
        createdBy: SYSTEM_USER_ID,
      },
    });
    added += 1;
  }
  return added;
}

/**
 * Provision ONE tenant, in the order the runtime requires: schemas, prompts, agents (whose
 * instruction is re-pointed at the prompt clones), the assignments that name them, and finally the
 * document templates.
 *
 * The ORDER is `REFERENCE_SET_KINDS`, and it is load-bearing rather than tidy —
 * `tenant-reference-set-parity.contract.test.ts` asserts both implementations share it.
 * `documentTemplates` sits last here because it sits immediately before `workflowDefinitions`
 * there: a `consultation.realtimeSummary` node binds its shape by ROW ID, and
 * `WorkflowDefinitionService.cloneFromSystem` re-points that binding by SLUG in the target tenant,
 * so the template has to exist before a workflow can be copied onto it.
 *
 * Workflow definitions and their TENANT-scope assignments come LAST (TASK-930 §6.3): a definition's
 * trigger is re-pointed at the schema clone made first, and an assignment is only written once
 * the definition it names resolves in the tenant.
 *
 * The document-template BINDINGS come after both (TASK-1102): a binding names a template slug that
 * must already be servable in the tenant, and `REFERENCE_SET_KINDS` lists them last.
 */
export async function provisionTenantReferenceSet(client: CorePrismaClient, tenantId: string): Promise<ReferenceSetSeedSummary> {
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
    throw new Error('The SYSTEM tenant is the reference set; it cannot be provisioned from itself.');
  }
  const contextSchemas = await copyContextSchemas(client, tenantId);
  const promptTemplates = await copyPromptTemplates(client, tenantId);
  const agents = await copyAgents(client, tenantId);
  const agentAssignments = await copyAgentAssignments(client, tenantId);
  const documentTemplates = await copyDocumentTemplates(client, tenantId);
  const workflowDefinitions = await copyWorkflowDefinitions(client, tenantId);
  const workflowAssignments = await copyWorkflowAssignments(client, tenantId);
  const documentTemplateAssignments = await copyDocumentTemplateAssignments(client, tenantId);
  return {
    tenantId,
    contextSchemas,
    promptTemplates,
    agents,
    agentAssignments,
    documentTemplates,
    workflowDefinitions,
    workflowAssignments,
    documentTemplateAssignments,
  };
}

/** Every non-SYSTEM tenant that exists — the seed population, plus anything created since. */
export async function provisionAllTenantReferenceSets(client: CorePrismaClient): Promise<ReferenceSetSeedSummary[]> {
  const tenants = await client.tenant.findMany({
    where: { id: { not: SYSTEM_TENANT_ID }, resourceStatus: 'ENABLED' },
    select: { id: true, key: true },
    orderBy: { key: 'asc' },
  });
  const summaries: ReferenceSetSeedSummary[] = [];
  for (const tenant of tenants) {
    if (tenant.id === SYSTEM_TENANT_ID) continue;
    summaries.push(await provisionTenantReferenceSet(client, tenant.id));
  }
  return summaries;
}

export const seedTenantReferenceSets = async (client: CorePrismaClient): Promise<void> => {
  console.log('Provisioning the SYSTEM reference set into every tenant...');
  const summaries = await provisionAllTenantReferenceSets(client);
  for (const summary of summaries) {
    console.log(
      `  ${summary.tenantId}: +${summary.contextSchemas} context schema(s), +${summary.promptTemplates} prompt template(s), ` +
        `+${summary.agents} agent(s), +${summary.agentAssignments} assignment(s), ` +
        `+${summary.documentTemplates} document template(s), +${summary.workflowDefinitions} workflow definition(s), +${summary.workflowAssignments} workflow assignment(s), +${summary.documentTemplateAssignments} document-template binding(s)`,
    );
  }
  if (summaries.length === 0) console.log('  (no non-SYSTEM tenants to provision)');
  console.log(`Reference set provisioned for ${summaries.length} tenant(s). Trigger context schema slug: ${NOTE_CONTEXT_SCHEMA_SLUG}`);
};
