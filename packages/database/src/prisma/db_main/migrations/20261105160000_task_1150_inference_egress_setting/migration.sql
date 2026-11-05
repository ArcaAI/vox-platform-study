-- TASK-1150: `inference.egress.allowedPrivateHosts` is fail-closed, so with no SYSTEM row the
-- registry read raises instead of returning an empty list. A deploy never re-seeds, so this writes
-- the row on databases already seeded. Create-only: a list an admin already saved stays. The seed
-- (`seed/11f-inference-egress-setting.ts`) keeps the same coordinates and no-ops after this.
INSERT INTO core."GlobalSetting" (
  "id", "tenantId", "namespace", "name", "key", "value", "defaultValue", "dataType",
  "description", "locked", "createdBy", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  '00000000-0000-0000-0000-000000000000',
  'registry',
  'Tenant self-hosted inference: approved private hosts',
  'inference.egress.allowedPrivateHosts',
  '[]',
  '[]',
  'Array'::core."ValueType",
  'TASK-1150: exact hostnames a tenant self-hosted endpoint may reach on a private address. Empty means public HTTPS only.',
  false,
  '60000000-0000-0000-0000-000000000000',
  CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM core."Tenant" WHERE id = '00000000-0000-0000-0000-000000000000')
ON CONFLICT DO NOTHING;
