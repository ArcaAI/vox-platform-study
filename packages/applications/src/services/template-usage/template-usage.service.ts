import { Injectable, NotFoundException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import {
  AgentRepository,
  DepartmentRepository,
  DocumentTemplateRepository,
  PromptTemplateRepository,
  WorkflowDefinitionRepository,
} from '@arcaai/domains';
import { boundTemplateRefs } from '@arcaai/workflow-contract';
import type {
  DocumentTemplateUsageResponse,
  PromptTemplateWhereUsedResponse,
  TemplateUsageAgentResponse,
  TemplateUsageDepartmentResponse,
  TemplateUsageWorkflowResponse,
} from './dto';

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Does `value` carry `key: <one of matches>` ANYWHERE — a node config, a `core.action` delegate, a
 * policy nested in an array? A binding's depth is the graph author's business, so the walk does not
 * assume one (the same reason `publish-pins` scans for the key instead of listing node types).
 */
function carriesKey(value: unknown, key: string, matches: (candidate: unknown) => boolean): boolean {
  if (Array.isArray(value)) return value.some((item) => carriesKey(item, key, matches));
  const record = asRecord(value);
  if (!record) return false;
  for (const [name, child] of Object.entries(record)) {
    if (name === key && matches(child)) return true;
    if (carriesKey(child, key, matches)) return true;
  }
  return false;
}

/** Distinct lineages (slug) in a list of version rows — what `count` measures. */
function lineageCount(rows: readonly { slug: string }[]): number {
  return new Set(rows.map((row) => row.slug)).size;
}

const DEPARTMENT_SLOTS = [
  ['preSummary', 'preSummaryPromptId'],
  ['newPatient', 'newPatientPromptId'],
  ['revisit', 'revisitPromptId'],
  ['dnaWritingStyle', 'dnaWritingStylePromptId'],
] as const;

/**
 * TASK-1081 — "where is this template used", for prompt templates and document templates.
 *
 * Shown BEFORE a destructive action (delete, deprecate): the consequence of removing a template is
 * the set of agents, workflows and departments that still point at it. Mirrors
 * {@link AgentUsageService} (TASK-1036 OD-21): read-only, repository-only, tenant-scoped.
 *
 * Tenancy: the template is resolved first; one the caller's tenant does not own is a 404
 * (404-over-403) and NOTHING is read for it. Every relation is then read in the TEMPLATE's tenant —
 * which equals the caller's, except for a platform admin acting outside any tenant, who is looking
 * at that template's own tenant by definition.
 *
 * Cost: one query per relation (agents, workflows, departments), never one per template or per
 * row. Agents and workflows bind templates inside JSON columns, so those two rows sets are walked in
 * memory — bounded by what one tenant authored.
 */
@Injectable()
export class TemplateUsageService {
  constructor(
    private readonly promptTemplateRepository: PromptTemplateRepository,
    private readonly documentTemplateRepository: DocumentTemplateRepository,
    private readonly agentRepository: AgentRepository,
    private readonly workflowDefinitionRepository: WorkflowDefinitionRepository,
    private readonly departmentRepository: DepartmentRepository,
    private readonly cls: ClsService,
  ) {}

  async promptTemplateUsage(id: string): Promise<PromptTemplateWhereUsedResponse> {
    const template = this.visibleOrThrow(await this.promptTemplateRepository.findByIdOrNull(id), id, 'Prompt template');
    const tenantId = template.tenantId;

    const [agentRows, workflowRows, departmentRows] = await Promise.all([
      this.agentRepository.findInstructionRowsForTenant(tenantId),
      this.workflowDefinitionRepository.findGraphRowsForTenant(tenantId),
      this.departmentRepository.findReferencingPromptTemplate(tenantId, id, template.departmentId ?? null),
    ]);

    const agents: TemplateUsageAgentResponse[] = agentRows
      .filter((row) => boundTemplateRefs(row.instruction).some((ref) => ref.templateId === id))
      .map((row) => ({ slug: row.slug, versionNumber: row.versionNumber, status: row.status }));

    const workflows: TemplateUsageWorkflowResponse[] = workflowRows
      .filter((row) => carriesKey(row.graph, 'promptTemplateId', (value) => value === id))
      .map((row) => ({ id: row.id, slug: row.slug, versionNumber: row.versionNumber }));

    const departments: TemplateUsageDepartmentResponse[] = departmentRows.map((department) => {
      const slots: string[] = DEPARTMENT_SLOTS.filter(([, column]) => department[column] === id).map(([slot]) => slot);
      if (template.departmentId && department.id === template.departmentId) slots.push('default');
      return { id: department.id, name: department.name ?? department.code ?? department.id, slots };
    });

    return { count: lineageCount(agents) + lineageCount(workflows) + departments.length, agents, workflows, departments };
  }

  async documentTemplateUsage(id: string): Promise<DocumentTemplateUsageResponse> {
    const template = this.visibleOrThrow(await this.documentTemplateRepository.findByIdOrNull(id), id, 'Document template');
    const tenantId = template.tenantId;
    const slug = template.slug;

    const [agentRows, workflowRows] = await Promise.all([
      this.agentRepository.findInstructionRowsForTenant(tenantId),
      this.workflowDefinitionRepository.findGraphRowsForTenant(tenantId),
    ]);

    const agents: TemplateUsageAgentResponse[] = agentRows
      .filter((row) => asRecord(asRecord(row.instruction)?.documentTemplate)?.slug === slug)
      .map((row) => ({ slug: row.slug, versionNumber: row.versionNumber, status: row.status }));

    const workflows: TemplateUsageWorkflowResponse[] = workflowRows
      .filter(
        (row) =>
          carriesKey(row.graph, 'documentTemplateId', (value) => value === id) ||
          carriesKey(row.graph, 'documentTemplateSlug', (value) => value === slug),
      )
      .map((row) => ({ id: row.id, slug: row.slug, versionNumber: row.versionNumber }));

    const isTenantDefault = template.isDefault === true;
    return { count: lineageCount(agents) + lineageCount(workflows) + (isTenantDefault ? 1 : 0), isTenantDefault, agents, workflows };
  }

  /**
   * Unknown template and another tenant's template are the same 404, raised before any relation
   * is read. With no caller tenant (a platform admin outside any tenant) the template's own
   * tenant is the scope.
   */
  private visibleOrThrow<T extends { tenantId: string }>(template: T | null, id: string, label: string): T {
    const callerTenant = this.cls.get<string | undefined>('tenantId');
    if (!template || (callerTenant && template.tenantId !== callerTenant)) throw new NotFoundException(`${label} ${id} not found`);
    return template;
  }
}
