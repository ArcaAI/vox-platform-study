/**
 * TASK-1140 lane C — the ArcaAI UAT tenant's 35 agents, 11 workflows and 12 assignments.
 *
 * The load-bearing half is COMPILE PARITY, as in `task-930-workflow-seeds.test.ts`: every graph is
 * re-run through the regen script's own `engineOutputFor` and compared to the committed blob. The
 * rest proves the snapshot arrives unchanged, every reference resolves, a missing model fails the
 * seed instead of skipping an agent, the second run writes nothing, and phase 26 still provisions
 * the tenant around what this phase wrote. No live database: an in-memory client stands in.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { PLATFORM_HIDDEN_AGENT_SLUGS, SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, SYSTEM_TENANT_ID, SYSTEM_USER_ID } from '../00-constants';
import { DEFAULT_AI_MODELS, RETIRED_AI_MODEL_SLUGS } from '../06-ai-models';
import { OUTPUT_LANGUAGE_POLICY_TEMPLATES } from '../07-prompt-template';
import { NOTE_CONTEXT_SCHEMAS, NOTE_CONTEXT_SCHEMA_VERSIONS, payloadSchemaFromDefinition } from '../07e-consultation-note-context-schema';
import { AGENT_TASK_MODEL_TASK_TYPE, PLATFORM_AGENT_ASSIGNMENTS, PLATFORM_AGENT_SPECS, buildAgentRow } from '../25-agents';
import { cloneId, provisionTenantReferenceSet } from '../26-tenant-reference-set';
import { WORKFLOW_LIBRARY_ASSIGNMENTS, WORKFLOW_LIBRARY_ASSIGNMENT_CHANGES, workflowLibraryDefinitions } from '../28-workflow-library';
import { ARCAAI_UAT_AGENTS, ARCAAI_UAT_WORKFLOWS, ARCAAI_UAT_WORKFLOW_ASSIGNMENTS } from '../30-arcaai-uat-agents.generated';
import { ARCAAI_UAT_CONTEXT_SCHEMA, ARCAAI_UAT_DOCUMENT_TEMPLATES, ARCAAI_UAT_PROMPT_TEMPLATES } from '../30-arcaai-uat-content.generated';
import { ARCAAI_UAT_DEPARTMENTS, ARCAAI_UAT_TENANT } from '../30-arcaai-uat-tenant.generated';
import {
  ARCAAI_UAT_AGENT_SPECS,
  ARCAAI_UAT_WORKFLOW_TARGETS,
  arcaaiUatWorkflowAssignments,
  arcaaiUatWorkflowDefinitions,
  seedArcaaiUatAgentsAndWorkflows,
} from '../30c-arcaai-uat-agents-and-workflows';
import { ARCAAI_UAT_GENERATED, REGISTRY_CHECKSUM } from '../30c-arcaai-uat-agents-and-workflows.generated';

// Loaded by PATH: `scripts/` and the sibling packages sit outside this package's `rootDir`, the
// posture of `task-930-workflow-seeds.test.ts`.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (relative: string): Promise<any> => import(/* @vite-ignore */ path.resolve(HERE, relative));
const { engineOutputFor } = await load('../../../../../scripts/regen-workflow-seeds.ts');
const contract = await load('../../../../../../workflow-contract/dist/index.mjs');
const { jsonSchemaValueProblems } = await load('../../../../../../json-schema-subset/dist/index.mjs');
const { agentPromptPins } = await load('../../../../../../applications/src/services/workflow-definition/publish-pins.ts');
const { agentRequiredVariables } = await load('../../../../../../applications/src/services/agent/agent-required-variables.ts');

const UAT = ARCAAI_UAT_TENANT.id;
const FINALIZER_SLUG = 'casenote-finalization';
const UAT_AGENT_SLUGS = new Set(ARCAAI_UAT_AGENTS.map((agent) => agent.slug));

type Row = Record<string, any>;

const matches = (row: Row, where: Row | undefined): boolean =>
  Object.entries(where ?? {}).every(([key, expected]) => {
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected) && 'in' in expected)
      return (expected.in as unknown[]).includes(row[key]);
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected) && 'not' in expected) return row[key] !== expected.not;
    return row[key] === expected;
  });

class Table {
  rows: Row[] = [];
  constructor(readonly log: { create: number; nonEmptyUpdate: number }) {}
  findMany({ where }: { where?: Row; orderBy?: Row; select?: Row } = {}) {
    return Promise.resolve(this.rows.filter((row) => matches(row, where)));
  }
  findFirst({ where }: { where?: Row; select?: Row } = {}) {
    return Promise.resolve(this.rows.find((row) => matches(row, where)) ?? null);
  }
  findUnique({ where }: { where: Row; select?: Row }) {
    return this.findFirst({ where });
  }
  create({ data }: { data: Row }) {
    if (this.rows.some((row) => row.id === data.id)) throw new Error(`duplicate primary key ${String(data.id)}`);
    this.log.create += 1;
    const row = { resourceStatus: 'ENABLED', ...data };
    this.rows.push(row);
    return Promise.resolve(row);
  }
  upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
    const existing = this.rows.find((row) => matches(row, where));
    if (!existing) return this.create({ data: create });
    if (Object.keys(update).length > 0) this.log.nonEmptyUpdate += 1;
    Object.assign(existing, update);
    return Promise.resolve(existing);
  }
}

const TABLES = [
  'aiModel',
  'department',
  'consultationContextSchema',
  'consultationContextSchemaVersion',
  'promptTemplate',
  'promptVersion',
  'agent',
  'agentModelFallback',
  'agentAssignment',
  'documentTemplate',
  'documentTemplateVersion',
  'documentTemplateAssignment',
  'workflowDefinition',
  'workflowAssignment',
  'workflowAssignmentChange',
] as const;

type FakeClient = Record<(typeof TABLES)[number], Table>;

function makeClient(): { client: FakeClient; log: { create: number; nonEmptyUpdate: number } } {
  const log = { create: 0, nonEmptyUpdate: 0 };
  return { client: Object.fromEntries(TABLES.map((name) => [name, new Table(log)])) as FakeClient, log };
}

/** What phases 04, 06 and 30b leave behind, which is all this phase reads. */
function seedPrerequisites(client: FakeClient): void {
  client.aiModel.rows = (DEFAULT_AI_MODELS as unknown as Row[]).map((model) => ({
    id: `model:${String(model.slug)}`,
    tenantId: SYSTEM_TENANT_ID,
    slug: model.slug,
    taskType: model.taskType,
    provider: model.provider ?? null,
    wireModelId: model.wireModelId ?? null,
  }));
  client.department.rows = ARCAAI_UAT_DEPARTMENTS.map((department) => ({ id: department.id, tenantId: UAT, code: department.code }));
  client.promptTemplate.rows = ARCAAI_UAT_PROMPT_TEMPLATES.map((template) => ({
    id: template.id,
    tenantId: UAT,
    name: template.name,
    status: 'APPROVED',
    content: template.content,
    variables: template.variables,
    approvedVersionNumber: 1,
    currentVersionNumber: 1,
    resourceStatus: 'ENABLED',
  }));
  client.promptVersion.rows = ARCAAI_UAT_PROMPT_TEMPLATES.map((template) => ({
    id: template.versionId,
    tenantId: UAT,
    promptTemplateId: template.id,
    versionNumber: 1,
    content: template.content,
    variables: template.variables,
  }));
}

/** What the SYSTEM tenant holds when phase 26 runs, enough to run the real copier. */
async function seedSystemReferenceSet(client: FakeClient): Promise<void> {
  for (const schema of NOTE_CONTEXT_SCHEMAS) await client.consultationContextSchema.create({ data: schema as Row });
  for (const version of NOTE_CONTEXT_SCHEMA_VERSIONS) await client.consultationContextSchemaVersion.create({ data: version as Row });
  const policy = (OUTPUT_LANGUAGE_POLICY_TEMPLATES as unknown as Row[]).find((row) => row.id === SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID)!;
  await client.promptTemplate.create({ data: { ...policy, status: 'APPROVED' } });
  await client.promptVersion.create({
    data: { id: 'system-policy-version', promptTemplateId: policy.id, versionNumber: 1, content: policy.content, variables: null },
  });
  const model = { id: 'model:system', slug: 'system', taskType: 'unused', provider: null, wireModelId: null };
  for (const spec of PLATFORM_AGENT_SPECS) await client.agent.create({ data: buildAgentRow(spec, model, [], null) as Row });
  for (const row of PLATFORM_AGENT_ASSIGNMENTS)
    await client.agentAssignment.create({ data: { ...row, scope: 'TENANT', scopeId: null, selectorKey: row.selectorKey ?? '' } });
  for (const row of workflowLibraryDefinitions().filter((candidate) => candidate.tenantId === SYSTEM_TENANT_ID))
    await client.workflowDefinition.create({ data: row as Row });
  for (const row of WORKFLOW_LIBRARY_ASSIGNMENTS.filter((candidate) => candidate.tenantId === SYSTEM_TENANT_ID))
    await client.workflowAssignment.create({ data: { ...row, isDefault: true } });
  for (const row of WORKFLOW_LIBRARY_ASSIGNMENT_CHANGES.filter((candidate) => candidate.tenantId === SYSTEM_TENANT_ID))
    await client.workflowAssignmentChange.create({ data: row });
}

const agentNodesOf = (graph: { nodes: Array<{ id: string; type: string; config: Row }> }) => graph.nodes.filter((node) => node.type === 'core.agent');

const compiledNodesOf = (compiledConfig: unknown): Array<{ nodeId: string; type: string; config: Row }> =>
  (compiledConfig as { stages: Array<{ nodes: Array<{ nodeId: string; type: string; config: Row }> }> }).stages.flatMap((stage) => stage.nodes);

const snapshotOf = (client: FakeClient, names: ReadonlyArray<(typeof TABLES)[number]>) =>
  Object.fromEntries(names.map((name) => [name, structuredClone(client[name].rows)]));

describe('TASK-1140 lane C — the generated blob is real engine output', () => {
  it('carries the LIVE registry checksum and no blob a target does not claim', () => {
    expect(REGISTRY_CHECKSUM).toBe(contract.registryChecksum());
    expect(Object.keys(ARCAAI_UAT_GENERATED).sort()).toEqual(ARCAAI_UAT_WORKFLOW_TARGETS.map((target) => target.key).sort());
  });

  it.each(ARCAAI_UAT_WORKFLOW_TARGETS.map((target) => [target.key, target] as const))('%s compiles to exactly the committed blob', (key, target) => {
    const real = engineOutputFor(target, REGISTRY_CHECKSUM);
    expect(real.problems).toEqual([]);
    const blob = ARCAAI_UAT_GENERATED[key]!;
    expect(blob.graphChecksum).toBe(real.graphChecksum);
    expect(blob.compiledConfig).toEqual(real.compiledConfig);
    expect(blob.validationReport).toEqual(real.validationReport);
  });

  it('passes the publish gate the way the gateway runs it: agents resolved, zero ERROR', () => {
    const specs = [...ARCAAI_UAT_AGENT_SPECS, PLATFORM_AGENT_SPECS.find((spec) => spec.slug === FINALIZER_SLUG)!];
    const agents = Object.fromEntries(
      specs.map((spec) => [
        spec.slug,
        {
          declaredVariables: Object.keys((spec.instruction?.variables as Row | undefined) ?? {}),
          contextPayloadSchema: null,
          task: spec.task,
          outputSchema: spec.outputSchema,
        },
      ]),
    );
    for (const target of ARCAAI_UAT_WORKFLOW_TARGETS) {
      const findings = contract.publishFindings(target.graph, {
        schemaValueProblems: jsonSchemaValueProblems,
        templateReferenceSeverity: contract.TEMPLATE_REFERENCE_SEVERITY_RELEASE_1,
        triggerContextSchema: payloadSchemaFromDefinition(ARCAAI_UAT_CONTEXT_SCHEMA.definition as never),
        contextSchemaDefinition: ARCAAI_UAT_CONTEXT_SCHEMA.definition,
        agents,
      }) as Array<{ severity: string }>;
      expect(
        findings.filter((finding) => finding.severity === 'ERROR'),
        target.slug,
      ).toEqual([]);
    }
  });

  it('every trigger binds the UAT context schema, FOLLOW LATEST, resolved to its static version id', () => {
    for (const target of ARCAAI_UAT_WORKFLOW_TARGETS) {
      const trigger = target.graph.nodes.find((node) => node.type === 'core.trigger')!;
      expect(trigger.config.contextSchema, target.slug).toEqual({ contextSchemaId: ARCAAI_UAT_CONTEXT_SCHEMA.id });
      const row = arcaaiUatWorkflowDefinitions().find((candidate) => candidate.slug === target.slug)!;
      expect(row.contextSchemaId).toBe(ARCAAI_UAT_CONTEXT_SCHEMA.id);
      expect(row.contextSchemaVersionNumber).toBe(1);
      expect(row.contextSchemaFollowsLatest).toBe(true);
      const bindings = (ARCAAI_UAT_GENERATED[target.key]!.compiledConfig as Row).policyBindings;
      expect(bindings.contextSchemaVersionId).toBe(ARCAAI_UAT_CONTEXT_SCHEMA.versionId);
    }
  });

  it('every agent node is frozen at v1, the version every agent it names exists at, the phase 26 finalizer clone included', () => {
    for (const key of Object.keys(ARCAAI_UAT_GENERATED)) {
      const agentNodes = compiledNodesOf(ARCAAI_UAT_GENERATED[key]!.compiledConfig).filter((node) => node.type === 'core.agent');
      expect(agentNodes.length, key).toBeGreaterThan(0);
      for (const node of agentNodes) expect(node.config.agentRef.versionNumber, `${key} ${node.nodeId}`).toBe(1);
      expect(agentNodes.map((node) => node.config.agentRef.slug)).toContain(FINALIZER_SLUG);
    }
  });
});

describe('TASK-1140 lane C — the snapshot arrives unchanged', () => {
  it('35 agents PUBLISHED and active, ids and authored config kept', () => {
    expect(ARCAAI_UAT_AGENT_SPECS).toHaveLength(35);
    for (const agent of ARCAAI_UAT_AGENTS) {
      const spec = ARCAAI_UAT_AGENT_SPECS.find((candidate) => candidate.id === agent.id)!;
      expect(spec, agent.slug).toBeDefined();
      expect(spec).toMatchObject({
        tenantId: UAT,
        slug: agent.slug,
        name: agent.name,
        description: agent.description,
        task: agent.task,
        modelSlug: agent.modelSlug,
        status: 'PUBLISHED',
        isActive: true,
        provenance: null,
      });
      expect(spec.instruction).toEqual(agent.instruction);
      expect(spec.tags).toEqual(agent.tags);
      expect(spec.outputSchema).toBe(agent.outputSchema);
      expect(spec.fallbackModelSlugs).toEqual((agent.fallbacks as Array<{ modelSlug: string }>).map((fallback) => fallback.modelSlug));
    }
  });

  it('11 workflows PUBLISHED and active at v1, ids and graphs kept, no n_presummary', () => {
    const rows = arcaaiUatWorkflowDefinitions();
    expect(rows).toHaveLength(11);
    for (const workflow of ARCAAI_UAT_WORKFLOWS) {
      const row = rows.find((candidate) => candidate.id === workflow.id)!;
      expect(row, workflow.slug).toMatchObject({
        tenantId: UAT,
        slug: workflow.slug,
        name: workflow.name,
        description: workflow.description,
        paletteKey: workflow.paletteKey,
        status: 'PUBLISHED',
        isActive: true,
        versionNumber: 1,
        createdBy: SYSTEM_USER_ID,
      });
      expect(row.graph).toEqual(workflow.graph);
      expect(row.tags).toEqual(workflow.tags);
      expect(row.graph.nodes.map((node) => node.id)).not.toContain('n_presummary');
    }
  });

  it('every agentRef resolves to a UAT agent or the phase 26 clone, and each department runs its own summary agents', () => {
    expect(PLATFORM_AGENT_SPECS.some((spec) => spec.slug === FINALIZER_SLUG && spec.status === 'PUBLISHED' && spec.isActive)).toBe(true);
    for (const workflow of ARCAAI_UAT_WORKFLOWS) {
      for (const node of agentNodesOf(workflow.graph as never)) {
        const slug = node.config.agentRef.slug as string;
        expect(UAT_AGENT_SLUGS.has(slug) || slug === FINALIZER_SLUG, `${workflow.slug} ${node.id} names ${slug}`).toBe(true);
        expect(node.config.agentRef.versionNumber, `${workflow.slug} ${node.id} authors a pin`).toBeUndefined();
      }
      const slugPart = workflow.departmentCode.toLowerCase();
      const summaries = agentNodesOf(workflow.graph as never).filter((node) => node.id.startsWith('n_summary'));
      expect(summaries.map((node) => node.config.agentRef.slug).sort()).toEqual([
        `uat-${slugPart}-summary-new-visit`,
        `uat-${slugPart}-summary-revisit`,
      ]);
    }
  });

  it('every prompt binding, document template and model slug resolves', () => {
    const templates = new Set(ARCAAI_UAT_PROMPT_TEMPLATES.map((template) => template.id));
    const documents = new Set(ARCAAI_UAT_DOCUMENT_TEMPLATES.map((template) => template.slug));
    const catalogue = new Map((DEFAULT_AI_MODELS as unknown as Row[]).map((model) => [model.slug as string, model]));
    const retired = new Set(RETIRED_AI_MODEL_SLUGS as readonly string[]);

    for (const spec of ARCAAI_UAT_AGENT_SPECS) {
      const instruction = (spec.instruction ?? {}) as {
        promptTemplateId?: string;
        promptVersionNumber?: number;
        documentTemplate?: { slug: string };
      };
      if (spec.task === 'TEXT_GENERATION') {
        expect(templates.has(instruction.promptTemplateId!), `${spec.slug} binds no seeded prompt`).toBe(true);
        expect(instruction.promptVersionNumber, spec.slug).toBe(1);
      }
      if (instruction.documentTemplate) expect(documents.has(instruction.documentTemplate.slug), spec.slug).toBe(true);
      for (const slug of [spec.modelSlug, ...spec.fallbackModelSlugs]) {
        expect(catalogue.get(slug)?.taskType, `${spec.slug} model ${slug}`).toBe(AGENT_TASK_MODEL_TASK_TYPE[spec.task]);
        expect(retired.has(slug), `${spec.slug} model ${slug} is retired`).toBe(false);
      }
    }
    for (const workflow of ARCAAI_UAT_WORKFLOWS) {
      for (const node of agentNodesOf(workflow.graph as never)) {
        if (node.config.documentTemplateSlug) expect(documents.has(node.config.documentTemplateSlug), `${workflow.slug} ${node.id}`).toBe(true);
      }
    }
    for (const agent of ARCAAI_UAT_AGENTS) {
      for (const fallback of agent.fallbacks as Array<{ enabled: boolean }>) expect(fallback.enabled, agent.slug).toBe(true);
    }
  });

  it('requiredVariables and guardrails are derived, and the derivation reproduces the snapshot', () => {
    const contentById = new Map(ARCAAI_UAT_PROMPT_TEMPLATES.map((template) => [template.id, template]));
    for (const agent of ARCAAI_UAT_AGENTS) {
      // `AgentDtoMapper`: guardrails are a constant, and requiredVariables is recomputed from the
      // frozen artifact on a row whose compiledConfig carries none.
      expect(agent.guardrails).toBe('always_on');
      const instruction = agent.instruction as { promptTemplateId?: string };
      const template = instruction.promptTemplateId ? contentById.get(instruction.promptTemplateId) : undefined;
      const resolvedPrompt = template
        ? {
            source: 'template',
            promptTemplateId: template.id,
            promptVersionNumber: 1,
            content: template.content,
            ...(Array.isArray(template.variables) && template.variables.length > 0 ? { variables: template.variables } : {}),
          }
        : null;
      expect(agentRequiredVariables(agent.instruction, resolvedPrompt), agent.slug).toEqual(agent.requiredVariables);
    }
  });

  it('every agent passes the publish-time config checks', () => {
    for (const spec of ARCAAI_UAT_AGENT_SPECS) {
      const parameters = ARCAAI_UAT_AGENTS.find((agent) => agent.id === spec.id)!.parameters;
      const problems = contract.agentConfigProblems(
        {
          task: spec.task,
          contextSchemaId: null,
          contextSchemaVersionNumber: null,
          instruction: spec.instruction,
          parameters,
          inputSchema: null,
          outputSchema: null,
          tools: null,
        },
        { phase: 'publish' },
      ) as Array<{ severity: string }>;
      expect(
        problems.filter((problem) => problem.severity === 'ERROR'),
        spec.slug,
      ).toEqual([]);
      if (parameters !== null)
        expect(jsonSchemaValueProblems(contract.AGENT_PARAMETER_SCHEMAS[spec.task], parameters, 'parameters'), spec.slug).toEqual([]);
      const instructionSchema = contract.AGENT_INSTRUCTION_SCHEMAS[spec.task];
      if (instructionSchema) expect(jsonSchemaValueProblems(instructionSchema, spec.instruction, 'instruction'), spec.slug).toEqual([]);
    }
  });

  it('12 assignments keep their ids: 11 DEPARTMENT by code, 1 TENANT default, each naming a seeded workflow', () => {
    const departmentIdByCode = new Map(ARCAAI_UAT_DEPARTMENTS.map((department) => [department.code, `persisted:${department.code}`]));
    const { rows, changes } = arcaaiUatWorkflowAssignments(departmentIdByCode);

    expect(rows.map((row) => row.id).sort()).toEqual(ARCAAI_UAT_WORKFLOW_ASSIGNMENTS.map((assignment) => assignment.id).sort());
    expect(rows.filter((row) => row.scope === 'DEPARTMENT')).toHaveLength(11);
    const tenantRows = rows.filter((row) => row.scope === 'TENANT');
    expect(tenantRows).toHaveLength(1);
    expect(tenantRows[0]).toMatchObject({ scopeId: null, workflowDefinitionSlug: 'uat-gen-consultation', isDefault: true });

    const slugs = new Set(ARCAAI_UAT_WORKFLOWS.map((workflow) => workflow.slug));
    for (const assignment of ARCAAI_UAT_WORKFLOW_ASSIGNMENTS) {
      expect(assignment.selectorTags, assignment.id).toEqual([]);
      const row = rows.find((candidate) => candidate.id === assignment.id)!;
      expect(row).toMatchObject({
        tenantId: UAT,
        paletteKey: 'core',
        selectorKey: '',
        isDefault: true,
        workflowDefinitionSlug: assignment.workflowDefinitionSlug,
        createdBy: SYSTEM_USER_ID,
        scopeId: assignment.departmentCode === null ? null : `persisted:${assignment.departmentCode}`,
      });
      expect(slugs.has(row.workflowDefinitionSlug)).toBe(true);
    }

    expect(changes).toHaveLength(rows.length);
    expect(new Set(changes.map((change) => change.id)).size).toBe(changes.length);
    for (const [index, change] of changes.entries()) {
      expect(change).toMatchObject({
        tenantId: UAT,
        scope: rows[index]!.scope,
        scopeId: rows[index]!.scopeId,
        paletteKey: 'core',
        changedBy: SYSTEM_USER_ID,
        assignmentVersion: 1,
        beforeSlug: null,
        afterSlug: rows[index]!.workflowDefinitionSlug,
      });
    }
  });

  it('a department the tenant does not hold is a loud failure naming its code', () => {
    expect(() => arcaaiUatWorkflowAssignments(new Map())).toThrow(/department.*BREN/);
  });
});

describe('TASK-1140 lane C — seeding', () => {
  it('writes the 35 agents, their fallback, 11 workflows, 12 assignments and 12 change rows, all as the SYSTEM user', async () => {
    const { client } = makeClient();
    seedPrerequisites(client);

    await seedArcaaiUatAgentsAndWorkflows(client as never);

    const agents = client.agent.rows.filter((row) => row.tenantId === UAT);
    expect(agents).toHaveLength(35);
    for (const agent of ARCAAI_UAT_AGENTS) {
      const row = agents.find((candidate) => candidate.id === agent.id)!;
      expect(row, agent.slug).toMatchObject({
        slug: agent.slug,
        versionNumber: 1,
        status: 'PUBLISHED',
        isActive: true,
        createdBy: SYSTEM_USER_ID,
        modelId: `model:${agent.modelSlug}`,
      });
      expect(row.parameters, agent.slug).toEqual(agent.parameters);
      expect(row.instruction, agent.slug).toEqual(agent.instruction);
      expect(row.compiledConfigChecksum, agent.slug).toMatch(/^sha256:/);
      expect(row.validationReport, agent.slug).toMatchObject({ blocking: false, findings: [] });
      expect(row.compiledConfig.model.slug).toBe(agent.modelSlug);
      // What `AgentService.compile` freezes for a null column: `{}`, never null.
      expect(row.compiledConfig.parameters, agent.slug).toEqual(agent.parameters ?? {});
      const instruction = agent.instruction as { promptTemplateId?: string };
      if (instruction.promptTemplateId) {
        const template = ARCAAI_UAT_PROMPT_TEMPLATES.find((candidate) => candidate.id === instruction.promptTemplateId)!;
        expect(row.compiledConfig.resolvedPrompt).toMatchObject({
          source: 'template',
          promptTemplateId: template.id,
          promptVersionNumber: 1,
          content: template.content,
        });
      } else {
        expect(row.compiledConfig.resolvedPrompt).toBeNull();
      }
    }

    expect(client.agentModelFallback.rows).toHaveLength(1);
    expect(client.agentModelFallback.rows[0]).toMatchObject({
      tenantId: UAT,
      agentId: ARCAAI_UAT_AGENTS.find((agent) => agent.slug === 'uat-realtime-scribe')!.id,
      priority: 0,
      modelId: 'model:whisper-large-en-medical-260726-merged-gguf-q8_0',
      enabled: true,
      createdBy: SYSTEM_USER_ID,
    });

    expect(client.workflowDefinition.rows.map((row) => row.id).sort()).toEqual(ARCAAI_UAT_WORKFLOWS.map((workflow) => workflow.id).sort());
    expect(client.workflowAssignment.rows.map((row) => row.id).sort()).toEqual(
      ARCAAI_UAT_WORKFLOW_ASSIGNMENTS.map((assignment) => assignment.id).sort(),
    );
    for (const assignment of ARCAAI_UAT_WORKFLOW_ASSIGNMENTS) {
      if (assignment.departmentCode === null) continue;
      const department = ARCAAI_UAT_DEPARTMENTS.find((candidate) => candidate.code === assignment.departmentCode)!;
      expect(client.workflowAssignment.rows.find((row) => row.id === assignment.id)!.scopeId).toBe(department.id);
    }
    expect(client.workflowAssignmentChange.rows).toHaveLength(12);
  });

  it('the second run writes nothing new, and a re-seed never reverts an admin edit', async () => {
    const { client, log } = makeClient();
    seedPrerequisites(client);
    await seedArcaaiUatAgentsAndWorkflows(client as never);

    const edited = client.workflowAssignment.rows.find((row) => row.scope === 'TENANT')!;
    edited.workflowDefinitionSlug = 'uat-neph-consultation';
    const agentEdit = client.agent.rows.find((row) => row.slug === 'uat-medical-ner')!;
    agentEdit.name = 'Edited by an admin';

    const names = ['agent', 'agentModelFallback', 'workflowDefinition', 'workflowAssignment', 'workflowAssignmentChange'] as const;
    const before = snapshotOf(client, names);
    const writes = { ...log };

    await seedArcaaiUatAgentsAndWorkflows(client as never);

    expect(log).toEqual(writes);
    expect(snapshotOf(client, names)).toEqual(before);
    expect(edited.workflowDefinitionSlug).toBe('uat-neph-consultation');
    expect(agentEdit.name).toBe('Edited by an admin');
  });

  it('a retired catalogue model does not fail a re-seed whose agents already exist', async () => {
    const { client } = makeClient();
    seedPrerequisites(client);
    await seedArcaaiUatAgentsAndWorkflows(client as never);

    client.aiModel.rows = [];
    await expect(seedArcaaiUatAgentsAndWorkflows(client as never)).resolves.toBeUndefined();
  });

  it.each([
    ['a primary model', 'lms-gemma-4-e2b-it-qat'],
    ['a fallback model', 'whisper-large-en-medical-260726-merged-gguf-q8_0'],
  ])('%s missing from the catalogue fails loudly, naming the slug, and writes nothing', async (_label, slug) => {
    const { client } = makeClient();
    seedPrerequisites(client);
    client.aiModel.rows = client.aiModel.rows.filter((row) => row.slug !== slug);

    await expect(seedArcaaiUatAgentsAndWorkflows(client as never)).rejects.toThrow(slug);
    expect(client.agent.rows).toEqual([]);
    expect(client.workflowDefinition.rows).toEqual([]);
  });

  it('a model of the wrong task fails loudly, naming the slug, and writes nothing', async () => {
    const { client } = makeClient();
    seedPrerequisites(client);
    client.aiModel.rows.find((row) => row.slug === 'medical-ner')!.taskType = 'TRANSCRIPTION';

    await expect(seedArcaaiUatAgentsAndWorkflows(client as never)).rejects.toThrow('medical-ner');
    expect(client.agent.rows).toEqual([]);
  });

  it('a prompt lane B did not approve fails loudly, naming the agent, and writes nothing', async () => {
    const { client } = makeClient();
    seedPrerequisites(client);
    const agent = ARCAAI_UAT_AGENTS.find((candidate) => candidate.slug === 'uat-bren-pre-summary')!;
    client.promptTemplate.rows = client.promptTemplate.rows.filter(
      (row) => row.id !== (agent.instruction as { promptTemplateId: string }).promptTemplateId,
    );

    await expect(seedArcaaiUatAgentsAndWorkflows(client as never)).rejects.toThrow('uat-bren-pre-summary');
    expect(client.agent.rows).toEqual([]);
  });
});

describe('TASK-1140 lane C — phase 26 runs after this phase', () => {
  async function provisioned() {
    const { client, log } = makeClient();
    seedPrerequisites(client);
    await seedSystemReferenceSet(client);
    await seedArcaaiUatAgentsAndWorkflows(client as never);
    const finalizerBefore = client.agent.rows.find((row) => row.tenantId === UAT && row.slug === FINALIZER_SLUG);
    const seeded = snapshotOf(client, ['workflowDefinition', 'workflowAssignment']);
    const uatAgentsBefore = structuredClone(client.agent.rows.filter((row) => row.tenantId === UAT));
    const summary = await provisionTenantReferenceSet(client as never, UAT);
    return { client, log, finalizerBefore, seeded, uatAgentsBefore, summary };
  }

  it('this phase needs no finalizer row; the clone arrives at v1, PUBLISHED and active', async () => {
    const { client, finalizerBefore } = await provisioned();
    expect(finalizerBefore).toBeUndefined();

    const clone = client.agent.rows.find((row) => row.tenantId === UAT && row.slug === FINALIZER_SLUG)!;
    expect(clone).toMatchObject({ versionNumber: 1, status: 'PUBLISHED', isActive: true });
  });

  it('the prompt pin frozen in every blob is exactly what the clone carries', async () => {
    const { client } = await provisioned();
    const clone = client.agent.rows.find((row) => row.tenantId === UAT && row.slug === FINALIZER_SLUG)!;
    // TASK-1182 P-10 — `agentPromptPins` also reports each binding's mode; this test is about WHICH pin, so it compares the pin alone.
    const pins = (agentPromptPins(clone.instruction, null) as Array<{ templateId: string; versionNumber: number }>).map(
      ({ templateId, versionNumber }) => ({
        templateId,
        versionNumber,
      }),
    );
    expect(pins).toEqual([{ templateId: cloneId(UAT, 'prompt-template', SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID), versionNumber: 1 }]);
    expect(client.promptTemplate.rows.find((row) => row.id === pins[0]!.templateId)).toMatchObject({ tenantId: UAT, approvedVersionNumber: 1 });

    for (const key of Object.keys(ARCAAI_UAT_GENERATED)) {
      const refs = (ARCAAI_UAT_GENERATED[key]!.compiledConfig as Row).policyBindings.promptTemplateRefs as Array<Row>;
      expect(
        refs.filter((ref) => ref.nodeId === 'n_finalize').map(({ templateId, versionNumber }) => ({ templateId, versionNumber })),
        key,
      ).toEqual(pins);
    }
  });

  it('copies the reference set around the tenant: every platform agent, and nothing over what this phase wrote', async () => {
    const { client, seeded, uatAgentsBefore, summary } = await provisioned();

    const expectedClones = PLATFORM_AGENT_SPECS.filter((spec) => !PLATFORM_HIDDEN_AGENT_SLUGS.includes(spec.slug));
    expect(summary.agents).toBe(expectedClones.length);
    for (const spec of expectedClones) {
      expect(
        client.agent.rows.some((row) => row.tenantId === UAT && row.slug === spec.slug && row.id === cloneId(UAT, 'agent', spec.id)),
        spec.slug,
      ).toBe(true);
    }
    expect(summary.agentAssignments).toBe(PLATFORM_AGENT_ASSIGNMENTS.length);
    expect(summary.promptTemplates).toBe(1);
    expect(summary.contextSchemas).toBe(1);

    for (const before of uatAgentsBefore) expect(client.agent.rows.find((row) => row.id === before.id)).toEqual(before);
    for (const before of seeded.workflowDefinition!) expect(client.workflowDefinition.rows.find((row) => row.id === before.id)).toEqual(before);
  });

  it('no assignment collides: the tenant keeps its TENANT default and phase 26 adds none beside it', async () => {
    const { client, seeded, summary } = await provisioned();

    expect(summary.workflowDefinitions).toBe(2);
    expect(summary.workflowAssignments).toBe(0);
    expect(client.workflowAssignment.rows.filter((row) => row.tenantId === UAT)).toEqual(
      seeded.workflowAssignment!.filter((row) => row.tenantId === UAT),
    );
    const tenantRows = client.workflowAssignment.rows.filter((row) => row.tenantId === UAT && row.scope === 'TENANT');
    expect(tenantRows.map((row) => [row.workflowDefinitionSlug, row.isDefault])).toEqual([['uat-gen-consultation', true]]);
  });

  it('a second provisioning adds nothing', async () => {
    const { client } = await provisioned();
    const again = await provisionTenantReferenceSet(client as never, UAT);
    expect(again).toMatchObject({ contextSchemas: 0, promptTemplates: 0, agents: 0, workflowDefinitions: 0, workflowAssignments: 0 });
  });
});
