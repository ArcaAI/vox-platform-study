-- TASK-1079 round-11 lane G — PG2 (jailbreak_detection) record-only on an EXISTING database.
--
-- Owner 2026-10-19: "Keep PG2 record-only (warn, never hold) per TASK-1049".
-- The catalogue default and the SYSTEM seed now say `warn`, but the seed is create-only
-- (`18-guardrail-availability.ts` leaves an existing SYSTEM row untouched, admin-owned), and the
-- dev SYSTEM row STORES `"action": "block"` for jailbreak_detection — a stored action wins over the
-- catalogue default, so this one field must be rewritten. Nothing else in the row changes.
--
-- Not applied by the lane (no DB writes). Run by the orchestrator; guardrail picks it up within
-- its config-cache TTL (`GUARDRAIL_V2_DB_CONFIG_CACHE_TTL_S`, default 60 s) or on restart.
-- Equivalent API path: PUT the SYSTEM row through the platform guardrail-availability route with
-- checks.jailbreak_detection.action = "warn" (publishes the invalidation itself).

BEGIN;

UPDATE core."TenantGuardrailPolicy"
SET policies = jsonb_set(policies, '{checks,jailbreak_detection,action}', '"warn"'::jsonb),
    "_version" = "_version" + 1,
    "updatedAt" = now(),
    "updatedBy" = '60000000-0000-0000-0000-000000000000'
WHERE "tenantId" = '00000000-0000-0000-0000-000000000000'
  AND "resourceStatus" <> 'DELETED'
  AND policies #>> '{checks,jailbreak_detection,action}' = 'block';

-- Expect exactly one row: {"action": "warn", "enabled": true, "dataRegionAction": "ignore"}
SELECT "tenantId", policies #> '{checks,jailbreak_detection}' AS jailbreak_detection
FROM core."TenantGuardrailPolicy"
WHERE "resourceStatus" <> 'DELETED';

COMMIT;
