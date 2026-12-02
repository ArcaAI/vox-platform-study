-- TASK-1139 owner step. READ-ONLY: finds customer-tenant roles that reach a platform-only policy,
-- and who holds them. Not run by the lane. The predicate mirrors `isPlatformOnlyPolicy` in
-- packages/applications/src/authorization/policy.engine.ts; expect zero rows.
WITH RECURSIVE platform_only AS (
  SELECT id, name
  FROM core."Policy"
  WHERE "isProtected"
     OR jsonb_path_exists(rules, '$[*] ? ((!exists(@.inverted) || @.inverted == false) && (@.subject == "all" || @.subject[*] == "all"))')
     OR (scope = 'GLOBAL'
         AND jsonb_path_exists(rules, '$[*] ? ((!exists(@.inverted) || @.inverted == false) && (@.action == "manage" || @.action[*] == "manage"))'))
),
chain AS (
  SELECT r.id AS role_id, r.id AS ancestor_id, ARRAY[r.id] AS path
  FROM core."Role" r
  WHERE r."tenantId" <> '00000000-0000-0000-0000-000000000000'
  UNION ALL
  SELECT c.role_id, p."parentRoleId", c.path || p."parentRoleId"
  FROM chain c
  JOIN core."Role" p ON p.id = c.ancestor_id
  WHERE p."parentRoleId" IS NOT NULL
    AND NOT p."parentRoleId" = ANY (c.path)
),
reaching AS (
  SELECT DISTINCT c.role_id, po.name AS policy_name
  FROM chain c
  JOIN core."RolePolicy" rp ON rp."roleId" = c.ancestor_id AND rp."resourceStatus" = 'ENABLED'
  JOIN platform_only po ON po.id = rp."policyId"
)
SELECT r."tenantId",
       r.id AS role_id,
       r.name AS role_name,
       r."resourceStatus" AS role_status,
       r."createdAt",
       r."createdBy",
       array_agg(DISTINCT x.policy_name) AS platform_only_policies,
       (SELECT count(*)
        FROM core."UserRoleAssignment" a
        WHERE a."roleId" = r.id AND a."resourceStatus" = 'ENABLED') AS enabled_assignments
FROM reaching x
JOIN core."Role" r ON r.id = x.role_id
GROUP BY r.id
ORDER BY enabled_assignments DESC, r."createdAt";
