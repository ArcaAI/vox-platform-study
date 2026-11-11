import { AuditAction } from '@arcaai/domains';

/**
 * TASK-1084 — reading the residency trail back out of the audit log.
 *
 * Every residency command is recorded by `ModelResidencyService.audit()` as a `ResourceUpdated` on
 * `ResourceType.ModelResidencyPolicy` whose `data.action` names it (`RESIDENCY_AUDIT_ACTIONS`); a residency
 * POLICY write is the ordinary create / update / delete of that resource. This file turns one such audit record
 * into one history row. It is pure: no repository, no clock.
 */

export const RESIDENCY_ACTION_PREFIX = 'model-residency.';

/**
 * TASK-1178 AC-11 — vLLM pool, placement and autoscale writes audit on the same resource under their own
 * names; history reads them under the residency prefix. Placement status polls are left out (the
 * Operations stepper shows the live lifecycle).
 */
const OPERATIONS_ACTIONS = new Set(['vllm.pool.upsert', 'vllm.pool.delete', 'vllm.placement.apply', 'autoscale.update']);

/** What the reader needs of an audit record. `AuditLogEntity` satisfies it (its `data` already decrypted). */
export interface ResidencyAuditRecord {
  id: string;
  createdAt: Date | string;
  action: AuditAction | string;
  responsibleUserId?: string | null;
  responsibleServiceAccountId?: string | null;
  data: unknown;
}

/** A history row before the actor's name and a policy row's model are resolved (both need a lookup). */
export interface ResidencyHistoryRow {
  id: string;
  at: string;
  actorUserId: string | null;
  actorServiceAccountId: string | null;
  action: string;
  service: string | null;
  /** The key the audit record names directly; `null` when it carries only an `aiModelId`. */
  modelKey: string | null;
  /** The catalogue row a policy / link / default-device record names, to resolve `modelKey` from. */
  aiModelId: string | null;
  device: string | null;
  reason: string | null;
  outcome: string;
  detail: string | null;
  durationMs: number | null;
  operationId: string | null;
}

type Data = Record<string, unknown>;

const isRecord = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** A residency policy write: the ordinary CRUD audit of the resource, not a `data.action` record. */
const POLICY_WRITE: Record<string, string> = {
  [AuditAction.CREATE]: 'model-residency.policy.create',
  [AuditAction.UPDATE]: 'model-residency.policy.update',
  [AuditAction.DELETE]: 'model-residency.policy.delete',
};

/** How an action ends, when the record itself does not say. */
function outcomeOf(action: string, data: Data): string {
  if (action.endsWith('.succeeded')) return 'succeeded';
  if (action.endsWith('.failed')) return 'failed';
  if (action === 'model-residency.load' || action === 'model-residency.replace') return 'accepted';
  if (action === 'model-residency.link') return data.alreadyLinked === true ? 'already_linked' : 'linked';
  if (action === 'model-residency.suggestion.dismiss') return 'dismissed';
  return text(data.outcome) ?? 'applied';
}

/**
 * One history row, or `null` when the record is on the residency resource but is not a residency action
 * (so it never reaches the operator as noise). `data` must be the DECRYPTED payload.
 */
export function describeResidencyAudit(record: ResidencyAuditRecord): ResidencyHistoryRow | null {
  const data: Data = isRecord(record.data) ? record.data : {};
  const named = text(data.action);
  let action: string;
  if (named) {
    if (OPERATIONS_ACTIONS.has(named)) action = `${RESIDENCY_ACTION_PREFIX}${named}`;
    else if (named.startsWith(RESIDENCY_ACTION_PREFIX)) action = named;
    else return null;
  } else {
    const policy = POLICY_WRITE[String(record.action)];
    if (!policy) return null;
    action = policy;
  }

  const error = isRecord(data.error) ? data.error : null;
  const loadSeconds = typeof data.loadSeconds === 'number' && Number.isFinite(data.loadSeconds) ? data.loadSeconds : null;
  const createdAt = record.createdAt instanceof Date ? record.createdAt : new Date(record.createdAt);
  return {
    id: record.id,
    at: createdAt.toISOString(),
    actorUserId: record.responsibleUserId ?? null,
    actorServiceAccountId: record.responsibleServiceAccountId ?? null,
    action,
    service: text(data.service),
    // A link names its model by `aiModelId` (the engine key it records is not the catalogue key); everything else by `modelRef`.
    modelKey: action === 'model-residency.link' ? null : text(data.modelRef),
    aiModelId: text(data.aiModelId),
    // A pool-level operation (TASK-1178) has no device; its target is the pool.
    device: text(data.device) ?? text(data.pool),
    reason: text(data.reason),
    outcome: outcomeOf(action, data),
    detail: error ? (text(error.message) ?? text(error.code)) : null,
    durationMs: loadSeconds === null ? null : Math.round(loadSeconds * 1000),
    operationId: text(data.operationId),
  };
}
