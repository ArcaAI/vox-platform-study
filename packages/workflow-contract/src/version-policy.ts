/**
 * TASK-1182 Phase B — the version MODE of a reference, stored next to the resolved number.
 *
 * | Reference | Key | Modes | Absent key |
 * |---|---|---|---|
 * | prompt binding (single template or fragment) | `promptVersionPolicy` | `pinned` \| `latest-approved` | `pinned` with a number (OD-6), `latest-approved` without (OD-1) |
 * | `core.agent` `agentRef` | `versionPolicy` | `pinned` \| `follow-active` | `pinned` with an authored `versionNumber`, `follow-active` without |
 *
 * Deriving the absent key is what keeps every existing row's meaning at deploy (AC-12). The mode
 * says how a reference MOVES (Phase C); what RUNS is always the stored number.
 */

export const PROMPT_VERSION_POLICY_KEY = 'promptVersionPolicy';
export const PROMPT_VERSION_POLICIES = Object.freeze(['pinned', 'latest-approved'] as const);
export type PromptVersionPolicy = (typeof PROMPT_VERSION_POLICIES)[number];

export const AGENT_REF_VERSION_POLICIES = Object.freeze(['pinned', 'follow-active'] as const);
export type AgentRefVersionPolicy = (typeof AGENT_REF_VERSION_POLICIES)[number];

/** A `pinned` ref with nothing to pin, or a `follow-active` ref that also names a version. */
export type AgentRefPolicyConflict = 'pinned-without-version' | 'follow-active-with-version';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1;
}

/** The binding's DECLARED mode, or `null` when it declares none (or an unknown value). */
export function declaredPromptVersionPolicy(binding: unknown): PromptVersionPolicy | null {
  const value = isRecord(binding) ? binding[PROMPT_VERSION_POLICY_KEY] : undefined;
  return (PROMPT_VERSION_POLICIES as readonly unknown[]).includes(value) ? (value as PromptVersionPolicy) : null;
}

/** The mode a prompt binding has: declared, else derived from whether it carries a number. */
export function effectivePromptVersionPolicy(binding: unknown): PromptVersionPolicy {
  const declared = declaredPromptVersionPolicy(binding);
  if (declared) return declared;
  return isRecord(binding) && positiveInteger(binding.promptVersionNumber) ? 'pinned' : 'latest-approved';
}

/** The `agentRef`'s DECLARED mode, or `null`. */
export function declaredAgentRefPolicy(agentRef: unknown): AgentRefVersionPolicy | null {
  const value = isRecord(agentRef) ? agentRef.versionPolicy : undefined;
  return (AGENT_REF_VERSION_POLICIES as readonly unknown[]).includes(value) ? (value as AgentRefVersionPolicy) : null;
}

/** The mode an authored `agentRef` has: declared, else derived from whether it names a version. */
export function effectiveAgentRefPolicy(agentRef: unknown): AgentRefVersionPolicy {
  const declared = declaredAgentRefPolicy(agentRef);
  if (declared) return declared;
  return isRecord(agentRef) && positiveInteger(agentRef.versionNumber) ? 'pinned' : 'follow-active';
}

/** P-9 — the contradiction an AUTHORED `agentRef` carries, if any (a publish-blocking finding). */
export function agentRefPolicyConflict(agentRef: unknown): AgentRefPolicyConflict | null {
  const declared = declaredAgentRefPolicy(agentRef);
  const pinnedNumber = isRecord(agentRef) && positiveInteger(agentRef.versionNumber);
  if (declared === 'pinned' && !pinnedNumber) return 'pinned-without-version';
  if (declared === 'follow-active' && pinnedNumber) return 'follow-active-with-version';
  return null;
}

/**
 * B3 — drop a binding's version NUMBER without changing its MODE. Copies across tenants (clone,
 * bundle import, promotion) drop the number because version lineages are per tenant. A binding with
 * a number and no declared mode is `pinned` (OD-6); once its number is gone it would read as a NEW
 * binding (`latest-approved`), so the mode is written down first. Mutates `binding`.
 */
export function dropPromptVersionPin(binding: Record<string, unknown>): void {
  if (declaredPromptVersionPolicy(binding) === null && positiveInteger(binding.promptVersionNumber)) {
    binding[PROMPT_VERSION_POLICY_KEY] = 'pinned';
  }
  delete binding.promptVersionNumber;
}
