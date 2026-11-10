// TASK-1168 (OD-2) — whether the platform default (the last tier of every inference chain) may serve a
// tenant. One tenant-wide switch, plus an override per task.
//
// `global-kv`, tenant → SYSTEM → this default, the same lane as `inference.retry.*`, because that is
// the registry lane that cascades by tenant. A tenant admin sets it for its own tenant; a platform
// admin's SYSTEM value is the fallback for a tenant that has no opinion (rule 2).
//
// VALUES:
//   follow            true     OD-2: it starts ON for every tenant, so nothing changes until a
//                              tenant turns it off.
//   follow<Task>      inherit  The task follows the tenant-wide switch. `on` / `off` override it for
//                              that task only.
//
// Only the platform-default tier is affected. The agent's own model, its fallbacks and the tenant's
// own task default always stay in the chain.

import { SettingDescriptor } from '../registry.types';

export const INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY = 'inference.platformDefaults.follow';
export const INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY = 'inference.platformDefaults.followTextGeneration';
export const INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY = 'inference.platformDefaults.followSpeechToText';
export const INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY = 'inference.platformDefaults.followTextToSpeech';

export const PLATFORM_DEFAULTS_OVERRIDES = ['inherit', 'on', 'off'] as const;
export type PlatformDefaultsOverride = (typeof PLATFORM_DEFAULTS_OVERRIDES)[number];

const base = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  category: 'Inference',
} as const;

const oneOfOverrides = (value: unknown) =>
  typeof value === 'string' && (PLATFORM_DEFAULTS_OVERRIDES as readonly string[]).includes(value)
    ? undefined
    : `The override must be one of ${PLATFORM_DEFAULTS_OVERRIDES.join(', ')}.`;

const override = (key: string, task: string): SettingDescriptor => ({
  ...base,
  key,
  dataType: 'enum',
  label: `Use platform defaults for ${task}`,
  description: `Overrides "Use platform defaults when your own choices fail" for ${task}. \`inherit\` follows the hospital-wide switch, \`on\` lets the platform default serve ${task} when every model the hospital chose fails, \`off\` never lets it.`,
  validate: oneOfOverrides,
  default: 'inherit',
});

export const PLATFORM_DEFAULTS_SETTINGS: SettingDescriptor[] = [
  {
    ...base,
    key: INFERENCE_PLATFORM_DEFAULTS_FOLLOW_KEY,
    dataType: 'boolean',
    label: 'Use platform defaults when your own choices fail',
    description:
      "Whether the platform default may serve a request after the agent's model, its fallbacks and the hospital's own task default have all failed or are unavailable. Off: the request fails with PLATFORM_DEFAULTS_OFF instead. Each task can override this.",
    default: true,
  },
  override(INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_GENERATION_KEY, 'text generation'),
  override(INFERENCE_PLATFORM_DEFAULTS_FOLLOW_SPEECH_TO_TEXT_KEY, 'speech-to-text'),
  override(INFERENCE_PLATFORM_DEFAULTS_FOLLOW_TEXT_TO_SPEECH_KEY, 'text-to-speech'),
];
