/**
 * TASK-1181 Step B — republish the active agents so their prompt fragments pin the v2 English-only wording.
 *
 * WHY
 * ---
 * The template migration (Step A + the clone migration) gave the General Medicine summary and the output
 * language policy a v2 everywhere it was safe. A PUBLISHED agent is immutable and every active agent pins
 * `promptVersionNumber: 1` on its fragments, so nothing serves v2 until each agent is republished. Pins are
 * set explicitly: `stampPromptPins` only fills an ABSENT pin.
 *
 * WHAT IT DOES (per active PUBLISHED agent with `instruction.fragments`)
 * ---------------------------------------------------------------------
 *   - A fragment is re-pinned to its template's APPROVED version when that approved version holds the new
 *     wording byte for byte (`servesNewText`). Anything else — a tenant-edited template (the BCMCH policy
 *     track), an unrelated fragment — is left as it is.
 *   - OD-7 (owner, 2026-11-14): in ArcaAI, a fragment bound to the SYSTEM policy row is repointed to ArcaAI's
 *     own policy row (`REPOINTS`). Same text; it removes the SYSTEM read.
 *   - Tenant agents (Global included) go through the admin API, three calls each:
 *       POST admin/agents/:id/versions → PATCH admin/agents/:draft (If-Match, explicit pins) → POST :draft/publish
 *   - SYSTEM agents are never written directly (`assertManagesAgentsIn` refuses SYSTEM). They follow Global:
 *     POST admin/agents/promote-to-system, which re-binds Global's templates to their SYSTEM copies at the
 *     copies' approved version and publishes + activates the new SYSTEM version.
 *
 * SAFETY
 * ------
 *   - DRY RUN IS THE DEFAULT. The plan comes from DB reads; nothing is written without `--apply`.
 *   - `--apply` needs HOPE_API_URL (gateway base, ending in /api/v1) and HOPE_ADMIN_TOKEN (a super-admin JWT
 *     the owner exports). The token is never printed.
 *   - Before each write the agent is re-read through the API; a changed agent is skipped. The new draft's
 *     instruction is re-planned and must produce the same changes, or the draft is left unpublished.
 *   - A refused publish is reported with its findings and the draft is left as a DRAFT; the run goes on.
 *   - Rollback per tenant agent: `POST admin/agents/<previous id>/activate` (printed at the end).
 *
 * USAGE (from packages/database)
 * ------------------------------
 *   ... tsx scripts/task-1181-republish-agents.ts [--tenant <tenantId>]            # dry run
 *   HOPE_API_URL=… HOPE_ADMIN_TOKEN=… tsx scripts/task-1181-republish-agents.ts --apply
 *
 * PHASE 2 (2026-11-16): every ACTIVE workflow whose frozen `core.agent` pins are behind the active agent version is
 * republished (draft, explicit pins moved, publish + activate), or the realtime lane refuses it (AGENT_VERSION_DRIFT).
 *
 * Exit codes: 0 success (or nothing to do) · 1 runtime error / an agent failed · 2 bad invocation.
 */
import { SEED_CUSTOMER_TENANT_IDS, SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, SYSTEM_TENANT_ID } from '../src/prisma/db_main/seed/00-constants';
import { ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID } from '../src/prisma/db_main/seed/07b-arcaai-clinical-templates';
import { MIGRATION_TARGETS } from './task-1181-english-only-prompt-migration';

export interface TemplateState {
  tenantId: string;
  /** null when the template is not APPROVED (nothing to pin to). */
  approvedVersionNumber: number | null;
  /** The approved version's content is one of the TASK-1181 new texts, byte for byte. */
  servesNewText: boolean;
}

export interface FragmentChange {
  key: string;
  from: { templateId: string; version: number | null };
  to: { templateId: string; version: number };
  repointed: boolean;
}

export const REPOINTS = [
  {
    tenantId: SEED_CUSTOMER_TENANT_IDS.ARCAAI,
    fromTemplateId: SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
    toTemplateId: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
  },
];

const NEW_TEXTS = new Set(MIGRATION_TARGETS.map((target) => target.newText));

export function servesNewText(content: string): boolean {
  return NEW_TEXTS.has(content);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Pure: the fragments with TASK-1181 pins applied, and what changed. Never mutates its input. */
export function planFragments(
  tenantId: string,
  fragments: unknown[],
  templates: ReadonlyMap<string, TemplateState>,
): { fragments: unknown[]; changes: FragmentChange[] } {
  const changes: FragmentChange[] = [];
  const out = fragments.map((fragment) => {
    const entry = asRecord(fragment);
    const boundId = entry?.promptTemplateId;
    if (!entry || typeof boundId !== 'string') return fragment;
    const pin = typeof entry.promptVersionNumber === 'number' ? entry.promptVersionNumber : null;

    const repoint = REPOINTS.find((r) => r.tenantId === tenantId && r.fromTemplateId === boundId);
    const repointTarget = repoint ? templates.get(repoint.toTemplateId) : undefined;
    const useRepoint = repoint !== undefined && repointTarget?.servesNewText === true && repointTarget.approvedVersionNumber !== null;
    const templateId = useRepoint ? repoint.toTemplateId : boundId;
    const template = templates.get(templateId);
    if (!template?.servesNewText || template.approvedVersionNumber === null) return fragment;
    if (!useRepoint && pin === template.approvedVersionNumber) return fragment;

    changes.push({
      key: String(entry.key ?? '?'),
      from: { templateId: boundId, version: pin },
      to: { templateId, version: template.approvedVersionNumber },
      repointed: useRepoint,
    });
    return { ...entry, promptTemplateId: templateId, promptVersionNumber: template.approvedVersionNumber };
  });
  return { fragments: out, changes };
}

export type AgentPlan =
  | { action: 'none'; changes: FragmentChange[] }
  | { action: 'republish' | 'promote'; changes: FragmentChange[]; instruction: Record<string, unknown> };

/** Pure: what to do with one active agent. SYSTEM agents are promoted from Global, never written directly. */
export function planAgent(agent: { tenantId: string; instruction: unknown }, templates: ReadonlyMap<string, TemplateState>): AgentPlan {
  const instruction = asRecord(agent.instruction);
  if (!instruction || !Array.isArray(instruction.fragments)) return { action: 'none', changes: [] };
  const { fragments, changes } = planFragments(agent.tenantId, instruction.fragments, templates);
  if (changes.length === 0) return { action: 'none', changes };
  return { action: agent.tenantId === SYSTEM_TENANT_ID ? 'promote' : 'republish', changes, instruction: { ...instruction, fragments } };
}

// ------------------------------------------------------------------ workflows pinned to a republished agent

/**
 * A workflow publish FREEZES every `core.agent` pin into `compiledConfig` (an unpinned node takes the agent's
 * active version at that moment), and the realtime lane refuses a pin that is not the active version
 * (`AGENT_VERSION_DRIFT`). Republishing an agent therefore stops every live summary that runs it until the
 * workflow is republished too. Found on dev 2026-11-16: 358 flushes failed with `generation_failed`.
 */
export interface StalePin {
  slug: string;
  from: number;
  to: number;
}

export type WorkflowPlan =
  | { action: 'none'; stale: StalePin[] }
  | { action: 'manual'; stale: StalePin[] }
  | { action: 'repin'; stale: StalePin[]; graphChanged: boolean; graph: Record<string, unknown> };

/** Every `agentRef` object anywhere in a compiled artifact or graph. */
function agentRefs(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    for (const item of value) agentRefs(item, out);
    return out;
  }
  const record = asRecord(value);
  if (!record) return out;
  for (const [key, child] of Object.entries(record)) {
    const ref = key === 'agentRef' ? asRecord(child) : null;
    if (ref && typeof ref.slug === 'string') out.push(ref);
    else agentRefs(child, out);
  }
  return out;
}

/**
 * Pure: which frozen pins in one ACTIVE published workflow are behind the agent's active version in the
 * same tenant. `activeVersions` maps slug to that tenant's active published version. Explicit authored pins
 * on a stale slug move to the active version; an unpinned authored node is left as is (publish re-freezes it).
 */
export function planWorkflow(
  workflow: { tenantId: string; graph: unknown; compiledConfig: unknown },
  activeVersions: ReadonlyMap<string, number>,
): WorkflowPlan {
  const stale: StalePin[] = [];
  for (const ref of agentRefs(workflow.compiledConfig)) {
    const active = activeVersions.get(ref.slug as string);
    const pin = ref.versionNumber;
    if (active === undefined || typeof pin !== 'number' || pin === active) continue;
    if (!stale.some((s) => s.slug === ref.slug && s.from === pin)) stale.push({ slug: ref.slug as string, from: pin, to: active });
  }
  if (stale.length === 0) return { action: 'none', stale };
  if (workflow.tenantId === SYSTEM_TENANT_ID) return { action: 'manual', stale };

  const graph = structuredClone(asRecord(workflow.graph) ?? {});
  let graphChanged = false;
  for (const ref of agentRefs(graph)) {
    const hit = stale.find((s) => s.slug === ref.slug);
    if (hit && typeof ref.versionNumber === 'number' && ref.versionNumber !== hit.to) {
      ref.versionNumber = hit.to;
      graphChanged = true;
    }
  }
  return { action: 'repin', stale, graphChanged, graph };
}

interface Options {
  apply: boolean;
  tenantId: string | null;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { apply: false, tenantId: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--tenant') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--tenant requires a tenant id');
      opts.tenantId = value;
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function readApiEnv(env: Record<string, string | undefined>): { baseUrl: string; token: string } {
  const baseUrl = env.HOPE_API_URL?.trim();
  if (!baseUrl) throw new Error('--apply needs HOPE_API_URL (the gateway base, ending in /api/v1)');
  const token = env.HOPE_ADMIN_TOKEN?.trim();
  if (!token) throw new Error('--apply needs HOPE_ADMIN_TOKEN (a super-admin JWT; it is never printed)');
  return { baseUrl: baseUrl.replace(/\/+$/, ''), token };
}

// ---------------------------------------------------------------------------------------------- runtime

interface LiveAgent {
  id: string;
  tenantId: string;
  slug: string;
  versionNumber: number;
  instruction: unknown;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  }
}

type Api = { baseUrl: string; token: string };

async function call(
  api: Api,
  method: string,
  path: string,
  opts: { tenantId?: string; body?: unknown; ifMatch?: number } = {},
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${api.token}`, Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.tenantId) headers['X-Tenant-Id'] = opts.tenantId;
  if (opts.ifMatch !== undefined) headers['If-Match'] = `"${opts.ifMatch}"`;
  const res = await fetch(`${api.baseUrl}${path}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text.slice(0, 500);
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return (asRecord(json) ?? {}) as Record<string, unknown>;
}

function describe(change: FragmentChange): string {
  const from = `${change.from.templateId} v${change.from.version ?? '-'}`;
  const to = change.repointed ? `${change.to.templateId} v${change.to.version} (OD-7 repoint)` : `v${change.to.version}`;
  return `${change.key}: ${from} -> ${to}`;
}

async function republish(api: Api, agent: LiveAgent, plan: AgentPlan, templates: ReadonlyMap<string, TemplateState>): Promise<string> {
  const live = await call(api, 'GET', `/admin/agents/${agent.id}`, { tenantId: agent.tenantId });
  if (live.status !== 'PUBLISHED' || live.isActive !== true || live.versionNumber !== agent.versionNumber) {
    throw new Error(
      `agent changed since the plan (status ${String(live.status)}, active ${String(live.isActive)}, v${String(live.versionNumber)}); skipped`,
    );
  }
  const draft = await call(api, 'POST', `/admin/agents/${agent.id}/versions`, { tenantId: agent.tenantId, body: {} });
  const draftId = String(draft.id);
  const replan = planAgent({ tenantId: agent.tenantId, instruction: draft.instruction }, templates);
  if (replan.action !== 'republish' || JSON.stringify(replan.changes) !== JSON.stringify(plan.changes)) {
    throw new Error(`draft ${draftId} does not re-plan to the same changes; left as DRAFT`);
  }
  await call(api, 'PATCH', `/admin/agents/${draftId}`, {
    tenantId: agent.tenantId,
    ifMatch: Number(draft.version),
    body: { instruction: replan.instruction },
  });
  try {
    const published = await call(api, 'POST', `/admin/agents/${draftId}/publish`, { tenantId: agent.tenantId, body: { activate: true } });
    return `${draftId} v${String(published.versionNumber)}`;
  } catch (err) {
    throw new Error(`publish refused for draft ${draftId} (left as DRAFT): ${(err as Error).message}`);
  }
}

async function main() {
  let opts: Options;
  let api: Api | null = null;
  try {
    opts = parseArgs(process.argv.slice(2));
    if (opts.apply) api = readApiEnv(process.env);
  } catch (err) {
    console.error((err as Error).message);
    console.error('usage: task-1181-republish-agents.ts [--tenant <tenantId>] [--apply]');
    process.exit(2);
  }
  // eslint-disable-next-line no-restricted-imports -- scripts/** allow-list: maintenance task must see every tenant's agents
  const { getPlatformAdminPrismaClient_Unscoped } = await import('../src/client');
  const prisma = getPlatformAdminPrismaClient_Unscoped();

  console.log('===== TASK-1181 Step B — republish active agents onto the v2 English-only wording =====');
  console.log(`mode   : ${opts.apply ? 'APPLY (admin API)' : 'DRY RUN (default — no writes)'}`);
  console.log(`tenant : ${opts.tenantId ?? 'ALL'}`);

  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true } });
  const tenantName = new Map(tenants.map((t) => [t.id, t.name] as const));
  const agents: LiveAgent[] = await prisma.agent.findMany({
    where: { isActive: true, status: 'PUBLISHED', ...(opts.tenantId ? { tenantId: opts.tenantId } : {}) },
    orderBy: [{ tenantId: 'asc' }, { slug: 'asc' }],
    select: { id: true, tenantId: true, slug: true, versionNumber: true, instruction: true },
  });

  // Every template a fragment names, plus the repoint targets — one read, then one read of their approved versions.
  const templateIds = new Set<string>(REPOINTS.map((r) => r.toTemplateId));
  for (const agent of agents) {
    const fragments = asRecord(agent.instruction)?.fragments;
    if (!Array.isArray(fragments)) continue;
    for (const fragment of fragments) {
      const id = asRecord(fragment)?.promptTemplateId;
      if (typeof id === 'string') templateIds.add(id);
    }
  }
  const rows = await prisma.promptTemplate.findMany({
    where: { id: { in: [...templateIds] } },
    select: { id: true, tenantId: true, status: true, approvedVersionNumber: true },
  });
  const approved = rows.filter((r) => r.status === 'APPROVED' && r.approvedVersionNumber !== null);
  const versions = approved.length
    ? await prisma.promptVersion.findMany({
        where: { OR: approved.map((r) => ({ promptTemplateId: r.id, versionNumber: r.approvedVersionNumber as number })) },
        select: { promptTemplateId: true, content: true },
      })
    : [];
  const approvedContent = new Map(versions.map((v) => [v.promptTemplateId, v.content] as const));
  const templates = new Map<string, TemplateState>(
    rows.map((r) => {
      const isApproved = r.status === 'APPROVED' && r.approvedVersionNumber !== null;
      const content = approvedContent.get(r.id);
      return [
        r.id,
        {
          tenantId: r.tenantId,
          approvedVersionNumber: isApproved ? r.approvedVersionNumber : null,
          servesNewText: isApproved && content !== undefined && servesNewText(content),
        },
      ];
    }),
  );

  const planned = agents.map((agent) => ({ agent, plan: planAgent(agent, templates) }));
  const counts = { republish: 0, promote: 0, none: 0 };
  let lastTenant = '';
  for (const { agent, plan } of planned) {
    counts[plan.action] += 1;
    if (plan.action === 'none') continue;
    if (agent.tenantId !== lastTenant) {
      console.log(`\n----- ${tenantName.get(agent.tenantId) ?? '?'} (${agent.tenantId}) -----`);
      lastTenant = agent.tenantId;
    }
    const label = plan.action === 'promote' ? 'PROMOTE  ' : 'REPUBLISH';
    console.log(`  [${label}] ${agent.slug} v${agent.versionNumber} (${agent.id})`);
    for (const change of plan.changes) console.log(`               ${describe(change)}`);
  }
  console.log(`\nsummary: ${counts.republish} to republish, ${counts.promote} to promote into SYSTEM, ${counts.none} active agent(s) unchanged`);
  // No $disconnect here: the client is a process singleton and the workflow phase reads through it later.
  // An ended pg pool is not reopened, so disconnecting here made phase 2 fail with a connection timeout.

  if (!api) {
    await repinWorkflows(null, opts, tenantName);
    console.log('DRY RUN — nothing was written. Re-run with --apply (HOPE_API_URL + HOPE_ADMIN_TOKEN) to republish.');
    return;
  }

  let failed = 0;
  const rollback: string[] = [];
  const globalFailed = new Set<string>();
  for (const { agent, plan } of planned) {
    if (plan.action !== 'republish') continue;
    const who = `${tenantName.get(agent.tenantId) ?? agent.tenantId} ${agent.slug}`;
    try {
      const result = await republish(api, agent, plan, templates);
      console.log(`PUBLISHED  ${who}: ${result}`);
      rollback.push(`POST /admin/agents/${agent.id}/activate   (X-Tenant-Id ${agent.tenantId}, ${who})`);
    } catch (err) {
      failed += 1;
      if (agent.tenantId === '50000000-0000-0000-0000-000000000000') globalFailed.add(agent.slug);
      console.error(`FAILED     ${who}: ${(err as Error).message}`);
    }
  }
  for (const { agent, plan } of planned) {
    if (plan.action !== 'promote') continue;
    if (globalFailed.has(agent.slug)) {
      failed += 1;
      console.error(`SKIPPED    SYSTEM ${agent.slug}: its Global source failed above`);
      continue;
    }
    try {
      const out = await call(api, 'POST', '/admin/agents/promote-to-system', {
        body: { sourceSlug: agent.slug, changeReason: 'TASK-1181 Step B: English-only wording (v2 pins)' },
      });
      console.log(`PROMOTED   SYSTEM ${agent.slug}: ${String(out.agentId)} v${String(out.versionNumber)} (previous ${agent.id})`);
    } catch (err) {
      failed += 1;
      console.error(`FAILED     SYSTEM ${agent.slug}: ${(err as Error).message}`);
    }
  }
  if (rollback.length) {
    console.log('\nrollback (tenant agents; one call each):');
    for (const line of rollback) console.log(`  ${line}`);
  }
  failed += await repinWorkflows(api, opts, tenantName);
  if (failed > 0) process.exit(1);
}

interface LiveWorkflow {
  id: string;
  tenantId: string;
  slug: string;
  versionNumber: number;
  graph: unknown;
  compiledConfig: unknown;
}

/**
 * Phase 2: republish every ACTIVE workflow whose frozen agent pins are behind the active agent version.
 * Reads the DB AFTER the agent phase so pins moved in this same run are seen. Returns the failure count.
 */
async function repinWorkflows(api: Api | null, opts: Options, tenantName: ReadonlyMap<string, string>): Promise<number> {
  // eslint-disable-next-line no-restricted-imports -- scripts/** allow-list: maintenance task must see every tenant's workflows
  const { getPlatformAdminPrismaClient_Unscoped } = await import('../src/client');
  const prisma = getPlatformAdminPrismaClient_Unscoped();
  const tenantFilter = opts.tenantId ? { tenantId: opts.tenantId } : {};
  const [workflows, agents] = await Promise.all([
    prisma.workflowDefinition.findMany({
      where: { isActive: true, status: 'PUBLISHED', ...tenantFilter },
      orderBy: [{ tenantId: 'asc' }, { slug: 'asc' }],
      select: { id: true, tenantId: true, slug: true, versionNumber: true, graph: true, compiledConfig: true },
    }) as Promise<LiveWorkflow[]>,
    prisma.agent.findMany({
      where: { isActive: true, status: 'PUBLISHED', ...tenantFilter },
      select: { tenantId: true, slug: true, versionNumber: true },
    }),
  ]);
  await prisma.$disconnect();

  const activeByTenant = new Map<string, Map<string, number>>();
  for (const agent of agents) {
    const map = activeByTenant.get(agent.tenantId) ?? new Map<string, number>();
    map.set(agent.slug, agent.versionNumber);
    activeByTenant.set(agent.tenantId, map);
  }

  console.log('\n===== workflows whose frozen agent pins are behind the active agent version =====');
  const planned = workflows.map((wf) => ({ wf, plan: planWorkflow(wf, activeByTenant.get(wf.tenantId) ?? new Map()) }));
  for (const { wf, plan } of planned) {
    if (plan.action === 'none') continue;
    const label = plan.action === 'manual' ? 'MANUAL   ' : 'REPUBLISH';
    console.log(`  [${label}] ${tenantName.get(wf.tenantId) ?? wf.tenantId} ${wf.slug} v${wf.versionNumber} (${wf.id})`);
    for (const s of plan.stale) console.log(`               ${s.slug}: v${s.from} -> v${s.to}`);
    if (plan.action === 'repin' && plan.graphChanged) console.log('               (authored graph pins move too)');
    if (plan.action === 'manual')
      console.log('               SYSTEM: republish the Global source, then POST admin/workflow-definitions/promote-to-system');
  }
  const todo = planned.filter((p) => p.plan.action === 'repin');
  console.log(`workflows: ${todo.length} to republish, ${planned.filter((p) => p.plan.action === 'manual').length} manual (SYSTEM)`);
  if (!api) return 0;

  let failed = 0;
  const rollback: string[] = [];
  for (const { wf, plan } of todo) {
    if (plan.action !== 'repin') continue;
    const who = `${tenantName.get(wf.tenantId) ?? wf.tenantId} ${wf.slug}`;
    try {
      const draft = await call(api, 'POST', `/admin/workflow-definitions/${wf.id}/draft`, { tenantId: wf.tenantId, body: {} });
      const draftId = String(draft.id);
      if (plan.graphChanged) {
        await call(api, 'PATCH', `/admin/workflow-definitions/${draftId}`, {
          tenantId: wf.tenantId,
          ifMatch: Number(draft.version),
          body: { graph: plan.graph },
        });
      }
      const published = await call(api, 'POST', `/admin/workflow-definitions/${draftId}/publish`, {
        tenantId: wf.tenantId,
        body: { activate: true },
      });
      console.log(`PUBLISHED  workflow ${who}: ${draftId} v${String(published.versionNumber)}`);
      rollback.push(`POST /admin/workflow-definitions/${wf.id}/activate   (X-Tenant-Id ${wf.tenantId}, ${who})`);
    } catch (err) {
      failed += 1;
      console.error(`FAILED     workflow ${who}: ${(err as Error).message}`);
    }
  }
  if (rollback.length) {
    console.log('\nrollback (workflows; one call each):');
    for (const line of rollback) console.log(`  ${line}`);
  }
  return failed;
}

// Main-module guard so unit tests can import the pure helpers without running (as the sibling scripts).
const invokedDirectly = typeof process.argv[1] === 'string' && /task-1181-republish-agents/.test(process.argv[1]);
if (invokedDirectly) {
  main().catch((err) => {
    console.error('TASK-1181 AGENT REPUBLISH FAILED:', err);
    process.exit(1);
  });
}
