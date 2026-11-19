/**
 * TASK-1182 B4 (OD-6) — READ-ONLY report: prompt bindings that look like "was latest".
 *
 * Every prompt binding written before Phase B carries a version number and no mode, so it is
 * `pinned` (owner decision OD-6, 2026-11-17): a pin stamped at bind time cannot be told apart from
 * one an admin chose, and nothing may move without an admin choosing it. This report lists the
 * bindings of ACTIVE published agent versions whose pin equals the template's CURRENT approved
 * version: the likely "it was the latest when I bound it" ones. An admin decides which to switch to
 * `latest-approved` (a new agent version through the admin API). This script WRITES NOTHING.
 *
 * Phase C (C9) adds the operator's reconcile check: references the version cascade SHOULD have moved
 * and did not (a lost enqueue, a failed or held move): `latest-approved` bindings behind their
 * template's approved version, and `follow-active` workflow nodes behind their agent's active version.
 *
 * Usage (dry run is the only mode):
 *   pnpm --filter @arcaai/workflow-contract build
 *   cd packages/database && NODE_ENV=development pnpm exec tsx scripts/task-1182-prompt-policy-report.ts [--tenant <tenantId>]
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped workspace dist import, as in regen-workflow-seeds.ts
import * as contract from '../../workflow-contract/dist/index.mjs';

interface AgentRow {
  tenantId: string;
  slug: string;
  versionNumber: number;
  instruction: unknown;
}

interface TemplateFacts {
  approvedVersionNumber: number | null;
  name: string;
}

export interface PromptPolicyCandidate {
  tenantId: string;
  slug: string;
  versionNumber: number;
  path: string;
  templateId: string;
  templateName: string;
  pinned: number;
  approved: number;
}

interface BoundRef {
  path: string;
  templateId: string;
  versionNumber: number | null;
  fragmentIndex: number | null;
}

/** The raw binding a ref points at: the instruction itself, or `fragments[i]`. */
function bindingOf(instruction: unknown, ref: BoundRef): unknown {
  if (ref.fragmentIndex === null) return instruction;
  const fragments = (instruction as { fragments?: unknown[] }).fragments;
  return Array.isArray(fragments) ? fragments[ref.fragmentIndex] : undefined;
}

/** PURE — the candidates among `agents`: a legacy binding (number, no declared mode) pinned to the current approved version. */
export function planPromptPolicyReport(agents: readonly AgentRow[], templates: ReadonlyMap<string, TemplateFacts>): PromptPolicyCandidate[] {
  const out: PromptPolicyCandidate[] = [];
  for (const agent of agents) {
    for (const ref of contract.boundTemplateRefs(agent.instruction) as BoundRef[]) {
      if (ref.versionNumber === null) continue;
      if (contract.declaredPromptVersionPolicy(bindingOf(agent.instruction, ref)) !== null) continue;
      const template = templates.get(ref.templateId);
      if (!template || template.approvedVersionNumber !== ref.versionNumber) continue;
      out.push({
        tenantId: agent.tenantId,
        slug: agent.slug,
        versionNumber: agent.versionNumber,
        path: ref.path,
        templateId: ref.templateId,
        templateName: template.name,
        pinned: ref.versionNumber,
        approved: template.approvedVersionNumber,
      });
    }
  }
  return out;
}

interface CompiledAgentRef {
  nodeId: string;
  slug: string;
  versionNumber: number;
  policy: 'pinned' | 'follow-active';
}

export type StalePromptMove = PromptPolicyCandidate;

/** PURE (C9) — `latest-approved` bindings of active agent versions that are behind their template's approved version. */
export function planStalePromptMoves(agents: readonly AgentRow[], templates: ReadonlyMap<string, TemplateFacts>): StalePromptMove[] {
  const out: StalePromptMove[] = [];
  for (const agent of agents) {
    for (const ref of contract.boundTemplateRefs(agent.instruction) as Array<BoundRef & { policy: string }>) {
      if (ref.policy !== 'latest-approved' || ref.versionNumber === null) continue;
      const template = templates.get(ref.templateId);
      if (!template || template.approvedVersionNumber === null || template.approvedVersionNumber === ref.versionNumber) continue;
      out.push({
        tenantId: agent.tenantId,
        slug: agent.slug,
        versionNumber: agent.versionNumber,
        path: ref.path,
        templateId: ref.templateId,
        templateName: template.name,
        pinned: ref.versionNumber,
        approved: template.approvedVersionNumber,
      });
    }
  }
  return out;
}

export interface WorkflowRow {
  tenantId: string;
  slug: string;
  versionNumber: number;
  graph: unknown;
  compiledConfig: unknown;
}

export interface StaleFollowMove {
  tenantId: string;
  slug: string;
  versionNumber: number;
  nodeId: string;
  agentSlug: string;
  pinned: number;
  active: number;
}

/** PURE (C9) — `follow-active` nodes of active workflow versions behind the agent version active in THEIR tenant (`tenantId/slug` keys). */
export function planStaleFollowMoves(workflows: readonly WorkflowRow[], activeAgents: ReadonlyMap<string, number>): StaleFollowMove[] {
  const out: StaleFollowMove[] = [];
  for (const workflow of workflows) {
    for (const ref of contract.compiledAgentRefFacts(workflow.compiledConfig, workflow.graph) as CompiledAgentRef[]) {
      const active = activeAgents.get(`${workflow.tenantId}/${ref.slug}`);
      if (ref.policy !== 'follow-active' || active === undefined || active === ref.versionNumber) continue;
      out.push({
        tenantId: workflow.tenantId,
        slug: workflow.slug,
        versionNumber: workflow.versionNumber,
        nodeId: ref.nodeId,
        agentSlug: ref.slug,
        pinned: ref.versionNumber,
        active,
      });
    }
  }
  return out;
}

function parseTenant(argv: string[]): string | null {
  const at = argv.indexOf('--tenant');
  return at >= 0 && typeof argv[at + 1] === 'string' ? argv[at + 1] : null;
}

async function main(): Promise<void> {
  const tenantId = parseTenant(process.argv.slice(2));
  const { getPlatformAdminPrismaClient_Unscoped } = await import('../src/client');
  const prisma = getPlatformAdminPrismaClient_Unscoped();
  console.log('===== TASK-1182 OD-6 — prompt bindings that look like "was latest" (read-only) =====');
  console.log(`tenant : ${tenantId ?? 'ALL'}`);

  const agents = await prisma.agent.findMany({
    where: { status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED', ...(tenantId ? { tenantId } : {}) },
    select: { tenantId: true, slug: true, versionNumber: true, instruction: true },
    orderBy: [{ tenantId: 'asc' }, { slug: 'asc' }],
  });
  const ids = new Set<string>();
  for (const agent of agents) for (const ref of contract.boundTemplateRefs(agent.instruction) as BoundRef[]) ids.add(ref.templateId);
  const rows = await prisma.promptTemplate.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true, approvedVersionNumber: true },
  });
  const templates = new Map(rows.map((row) => [row.id, { approvedVersionNumber: row.approvedVersionNumber, name: row.name }]));

  const candidates = planPromptPolicyReport(agents, templates);
  for (const row of candidates) {
    console.log(
      `  ${row.tenantId}  ${row.slug} v${row.versionNumber}  ${row.path}  "${row.templateName}" (${row.templateId}) pinned v${row.pinned} = approved v${row.approved}`,
    );
  }
  console.log(
    `candidates: ${candidates.length} binding(s) in ${new Set(candidates.map((row) => `${row.tenantId}/${row.slug}`)).size} agent(s); nothing was written`,
  );

  console.log('===== TASK-1182 Phase C — stale moves the version cascade should have made (read-only) =====');
  const stalePrompts = planStalePromptMoves(agents, templates);
  for (const row of stalePrompts) {
    console.log(
      `  agent     ${row.tenantId}  ${row.slug} v${row.versionNumber}  ${row.path}  "${row.templateName}" latest-approved at v${row.pinned} < approved v${row.approved}`,
    );
  }
  const workflows = await prisma.workflowDefinition.findMany({
    where: { status: 'PUBLISHED', isActive: true, resourceStatus: 'ENABLED', ...(tenantId ? { tenantId } : {}) },
    select: { tenantId: true, slug: true, versionNumber: true, graph: true, compiledConfig: true },
    orderBy: [{ tenantId: 'asc' }, { slug: 'asc' }],
  });
  const activeAgents = new Map(agents.map((agent) => [`${agent.tenantId}/${agent.slug}`, agent.versionNumber]));
  const staleFollows = planStaleFollowMoves(workflows, activeAgents);
  for (const row of staleFollows) {
    console.log(
      `  workflow  ${row.tenantId}  ${row.slug} v${row.versionNumber}  node ${row.nodeId}  ${row.agentSlug} follow-active at v${row.pinned} != active v${row.active}`,
    );
  }
  console.log(`stale: ${stalePrompts.length} agent binding(s), ${staleFollows.length} workflow node(s); nothing was written`);
}

const invokedDirectly = typeof process.argv[1] === 'string' && /task-1182-prompt-policy-report/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error('TASK-1182 PROMPT POLICY REPORT FAILED:', error);
    process.exitCode = 1;
  });
}
