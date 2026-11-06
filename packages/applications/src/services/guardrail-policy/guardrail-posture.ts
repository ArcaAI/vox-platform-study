import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import {
  effectiveGuardrailPolicy,
  isEmptyStoredGuardrailPolicy,
  toStoredGuardrailPolicyV2,
  type StatedGuardrailCheck,
  type StoredGuardrailPolicyV2,
} from '../guardrail-availability/policy-v2';
import type {
  GuardrailPostureCheck,
  GuardrailPostureCheckOff,
  GuardrailPostureDirections,
  GuardrailPostureSource,
  GuardrailPostureSummary,
} from './dto';

/** Every tier's `policies` blob by tenant id: no key means the tenant has no row. */
export type GuardrailPolicyBlobs = ReadonlyMap<string, unknown>;

/** `setBy` is an author stamp, not an opinion. */
function states(entry: StatedGuardrailCheck | undefined): boolean {
  return entry !== undefined && Object.keys(entry).some((field) => field !== 'setBy');
}

function sourceOf(checkId: string, own: StoredGuardrailPolicyV2, inheritedFrom: StoredGuardrailPolicyV2 | null): GuardrailPostureSource {
  if (states(own.checks[checkId])) return 'override';
  return inheritedFrom && states(inheritedFrom.checks[checkId]) ? 'inherited' : 'catalogue';
}

/**
 * Each direction and check as it is in force for `tenantId`, or on the platform default (SYSTEM) when `tenantId` is
 * null. The state is the availability resolver's; `source` says which tier stated the check, and on the platform
 * default a SYSTEM statement is the override of the catalogue. A catalogue-locked check is never stored, so it reads
 * `catalogue`.
 */
export function guardrailPostureView(
  blobs: GuardrailPolicyBlobs,
  tenantId: string | null,
): { directions: GuardrailPostureDirections; checks: GuardrailPostureCheck[] } {
  const systemBlob = blobs.get(SYSTEM_TENANT_ID) ?? null;
  const tenantBlob = tenantId === null ? null : (blobs.get(tenantId) ?? null);
  const system = toStoredGuardrailPolicyV2(systemBlob);
  const own = tenantId === null ? system : toStoredGuardrailPolicyV2(tenantBlob);
  const inheritedFrom = tenantId === null ? null : system;
  const effective = effectiveGuardrailPolicy(systemBlob, tenantBlob, 'platform_admin');
  return {
    directions: effective.directions,
    checks: effective.checks.map((check) => ({
      checkId: check.checkId,
      label: check.label,
      directions: check.directions,
      enabled: check.enabled,
      action: check.action,
      dataRegionAction: check.dataRegionAction ?? null,
      locked: check.locked,
      source: check.lockReason === 'catalogue' ? 'catalogue' : sourceOf(check.checkId, own, inheritedFrom),
    })),
  };
}

/** Across `tenantIds` (customer tenants): who states an opinion, and how many tenants have each check off. A tenant with no row follows SYSTEM. */
export function guardrailPostureSummary(blobs: GuardrailPolicyBlobs, tenantIds: readonly string[]): GuardrailPostureSummary {
  const off = new Map<string, GuardrailPostureCheckOff>();
  let tenantsWithOverrides = 0;
  for (const tenantId of tenantIds) {
    if (!isEmptyStoredGuardrailPolicy(toStoredGuardrailPolicyV2(blobs.get(tenantId) ?? null))) tenantsWithOverrides += 1;
    for (const check of effectiveGuardrailPolicy(blobs.get(SYSTEM_TENANT_ID) ?? null, blobs.get(tenantId) ?? null, 'platform_admin').checks) {
      if (check.enabled) continue;
      const entry = off.get(check.checkId) ?? { checkId: check.checkId, label: check.label, tenantsOff: 0 };
      entry.tenantsOff += 1;
      off.set(check.checkId, entry);
    }
  }
  return { tenants: tenantIds.length, tenantsWithOverrides, checksOff: [...off.values()] };
}
