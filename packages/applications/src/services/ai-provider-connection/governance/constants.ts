/**
 * TASK-1166 (D-2) — the vocabulary of platform actions on a TENANT's own endpoint.
 *
 * `AiProviderConnectionAction.action` is TEXT, not a Prisma enum (W0 deviation, recorded in the
 * ticket README): a new action is a code change here, never DDL. Code behaviour, not configuration.
 */
export const AI_CONNECTION_ACTIONS = ['SUSPEND', 'RESTORE', 'EDIT', 'DELETE'] as const;
export type AiConnectionAction = (typeof AI_CONNECTION_ACTIONS)[number];

export function isAiConnectionAction(value: unknown): value is AiConnectionAction {
  return typeof value === 'string' && (AI_CONNECTION_ACTIONS as readonly string[]).includes(value);
}

/** Error codes of the frozen contract (README §Frozen contract). */
export const GOVERNANCE_ERROR_CODES = {
  /** 400 — a platform admin acted outside their own tenant without a 10–500 character reason. */
  REASON_REQUIRED: 'GOVERNANCE_REASON_REQUIRED',
  /** 409 — a tenant tried to enable an endpoint the platform suspended (OD-10). */
  CONNECTION_SUSPENDED: 'CONNECTION_SUSPENDED',
} as const;

/** The reason bounds. They match `AiProviderConnectionActionEntity.validate()`. */
export const GOVERNANCE_REASON_MIN_LENGTH = 10;
export const GOVERNANCE_REASON_MAX_LENGTH = 500;

/** The most history rows one read returns. The log is append-only, so every read is bounded. */
export const GOVERNANCE_HISTORY_LIMIT = 200;

/** The notification / audit subject type for an endpoint. */
export const AI_PROVIDER_CONNECTION_SUBJECT = 'AiProviderConnection';

/** The tenant-facing state in the governance block (AC-E5). */
export type ConnectionGovernanceStateValue = 'SUSPENDED' | 'ACTIVE';
