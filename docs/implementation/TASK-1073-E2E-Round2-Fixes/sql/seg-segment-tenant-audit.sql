-- TASK-1073 lane SEG — READ-ONLY audit of transcript-segment tenant attribution.
-- No data correction is needed (run 2026-10-18 on hope-postgres-0 / db hope: every count below was 0
-- except the per-tenant totals). Re-run after any change to segment ingest; any non-zero row in
-- (1)-(3) is a cross-tenant write and must be escalated, not patched in place.

-- (1) ContextItems whose tenant differs from their consultation's tenant (expect 0).
SELECT count(*) AS item_tenant_mismatch
FROM core."ContextItem" ci
JOIN core."Consultation" c ON c.id = ci."consultationId"
WHERE ci."tenantId" <> c."tenantId";

-- (2) ContextItemVersions whose tenant differs from their item's tenant (expect 0).
SELECT count(*) AS version_tenant_mismatch
FROM core."ContextItemVersion" v
JOIN core."ContextItem" ci ON ci.id = v."contextItemId"
WHERE v."tenantId" <> ci."tenantId";

-- (3) Segments stamped with a reserved tenant (SYSTEM or the Global playground) (expect 0 unless
--     Global itself ran a consultation).
SELECT ci."tenantId", count(*)
FROM core."ContextItem" ci
WHERE ci.type = 'TRANSCRIPT_SEGMENT'
  AND ci."tenantId" IN ('00000000-0000-0000-0000-000000000000', '50000000-0000-0000-0000-000000000000')
GROUP BY 1;

-- (4) Per-tenant segment totals, last 2 days (counts only, no content).
SELECT ci."tenantId", count(*) AS segments, max(ci."createdAt") AS newest
FROM core."ContextItem" ci
WHERE ci.type = 'TRANSCRIPT_SEGMENT' AND ci."createdAt" > now() - interval '2 days'
GROUP BY 1;
