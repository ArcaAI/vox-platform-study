/**
 * TASK-1101 (owner decision OD-1) — the platform default of `consultation.summaryTrigger`.
 *
 * `'manual'` is the SYSTEM value: a stop starts no note until a caller requests it. Every tenant
 * flips to manual; NO tenant rows are seeded or migrated. A tenant (or, via `Department.summaryTrigger`,
 * a department) opts back in to `'auto_on_stop'` itself.
 *
 * ROW COORDINATES ARE LOAD-BEARING (same rule as `11d-stt-diarization-default-setting.ts`):
 * `SettingsRegistryWriteService` finds the platform row by `(key, namespace='registry',
 * tenantId=SYSTEM)` and otherwise creates one named after `descriptor.label`. `GlobalSetting` is
 * unique on `(tenantId, name, key)`, so `name` MUST equal the descriptor label verbatim
 * ('Note generation trigger', owned by lane L2's descriptor) or the first operator PUT would create
 * a SECOND platform row.
 *
 * IDEMPOTENT and CREATE-ONLY for `value`: a re-seed refreshes metadata, never an operator's choice.
 */
import type { CorePrismaClient } from '../../../client';
import { ValueType } from '../../../generated/core-prisma-client/client.js';
import { SEED_USER_IDS, SYSTEM_TENANT_ID } from './00-constants';

const CREATED_BY = SEED_USER_IDS.SUPER_ADMIN;

/** The namespace `SettingsRegistryWriteService` stamps on every registry row. */
const NAMESPACE = 'registry';

export const CONSULTATION_SUMMARY_TRIGGER_SETTING = {
  key: 'consultation.summaryTrigger',
  name: 'Note generation trigger',
  value: 'manual',
  description:
    "TASK-1101: when a consultation's note is generated. 'manual' (platform default) starts no note at stop; the clinician requests it. " +
    "'auto_on_stop' generates it when recording stops. A tenant may set its own; a department may override its tenant.",
} as const;

export const seedConsultationSummaryTriggerSetting = async (client: CorePrismaClient): Promise<void> => {
  const row = CONSULTATION_SUMMARY_TRIGGER_SETTING;
  await client.globalSetting.upsert({
    where: {
      GlobalSetting_tenantId_name_key_unique: {
        tenantId: SYSTEM_TENANT_ID,
        name: row.name,
        key: row.key,
      },
    },
    // Idempotent: refresh code-owned metadata, never the operator-owned `value`.
    update: {
      defaultValue: row.value,
      dataType: ValueType.String,
      description: row.description,
      namespace: NAMESPACE,
    },
    create: {
      tenantId: SYSTEM_TENANT_ID,
      namespace: NAMESPACE,
      name: row.name,
      key: row.key,
      value: row.value,
      defaultValue: row.value,
      dataType: ValueType.String,
      description: row.description,
      locked: false,
      createdBy: CREATED_BY,
    },
  });
  console.log(`  ${NAMESPACE}/${row.key} → ${row.value} on create (existing value preserved)`);
};
