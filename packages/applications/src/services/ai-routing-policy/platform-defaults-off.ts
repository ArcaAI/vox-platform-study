// TASK-1168 (AC-10, OD-11) — the customer tenants whose EFFECTIVE "follow platform defaults" is off,
// per task. The decision itself is `readFollowPlatformDefaults` (the runtime's own rule); this file
// only feeds it from rows read ONCE for every tenant instead of one registry read per tenant.

import { Logger } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { readFollowPlatformDefaults } from '../agent/inference-policy';
import {
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY,
} from '../settings-registry/descriptors/platform-defaults.descriptors';
import type { PlatformDefaultsOffResponse } from './dto';

const TASKS = ['text.generation', 'stt.transcribe', 'tts.synthesize'] as const;

export const PLATFORM_DEFAULTS_KEYS = [
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY,
  INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY,
];

export interface PlatformDefaultsSettingRow {
  tenantId: string;
  key: string;
  value: string;
}

const logger = new Logger('PlatformDefaultsOff');

/** Stored values are text: `'false'` / `'off'` etc. Booleans arrive as `'true'` / `'false'`. */
function parse(key: string, raw: string): unknown {
  return key === INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY ? raw !== 'false' : raw;
}

export async function computePlatformDefaultsOff(
  tenants: { id: string; name: string }[],
  rows: PlatformDefaultsSettingRow[],
): Promise<PlatformDefaultsOffResponse[]> {
  const stored = new Map(rows.map((row) => [`${row.tenantId}::${row.key}`, row.value]));
  // tenant row → SYSTEM row → descriptor default (the same cascade `TenantSettingsService.resolve` walks).
  const settings = {
    resolveEffective: async (key: string, ctx: { tenantId: string | null }) => {
      const raw = (ctx.tenantId ? stored.get(`${ctx.tenantId}::${key}`) : undefined) ?? stored.get(`${SYSTEM_TENANT_ID}::${key}`);
      if (raw === undefined) return { value: key === INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY ? true : 'inherit' };
      return { value: parse(key, raw) };
    },
  };
  const customers = tenants.filter((tenant) => tenant.id !== SYSTEM_TENANT_ID);
  const out: PlatformDefaultsOffResponse[] = TASKS.map((taskKey) => ({ taskKey, count: 0, tenants: [] }));
  for (const tenant of customers) {
    const verdicts = await Promise.all(TASKS.map((taskKey) => readFollowPlatformDefaults(settings as never, tenant.id, taskKey, logger)));
    verdicts.forEach((follows, i) => {
      if (!follows) out[i]?.tenants.push({ id: tenant.id, name: tenant.name });
    });
  }
  for (const entry of out) entry.count = entry.tenants.length;
  return out;
}
