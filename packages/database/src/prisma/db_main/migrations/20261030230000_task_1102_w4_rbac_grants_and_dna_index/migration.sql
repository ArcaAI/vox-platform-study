-- TASK-1102 W4 fix wave. Idempotent: safe on a seeded dev DB and on an environment whose deploys
-- run with RUN_SEED=none (the dev cluster), where the policy seed never re-runs.

-- ---------------------------------------------------------------------------
-- (1) W4 R-1: "one latest report per owner" must count only ENABLED rows, exactly the rows the
-- lookups (`findLatestForDoctor`, demote-then-create) see. Counting DISABLED rows made the next
-- generate after disabling the latest report fail with 23505.
-- ENABLED is a subset of the old predicate's rows, so no duplicates can exist under the new one.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS "core"."DnaWritingStyleReport_one_latest_per_owner_unique";
CREATE UNIQUE INDEX IF NOT EXISTS "DnaWritingStyleReport_one_latest_per_owner_unique"
  ON "core"."DnaWritingStyleReport" ("tenantId", "doctorId", COALESCE("departmentId", ''))
  WHERE "isLatest" AND "resourceStatus" = 'ENABLED';

-- ---------------------------------------------------------------------------
-- (2) W4 R-2 availability: the DEPARTMENT_ADMIN role and its policy exist only in the seed.
-- Mirrors seed/01-policy.ts (`department-admin-manage`, `DEPARTMENT_ADMIN_ROLE`) and 03-role.ts.
-- ---------------------------------------------------------------------------
INSERT INTO "core"."Policy" ("id", "name", "description", "rules", "scope", "isProtected", "updatedAt")
VALUES (
  '00000000-0000-0000-0001-000000000090',
  'department-admin-manage',
  'Department Admin - manage the template bindings, house style and workflow set of the departments the user administers',
  '[{"action":"manage","subject":"DocumentTemplateAssignment","conditions":{"scope":"DEPARTMENT","scopeId":{"in":"${context.departmentIds}"},"tenantId":"${context.tenantId}"}},{"action":"manage","subject":"DocumentTemplateAssignment","conditions":{"scope":"DOCTOR","tenantId":"${context.tenantId}","departmentId":{"in":"${context.departmentIds}"}}},{"action":"manage","subject":"WorkflowAssignment","conditions":{"scope":"DEPARTMENT","scopeId":{"in":"${context.departmentIds}"},"tenantId":"${context.tenantId}"}},{"action":"manage","subject":"DnaHouseStyle","conditions":{"scope":"DEPARTMENT","tenantId":"${context.tenantId}","departmentId":{"in":"${context.departmentIds}"}}},{"action":"read","subject":"DocumentTemplate","conditions":{"tenantId":"${context.tenantId}"}},{"action":"read","subject":"WorkflowDefinition","conditions":{"tenantId":"${context.tenantId}"}},{"action":"read","subject":"Department","conditions":{"id":{"in":"${context.departmentIds}"},"tenantId":"${context.tenantId}"}}]'::jsonb,
  'TENANT',
  false,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "core"."Role" ("id", "tenantId", "name", "description", "externalName", "isSystemRole", "parentRoleId", "updatedAt")
VALUES (
  '00000000-0000-0000-0000-000000000013',
  '00000000-0000-0000-0000-000000000000',
  'DEPARTMENT_ADMIN',
  'Department administrator - manages the template bindings, house style and workflow set of the departments they administer',
  'Department Administrator',
  true,
  NULL,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "core"."RolePolicy" ("id", "roleId", "policyId", "priority", "updatedAt")
SELECT gen_random_uuid()::text, r."id", p."id", v.priority, CURRENT_TIMESTAMP
FROM (VALUES ('department-admin-manage', 0), ('user-profile-own', 1)) AS v(policy_name, priority)
JOIN "core"."Policy" p ON p."name" = v.policy_name
JOIN "core"."Role" r ON r."name" = 'DEPARTMENT_ADMIN'
ON CONFLICT ("roleId", "policyId") DO NOTHING;

-- ---------------------------------------------------------------------------
-- (3) W4 R-2 availability: the three binding routes gate on their own subjects (integration fix 7);
-- tenant admins keep tenant-wide access through these grants. Appended only when absent.
-- ---------------------------------------------------------------------------
-- One statement appends every missing grant (an UPDATE ... FROM over three rows would apply only one).
UPDATE "core"."Policy" AS p
SET "rules" = p."rules" || missing.grants,
    "_version" = p."_version" + 1,
    "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT pol."id",
         jsonb_agg(jsonb_build_object('action', 'manage', 'subject', s.subject, 'conditions', jsonb_build_object('tenantId', '${context.tenantId}'))) AS grants
  FROM "core"."Policy" AS pol
  CROSS JOIN (VALUES ('DocumentTemplateAssignment'), ('WorkflowAssignment'), ('DnaHouseStyle')) AS s(subject)
  WHERE pol."name" = 'tenant-full-access'
    AND NOT pol."rules" @> jsonb_build_array(jsonb_build_object('action', 'manage', 'subject', s.subject))
  GROUP BY pol."id"
) AS missing
WHERE p."id" = missing."id";
