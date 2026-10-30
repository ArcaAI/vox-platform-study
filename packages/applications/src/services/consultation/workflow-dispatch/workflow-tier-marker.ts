/**
 * TASK-1102 AC-11 (OD-1 D, OD-12) — the tier the consultation's governing workflow came from,
 * recorded on `Consultation.metadata` at open (and re-stamped by a department change while OPEN)
 * so the template resolver (L-RES) can build `PersonalizationSubject.workflowTier` without
 * re-running a cascade whose rows may have moved since.
 *
 * Same shape as `workflow-selection.ts` / the stage-C markers: a namespaced key, a reader that
 * treats anything malformed as absent (a consultation opened before TASK-1102 reads `null`), and a
 * writer that preserves every other key.
 */
import type { JsonObject } from '@arcaai/domains';

import type { WorkflowTier } from '../../personalization/contracts';
import type { WorkflowAssignmentSource } from '../../workflow-assignment/IWorkflowAssignmentService';

export const WORKFLOW_TIER_METADATA_KEY = 'workflowTier';

const WORKFLOW_TIERS: readonly WorkflowTier[] = ['explicit-department', 'explicit-tenant', 'department', 'tenant', 'platform'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readWorkflowTier(metadata: unknown): WorkflowTier | null {
  if (!isPlainObject(metadata)) return null;
  const value = metadata[WORKFLOW_TIER_METADATA_KEY];
  return WORKFLOW_TIERS.includes(value as WorkflowTier) ? (value as WorkflowTier) : null;
}

export function withWorkflowTier(metadata: unknown, tier: WorkflowTier): JsonObject {
  return { ...(isPlainObject(metadata) ? metadata : {}), [WORKFLOW_TIER_METADATA_KEY]: tier };
}

/** The cascade's `source` as a contract tier: `platform-default` (nothing assigned) is `platform`. */
export function workflowTierFromSource(source: WorkflowAssignmentSource): WorkflowTier {
  return source === 'platform-default' ? 'platform' : source;
}
