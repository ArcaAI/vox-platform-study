import type { Metadata } from 'next';
import { AgenticPolicyScreen } from '@/features/agentic-policy/components/agentic-policy-screen';

export const metadata: Metadata = { title: 'Agentic Policy' };

/**
 * screen 3 — global-default agentic loop policy (tier 10-19, SUPER_ADMIN only).
 *
 * TASK-932 §3.2 gated the whole route on `console.agenticPolicy.enabled`. TASK-1168 OD-14 (owner,
 * 2026-11-10) moved that gate INTO the screen: the policy-editing tabs stay behind it, and the
 * Instructions tab (moved here from the retired `/ai-services`, where it had no gate) is always shown.
 */
export default function AgenticPolicyPage() {
  return <AgenticPolicyScreen />;
}
