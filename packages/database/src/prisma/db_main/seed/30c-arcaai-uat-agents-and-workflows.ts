/**
 * TASK-1140 — the ArcaAI UAT tenant's 35 agents, 11 workflows and 12 assignments, as built by hand in
 * TASK-1118 and snapshotted into `30-arcaai-uat-agents.generated.ts`.
 *
 * Every lineage collapses to v1 holding what runs today. Live ids are kept, so a reset restores the
 * ids ALaaS and the graphs refer to. Every row is CREATE-ONLY: a re-seed never reverts an admin edit.
 *
 * What the repo derives is derived here too, not copied from the export:
 *  - an agent's `compiledConfig`, checksum and validation report come from `seedAgentSpecs`, reading
 *    the prompts lane B wrote. `requiredVariables` and `guardrails` have no column: the DTO mapper
 *    recomputes the first from the artifact and states the second as a constant, as for ArcaAI's rows;
 *  - a workflow's engine output comes from the real compiler through `scripts/regen-workflow-seeds.ts`,
 *    into `30c-arcaai-uat-agents-and-workflows.generated.ts`.
 *
 * `seedAgentSpecs` warns and skips an agent it cannot resolve. That suits a platform catalogue; here a
 * partial tenant is worse than a failed seed, so {@link assertAgentsResolvable} refuses first and names
 * every slug. It looks only at agents not yet written, so a model retired after an agent was seeded
 * does not fail a re-seed that has nothing to do for that agent.
 *
 * The graphs' `n_finalize` names `casenote-finalization`, which this tenant gets as the phase 26 clone:
 * nothing here reads that row, a workflow names an agent by slug with no foreign key, and the blob's
 * v1 pin is the version `copyAgents` writes. Phase 26 finds this tenant's TENANT default on a slug
 * outside the SYSTEM set, treats the key as decided, and adds no assignment beside it.
 *
 * Runs after lane B's prompts and document templates, after phase 29 and before phase 26. The context
 * schema row arrives after phase 26 (`seedArcaaiUatContextSchema`), so the triggers bind its static id.
 * Excluded from `safe` (`seed-mode.ts`): one customer's content is not platform configuration.
 */
import type { CorePrismaClient } from '../../../client';
import { SYSTEM_TENANT_ID, SYSTEM_USER_ID } from './00-constants';
import { AGENT_TASK_MODEL_TASK_TYPE, seedAgentSpecs, type SeedAgentSpec, type SeedAgentTask, type SeedAgentsClient } from './25-agents';
import {
  createWorkflowDefinitions,
  definitionRow,
  generatedFor,
  workflowTargetKey,
  type SeedGraph,
  type SeedWorkflowsClient,
  type WorkflowSeedTarget,
} from './28-workflow-library';
import { ARCAAI_UAT_AGENTS, ARCAAI_UAT_WORKFLOWS, ARCAAI_UAT_WORKFLOW_ASSIGNMENTS } from './30-arcaai-uat-agents.generated';
import { ARCAAI_UAT_CONTEXT_SCHEMA } from './30-arcaai-uat-content.generated';
import { ARCAAI_UAT_TENANT } from './30-arcaai-uat-tenant.generated';
import { ARCAAI_UAT_GENERATED, REGISTRY_CHECKSUM } from './30c-arcaai-uat-agents-and-workflows.generated';

export const ARCAAI_UAT_TENANT_ID = ARCAAI_UAT_TENANT.id;

/** `AgentModelFallback` id block: SYSTEM starts at 1, Global at 100, ArcaAI at 200 to 400. */
const FALLBACK_SEQ_START = 500;
/** `9A000000` change-row slot: 0000 SYSTEM, 0001 ArcaAI, 0002 Global. */
const assignmentChangeIdFor = (n: number) => `9a000000-0000-0001-0003-${String(n).padStart(12, '0')}`;

// =============================================================================
// Agents
// =============================================================================

export const ARCAAI_UAT_AGENT_SPECS: SeedAgentSpec[] = ARCAAI_UAT_AGENTS.map((agent) => ({
  id: agent.id,
  tenantId: ARCAAI_UAT_TENANT_ID,
  slug: agent.slug,
  name: agent.name,
  description: agent.description,
  task: agent.task as SeedAgentTask,
  modelSlug: agent.modelSlug,
  fallbackModelSlugs: [...(agent.fallbacks as ReadonlyArray<{ priority: number; modelSlug: string }>)]
    .sort((a, b) => a.priority - b.priority)
    .map((fallback) => fallback.modelSlug),
  instruction: agent.instruction,
  // `{}` is what a publish freezes for a null column (`AgentService.compile`), and what this spec's
  // artifact must carry. `withSnapshotParameters` keeps the column itself as the snapshot has it.
  parameters: agent.parameters ?? {},
  outputSchema: agent.outputSchema,
  status: 'PUBLISHED',
  isActive: true,
  tags: agent.tags,
  provenance: null,
}));

const AGENT_IDS_WITH_NULL_PARAMETERS: ReadonlySet<string> = new Set(
  ARCAAI_UAT_AGENTS.filter((agent) => agent.parameters === null).map((agent) => agent.id),
);

/**
 * `seedAgentSpecs` writes one `parameters` into both the column and the artifact, and it is not this
 * phase's to change. The live scribe and NER rows hold a null column over a `{}` artifact, so the
 * write restores the null.
 */
const withSnapshotParameters = (client: SeedArcaaiUatClient): SeedAgentsClient => ({
  aiModel: client.aiModel,
  promptTemplate: client.promptTemplate,
  promptVersion: client.promptVersion,
  agentModelFallback: client.agentModelFallback,
  agentAssignment: client.agentAssignment,
  agent: {
    findUnique: (args) => client.agent.findUnique(args),
    create: ({ data }) => {
      const row = data as { id: string };
      return client.agent.create({ data: AGENT_IDS_WITH_NULL_PARAMETERS.has(row.id) ? { ...row, parameters: null } : row });
    },
  },
});

/** Refuse before the first write if `seedAgentSpecs` would have to skip an agent still to be created. */
async function assertAgentsResolvable(client: SeedArcaaiUatClient): Promise<void> {
  const models = await client.aiModel.findMany({ where: { tenantId: SYSTEM_TENANT_ID } });
  const modelBySlug = new Map(models.map((model) => [model.slug, model]));
  const problems: string[] = [];

  for (const spec of ARCAAI_UAT_AGENT_SPECS) {
    if (await client.agent.findUnique({ where: { id: spec.id }, select: { id: true } })) continue;

    for (const slug of [spec.modelSlug, ...spec.fallbackModelSlugs]) {
      const model = modelBySlug.get(slug);
      if (!model) problems.push(`${spec.slug}: model '${slug}' is not in the SYSTEM catalogue`);
      else if (model.taskType !== AGENT_TASK_MODEL_TASK_TYPE[spec.task]) {
        problems.push(`${spec.slug}: model '${slug}' is ${model.taskType}, not ${AGENT_TASK_MODEL_TASK_TYPE[spec.task]}`);
      }
    }

    const promptTemplateId = spec.instruction?.promptTemplateId;
    if (typeof promptTemplateId === 'string') {
      const template = await client.promptTemplate.findUnique({ where: { id: promptTemplateId } });
      if (template?.status !== 'APPROVED') {
        problems.push(
          `${spec.slug}: prompt template ${promptTemplateId} is ${template ? `${template.status ?? 'DRAFT'}, not APPROVED` : 'not seeded'}`,
        );
      }
    }
  }

  if (problems.length > 0) throw new Error(`The ArcaAI UAT agents cannot be seeded:\n  ${problems.join('\n  ')}`);
}

// =============================================================================
// Workflows
// =============================================================================

export const ARCAAI_UAT_WORKFLOW_TARGETS: WorkflowSeedTarget[] = ARCAAI_UAT_WORKFLOWS.map((workflow) => ({
  key: workflowTargetKey('ARCAAI_UAT', workflow.slug),
  id: workflow.id,
  tenantId: ARCAAI_UAT_TENANT_ID,
  slug: workflow.slug,
  name: workflow.name,
  description: workflow.description,
  graph: workflow.graph as unknown as SeedGraph,
  contextSchemaVersionId: ARCAAI_UAT_CONTEXT_SCHEMA.versionId,
  contextSchemaDefinition: ARCAAI_UAT_CONTEXT_SCHEMA.definition,
  tags: workflow.tags,
  sourceTemplateSlug: null,
}));

/** LAZY — the regen script imports this module for the GRAPHS before the blobs are current. */
export const arcaaiUatWorkflowDefinitions = () =>
  ARCAAI_UAT_WORKFLOW_TARGETS.map((target) => definitionRow(target, generatedFor(ARCAAI_UAT_GENERATED, target.key), REGISTRY_CHECKSUM));

// =============================================================================
// Assignments
// =============================================================================

/** `departmentIdByCode` maps a code to the PERSISTED department id, as phase 29 does. */
export function arcaaiUatWorkflowAssignments(departmentIdByCode: ReadonlyMap<string, string>) {
  const rows = ARCAAI_UAT_WORKFLOW_ASSIGNMENTS.map((assignment) => {
    const scopeId = assignment.departmentCode === null ? null : departmentIdByCode.get(assignment.departmentCode);
    if (scopeId === undefined) throw new Error(`Missing ArcaAI UAT department for code ${assignment.departmentCode}`);
    return {
      id: assignment.id,
      tenantId: ARCAAI_UAT_TENANT_ID,
      scope: assignment.scope as 'TENANT' | 'DEPARTMENT',
      scopeId,
      paletteKey: assignment.paletteKey,
      workflowDefinitionSlug: assignment.workflowDefinitionSlug,
      selectorKey: '',
      isDefault: assignment.isDefault,
      createdBy: SYSTEM_USER_ID,
    };
  });
  const changes = rows.map((row, index) => ({
    id: assignmentChangeIdFor(index + 1),
    tenantId: ARCAAI_UAT_TENANT_ID,
    scope: row.scope,
    scopeId: row.scopeId,
    paletteKey: row.paletteKey,
    changedBy: SYSTEM_USER_ID,
    assignmentVersion: 1,
    beforeSlug: null as string | null,
    afterSlug: row.workflowDefinitionSlug,
    reason: `Seeded day-1 ArcaAI UAT ${row.scope === 'TENANT' ? 'tenant default' : 'department'} consultation workflow (TASK-1140).`,
  }));
  return { rows, changes };
}

/**
 * `writeWorkflowAssignments` updates on conflict, which would revert an admin's edit, so the upsert
 * here has an empty `update`. It stays an upsert because the soft-delete extension filters `findUnique`
 * but not `upsert`: a row an admin removed must stay removed, not collide on its primary key.
 */
async function createWorkflowAssignments(client: SeedWorkflowsClient, departmentIdByCode: ReadonlyMap<string, string>): Promise<number> {
  const { rows, changes } = arcaaiUatWorkflowAssignments(departmentIdByCode);
  for (const row of rows) await client.workflowAssignment.upsert({ where: { id: row.id }, create: row, update: {} });
  // Append-only WORM table, with no soft delete to step around.
  for (const change of changes) {
    const existing = await client.workflowAssignmentChange.findUnique({ where: { id: change.id }, select: { id: true } });
    if (!existing) await client.workflowAssignmentChange.create({ data: change });
  }
  return rows.length;
}

// =============================================================================
// Seeding
// =============================================================================

export interface SeedArcaaiUatClient extends SeedAgentsClient, SeedWorkflowsClient {
  department: {
    findMany(args: {
      where: { tenantId: string; code: { in: string[] } };
      select: { id: true; code: true };
    }): Promise<Array<{ id: string; code: string }>>;
  };
}

export const seedArcaaiUatAgentsAndWorkflows = async (client: CorePrismaClient | SeedArcaaiUatClient): Promise<void> => {
  const typed = client as unknown as SeedArcaaiUatClient;
  console.log('Seeding the ArcaAI UAT agents, consultation workflows and assignments ...');

  await assertAgentsResolvable(typed);
  const agents = await seedAgentSpecs(withSnapshotParameters(typed), ARCAAI_UAT_AGENT_SPECS, 'ArcaAI UAT', FALLBACK_SEQ_START);
  if (agents.skippedUnresolvable > 0)
    throw new Error(`${agents.skippedUnresolvable} ArcaAI UAT agent(s) could not be resolved; see the warnings above`);

  const definitions = await createWorkflowDefinitions(typed, arcaaiUatWorkflowDefinitions());

  const departmentCodes = ARCAAI_UAT_WORKFLOW_ASSIGNMENTS.flatMap((assignment) =>
    assignment.departmentCode === null ? [] : [assignment.departmentCode],
  );
  const departments = await typed.department.findMany({
    where: { tenantId: ARCAAI_UAT_TENANT_ID, code: { in: departmentCodes } },
    select: { id: true, code: true },
  });
  const assignments = await createWorkflowAssignments(typed, new Map(departments.map((department) => [department.code, department.id])));

  console.log(
    `  ✓ ArcaAI UAT agents: ${agents.created} created, ${agents.skippedExisting} skipped · workflows: ${definitions.created} created, ${definitions.skipped} skipped · assignments: ${assignments}`,
  );
};
