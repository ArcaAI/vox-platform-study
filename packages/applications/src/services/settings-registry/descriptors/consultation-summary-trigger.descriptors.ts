// TASK-1101 — when a consultation's note is written: on an explicit request (`manual`, the platform
// default, owner OD-1 2026-10-31) or as soon as recording stops (`auto_on_stop`, the pre-1101
// behaviour).
//
// Resolution is department → tenant → SYSTEM → this code default, and it is STAMPED on the
// consultation when it is first opened (`metadata.summaryTrigger`), so a value changed mid-visit
// does not apply to a visit already open. The department layer is the nullable
// `Department.summaryTrigger` column (OD-2a), not a registry row: the registry has no department
// scope. `SummaryTriggerService` (`consultation/summary-trigger/`) walks the cascade.
//
// The SYSTEM row is seeded by `seed/11e-consultation-summary-trigger-setting.ts`, whose `name` MUST
// equal `label` below verbatim (pinned by `consultation-summary-trigger.descriptor.test.ts`).
import { SettingDescriptor } from '../registry.types';
import { CONSULTATION_PIPELINE_CATEGORY } from './consultation-gates.descriptors';

export const CONSULTATION_SUMMARY_TRIGGER_KEY = 'consultation.summaryTrigger';

/** The registry vocabulary (the Department column spells the same two values `MANUAL` / `AUTO_ON_STOP`). */
export type ConsultationSummaryTriggerMode = 'manual' | 'auto_on_stop';

export const CONSULTATION_SUMMARY_TRIGGER_MODES: readonly ConsultationSummaryTriggerMode[] = ['manual', 'auto_on_stop'];

/** OD-1 (owner, 2026-10-31): every tenant flips to manual; no tenant rows are written. */
export const CONSULTATION_SUMMARY_TRIGGER_DEFAULT: ConsultationSummaryTriggerMode = 'manual';

export function isConsultationSummaryTriggerMode(value: unknown): value is ConsultationSummaryTriggerMode {
  return value === 'manual' || value === 'auto_on_stop';
}

export const CONSULTATION_SUMMARY_TRIGGER_SETTINGS: SettingDescriptor[] = [
  {
    key: CONSULTATION_SUMMARY_TRIGGER_KEY,
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Note generation trigger',
    description:
      "When a consultation's note is generated. 'manual' (the platform default): stopping a recording finalises the transcript " +
      "only, and the note is written when the clinician requests it. 'auto_on_stop': the note is written as soon as recording " +
      'stops. A tenant may set its own value and a department may override its tenant. The value is fixed on a consultation ' +
      'when it is first opened, so a change applies to consultations opened after it.',
    default: CONSULTATION_SUMMARY_TRIGGER_DEFAULT,
    validate: (value: unknown) => (isConsultationSummaryTriggerMode(value) ? undefined : "must be 'manual' or 'auto_on_stop'"),
  },
];
