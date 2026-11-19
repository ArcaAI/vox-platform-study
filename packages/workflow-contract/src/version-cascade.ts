/**
 * TASK-1182 Phase C (C2) — the pure planner of a version cascade.
 *
 * | Trigger | Moves | Never moves |
 * |---|---|---|
 * | A prompt version is APPROVED | the ACTIVE agent version of each lineage with a `latest-approved` binding on that template behind the approved version | `pinned` bindings (declared, or a number with no mode, OD-6) |
 * | An agent version is ACTIVATED (rollback included, OD-9) | the ACTIVE workflow version of each lineage with a `follow-active` `core.agent` ref on that slug at another version | `pinned` refs |
 *
 * PURE: the service reads the tenant's rows and hands the facts in; the moves it gets back are
 * executed through the normal publish paths. One fact per lineage (only its active version), so a
 * duplicate lineage is refused as `VERSION_CASCADE_CYCLE` (P-17): a lineage moves at most once.
 */
import { boundTemplateRefs } from './agent-instruction';
import { AGENT_REF_VERSION_POLICIES, effectiveAgentRefPolicy, type AgentRefVersionPolicy } from './version-policy';

export const VERSION_CASCADE_CYCLE = 'VERSION_CASCADE_CYCLE';

export interface CascadeAgentFact {
  id: string;
  slug: string;
  versionNumber: number;
  /** The AUTHORED instruction of the agent's ACTIVE published version. */
  instruction: unknown;
}

export interface PromptCascadePlan {
  moves: Array<{ agentId: string; slug: string; fromVersion: number; paths: string[] }>;
  /** `pinned` bindings on the template at another version (AC-5; Phase D's `updateAvailable`). */
  skippedPinned: Array<{ agentId: string; slug: string; versionNumber: number; path: string; pinned: number }>;
  /** Lineages whose `latest-approved` bindings already name the approved version. */
  noops: Array<{ agentId: string; slug: string; versionNumber: number }>;
}

export interface CascadeAgentRef {
  nodeId: string;
  slug: string;
  /** The FROZEN number in the compiled artifact. */
  versionNumber: number;
  policy: AgentRefVersionPolicy;
}

export interface CascadeWorkflowFact {
  id: string;
  slug: string;
  versionNumber: number;
  agentRefs: CascadeAgentRef[];
}

export interface AgentFollowCascadePlan {
  moves: Array<{
    workflowId: string;
    slug: string;
    fromVersion: number;
    nodes: Array<{ nodeId: string; agentSlug: string; from: number; to: number }>;
  }>;
  skippedPinned: Array<{
    workflowId: string;
    slug: string;
    versionNumber: number;
    nodeId: string;
    agentSlug: string;
    pinned: number;
    active: number;
  }>;
  noops: Array<{ workflowId: string; slug: string; versionNumber: number }>;
}

function assertOncePerLineage(slugs: readonly string[], kind: string): void {
  const seen = new Set<string>();
  for (const slug of slugs) {
    if (seen.has(slug)) throw new Error(`${VERSION_CASCADE_CYCLE}: ${kind} lineage '${slug}' was planned more than once`);
    seen.add(slug);
  }
}

/** Who moves when `templateId` v`versionNumber` is approved (P-11). */
export function planPromptCascade(input: { templateId: string; versionNumber: number; agents: readonly CascadeAgentFact[] }): PromptCascadePlan {
  assertOncePerLineage(
    input.agents.map((agent) => agent.slug),
    'agent',
  );
  const plan: PromptCascadePlan = { moves: [], skippedPinned: [], noops: [] };
  for (const agent of input.agents) {
    const refs = boundTemplateRefs(agent.instruction).filter((ref) => ref.templateId === input.templateId);
    const following = refs.filter((ref) => ref.policy === 'latest-approved');
    const behind = following.filter((ref) => ref.versionNumber !== input.versionNumber);
    for (const ref of refs) {
      if (ref.policy === 'pinned' && ref.versionNumber !== null && ref.versionNumber !== input.versionNumber) {
        plan.skippedPinned.push({
          agentId: agent.id,
          slug: agent.slug,
          versionNumber: agent.versionNumber,
          path: ref.path,
          pinned: ref.versionNumber,
        });
      }
    }
    if (behind.length > 0)
      plan.moves.push({ agentId: agent.id, slug: agent.slug, fromVersion: agent.versionNumber, paths: behind.map((ref) => ref.path) });
    else if (following.length > 0) plan.noops.push({ agentId: agent.id, slug: agent.slug, versionNumber: agent.versionNumber });
  }
  return plan;
}

/** Who moves when each slug in `activated` became active at its version (P-11; coalesced per workflow, P-16). */
export function planAgentFollowCascade(input: {
  activated: ReadonlyMap<string, number>;
  workflows: readonly CascadeWorkflowFact[];
}): AgentFollowCascadePlan {
  assertOncePerLineage(
    input.workflows.map((workflow) => workflow.slug),
    'workflow',
  );
  const plan: AgentFollowCascadePlan = { moves: [], skippedPinned: [], noops: [] };
  for (const workflow of input.workflows) {
    const nodes: AgentFollowCascadePlan['moves'][number]['nodes'] = [];
    let following = false;
    for (const ref of workflow.agentRefs) {
      const active = input.activated.get(ref.slug);
      if (active === undefined) continue;
      if (ref.policy === 'pinned') {
        if (ref.versionNumber !== active) {
          plan.skippedPinned.push({
            workflowId: workflow.id,
            slug: workflow.slug,
            versionNumber: workflow.versionNumber,
            nodeId: ref.nodeId,
            agentSlug: ref.slug,
            pinned: ref.versionNumber,
            active,
          });
        }
        continue;
      }
      following = true;
      if (ref.versionNumber !== active) nodes.push({ nodeId: ref.nodeId, agentSlug: ref.slug, from: ref.versionNumber, to: active });
    }
    if (nodes.length > 0) plan.moves.push({ workflowId: workflow.id, slug: workflow.slug, fromVersion: workflow.versionNumber, nodes });
    else if (following) plan.noops.push({ workflowId: workflow.id, slug: workflow.slug, versionNumber: workflow.versionNumber });
  }
  return plan;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Every compiled node of a workflow artifact: its stages and each `core.loop` body. */
function compiledNodes(compiledConfig: unknown): Array<Record<string, unknown>> {
  const config = asRecord(compiledConfig);
  if (!config) return [];
  const stageLists: unknown[] = [config.stages];
  if (Array.isArray(config.loops)) for (const loop of config.loops) stageLists.push(asRecord(asRecord(loop)?.body)?.stages);
  const nodes: Array<Record<string, unknown>> = [];
  for (const stages of stageLists) {
    if (!Array.isArray(stages)) continue;
    for (const stage of stages) {
      const list = asRecord(stage)?.nodes;
      if (Array.isArray(list)) for (const node of list) if (asRecord(node)) nodes.push(node as Record<string, unknown>);
    }
  }
  return nodes;
}

/**
 * The frozen `core.agent` refs of a compiled workflow artifact with their mode. The compiled
 * `versionPolicy` (P-10) wins; an artifact compiled before Phase B carries none, so the mode is
 * derived from the AUTHORED graph's node of the same id (B-F4). With neither, the ref is `pinned`:
 * nothing moves on a guess.
 */
export function compiledAgentRefFacts(compiledConfig: unknown, authoredGraph: unknown): CascadeAgentRef[] {
  const authored = new Map<string, unknown>();
  const authoredNodes = asRecord(authoredGraph)?.nodes;
  if (Array.isArray(authoredNodes)) {
    for (const node of authoredNodes) {
      const record = asRecord(node);
      if (record?.type === 'core.agent' && typeof record.id === 'string') authored.set(record.id, asRecord(record.config)?.agentRef);
    }
  }
  const refs: CascadeAgentRef[] = [];
  for (const node of compiledNodes(compiledConfig)) {
    if (node.type !== 'core.agent') continue;
    const agentRef = asRecord(asRecord(node.config)?.agentRef);
    const versionNumber = agentRef?.versionNumber;
    if (typeof agentRef?.slug !== 'string' || typeof versionNumber !== 'number') continue;
    const nodeId = String(node.nodeId ?? node.id ?? '');
    const declared = (AGENT_REF_VERSION_POLICIES as readonly unknown[]).includes(agentRef.versionPolicy)
      ? (agentRef.versionPolicy as AgentRefVersionPolicy)
      : null;
    const policy = declared ?? (authored.has(nodeId) ? effectiveAgentRefPolicy(authored.get(nodeId)) : 'pinned');
    refs.push({ nodeId, slug: agentRef.slug, versionNumber, policy });
  }
  return refs;
}
