import type { Metadata } from 'next';
import { AgentStudioScreen } from '@/features/agents/components/studio';

export const metadata: Metadata = { title: 'Agent Studio' };

/**
 * TASK-1114 OD-1 — the Agent Studio (tier 30-49, `manage:Agent`, like `/agents`): the draft's
 * configuration, its test and the Run Inspector side by side. The route param is the agent's
 * lineage slug (the drawer's address); a version row id is accepted too. The screen carries the
 * `WorkingTenantGate`, as `AgentsScreen` does.
 */
export default async function AgentStudioPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <AgentStudioScreen agentRef={agentId} />;
}
