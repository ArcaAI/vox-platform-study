-- TASK-1102 data backfill (OD-7). Every step is behaviour-preserving and idempotent.
--
-- Covered elsewhere, no SQL needed here:
--   OD-7 #1  WorkflowAssignment rows become the "any visit type" default of their set:
--            the new column defaults to true and the existing rows were unique per key.
--   OD-7 #2  Latest DNA reports become the doctor's general profile: departmentId is NULL
--            for every existing row, which is what "general" means.
--   OD-7 #3  Department.dnaWritingStylePromptId is retired after one release; no data moves.
--   OD-7 #4  DEPARTMENT_ADMIN is a policy-seed / reference-set change (lane L-ROLE).

-- OD-7 / W0 Q1: "one latest report per owner" was enforced only in code, by a demote-then-create
-- that runs outside a transaction. Demote any duplicate live latest rows, keeping the newest,
-- before the partial unique index below can be created.
UPDATE "core"."DnaWritingStyleReport" AS r
SET "isLatest" = false, "_version" = r."_version" + 1, "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "tenantId", "doctorId", COALESCE("departmentId", '')
           ORDER BY "createdAt" DESC, "id" DESC
         ) AS rn
  FROM "core"."DnaWritingStyleReport"
  WHERE "isLatest" AND "resourceStatus" <> 'DELETED'
) AS ranked
WHERE r."id" = ranked."id" AND ranked.rn > 1;

-- (c) One live latest report per (tenant, doctor, department) — AC-8. Prisma cannot express it.
CREATE UNIQUE INDEX IF NOT EXISTS "DnaWritingStyleReport_one_latest_per_owner_unique"
  ON "core"."DnaWritingStyleReport" ("tenantId", "doctorId", COALESCE("departmentId", ''))
  WHERE "isLatest" AND "resourceStatus" <> 'DELETED';

-- OD-7 #5 / OD-11 (ii): a user with exactly one live department membership in a tenant and no
-- default gets that membership promoted to default, so an open without a department never hits
-- 400 DEPARTMENT_REQUIRED for a single-department doctor.
UPDATE "core"."UserDepartment" AS ud
SET "isPrimary" = true, "_version" = ud."_version" + 1, "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT "tenantId", "userId"
  FROM "core"."UserDepartment"
  WHERE "resourceStatus" <> 'DELETED'
  GROUP BY "tenantId", "userId"
  HAVING COUNT(*) = 1 AND NOT bool_or("isPrimary")
) AS lone
WHERE ud."tenantId" = lone."tenantId"
  AND ud."userId" = lone."userId"
  AND ud."resourceStatus" <> 'DELETED';
