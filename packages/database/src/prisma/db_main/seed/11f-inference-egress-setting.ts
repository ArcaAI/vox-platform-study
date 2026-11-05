/**
 * TASK-1150 — the platform value of `inference.egress.allowedPrivateHosts`: an empty list.
 *
 * The descriptor is `failMode: 'closed'`, so with no row the registry read raises instead of
 * returning its `[]` default. This SYSTEM row is what "empty by default" means. No tenant rows.
 *
 * `name` MUST equal the descriptor label verbatim, or the first operator PUT creates a second
 * platform row (same rule as `11e-consultation-summary-trigger-setting.ts`).
 *
 * IDEMPOTENT and CREATE-ONLY for `value`: a re-seed never touches an operator's list.
 */
import type { CorePrismaClient } from '../../../client';
import { ValueType } from '../../../generated/core-prisma-client/client.js';
import { SEED_USER_IDS, SYSTEM_TENANT_ID } from './00-constants';

const NAMESPACE = 'registry';

export const INFERENCE_EGRESS_PRIVATE_HOSTS_SETTING = {
  key: 'inference.egress.allowedPrivateHosts',
  name: 'Tenant self-hosted inference: approved private hosts',
  value: '[]',
  description: 'TASK-1150: exact hostnames a tenant self-hosted endpoint may reach on a private address. Empty means public HTTPS only.',
} as const;

export const seedInferenceEgressSetting = async (client: CorePrismaClient): Promise<void> => {
  const row = INFERENCE_EGRESS_PRIVATE_HOSTS_SETTING;
  await client.globalSetting.upsert({
    where: {
      GlobalSetting_tenantId_name_key_unique: { tenantId: SYSTEM_TENANT_ID, name: row.name, key: row.key },
    },
    update: { defaultValue: row.value, dataType: ValueType.Array, description: row.description, namespace: NAMESPACE },
    create: {
      tenantId: SYSTEM_TENANT_ID,
      namespace: NAMESPACE,
      name: row.name,
      key: row.key,
      value: row.value,
      defaultValue: row.value,
      dataType: ValueType.Array,
      description: row.description,
      locked: false,
      createdBy: SEED_USER_IDS.SUPER_ADMIN,
    },
  });
  console.log(`  ${NAMESPACE}/${row.key} → ${row.value} on create (existing value preserved)`);
};
