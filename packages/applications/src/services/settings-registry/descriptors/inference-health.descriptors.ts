// TASK-1166 AC-D7 — the scheduled provider health probe: how often, how long one probe may take,
// how many run at once, and what counts as DEGRADED.
//
// `global-kv`, platform scope only: ONE job serves every tenant, so there is no tenant opinion to
// cascade, and the keys do not ride the Python effective-config pull. They are read by
// `ProviderHealthService.getConfig()` through `IAppSettingsService`, with the defaults in
// `provider-health.constants.ts` (the descriptors and the service share that one module, so the
// two cannot disagree). No seed row: a missing row degrades to the default (`open-to-default`),
// which is the intended value.
//
// NOT a kill-switch. Switching `inference.health.enabled` off stops a MEASUREMENT (the health
// column stops updating); it enforces nothing, so it defaults ON like `inference.readiness.enabled`.

import { SettingDescriptor } from '../registry.types';
import { INFERENCE_HEALTH_DEFAULTS, INFERENCE_HEALTH_KEYS } from '../../ai-provider-connection/health/provider-health.constants';

const wholeNumberIn = (min: number, max: number, what: string) => (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? undefined
    : `${what} must be a whole number from ${min} to ${max}.`;

const base = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'GlobalSetting',
  globalOnly: true,
  failMode: 'open-to-default',
  category: 'Inference',
} as const satisfies Partial<SettingDescriptor>;

export const INFERENCE_HEALTH_SETTINGS: SettingDescriptor[] = [
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.enabled,
    dataType: 'boolean',
    label: 'Provider health probe enabled',
    description:
      'Runs the scheduled probe of every enabled connection that has a base URL, built-in and tenant endpoints alike, and stores the result for the Inference activity screen. Off stops the probe and leaves the last stored status in place.',
    default: INFERENCE_HEALTH_DEFAULTS.enabled,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.probeIntervalSeconds,
    dataType: 'number',
    label: 'Provider health probe interval (seconds)',
    description:
      'How often the health probe runs. Each run sends one request to every connection with a base URL, tenant endpoints included, so a very short interval is traffic to customers’ servers.',
    validate: wholeNumberIn(30, 86_400, 'The interval'),
    default: INFERENCE_HEALTH_DEFAULTS.probeIntervalSeconds,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.probeTimeoutMs,
    dataType: 'number',
    label: 'Provider health probe time limit (ms)',
    description:
      'How long the sweep waits for one connection’s probe before it records a timeout and moves on. The probe has its own 5 s request timeout; this bounds what that cannot (name resolution, key decryption).',
    validate: wholeNumberIn(1_000, 60_000, 'The time limit'),
    default: INFERENCE_HEALTH_DEFAULTS.probeTimeoutMs,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.concurrency,
    dataType: 'number',
    label: 'Provider health probes in parallel',
    description: 'How many connections one sweep probes at the same time.',
    validate: wholeNumberIn(1, 32, 'The number of parallel probes'),
    default: INFERENCE_HEALTH_DEFAULTS.concurrency,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.windowMinutes,
    dataType: 'number',
    label: 'Degraded window (minutes)',
    description: 'How far back the attempt error rate is measured when deciding whether a reachable connection is DEGRADED.',
    validate: wholeNumberIn(1, 1_440, 'The window'),
    default: INFERENCE_HEALTH_DEFAULTS.windowMinutes,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.degradedErrorRate,
    dataType: 'number',
    label: 'Degraded error rate (fraction)',
    description:
      'A reachable connection is DEGRADED when more than this fraction of its attempts in the window failed (errors and timeouts; cancelled attempts do not count). 0.2 means one in five.',
    validate: (value: unknown) =>
      typeof value === 'number' && value > 0 && value <= 1 ? undefined : 'The error rate must be a number above 0 and at most 1.',
    default: INFERENCE_HEALTH_DEFAULTS.degradedErrorRate,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.degradedMinAttempts,
    dataType: 'number',
    label: 'Degraded minimum attempts',
    description:
      'Fewer attempts than this in the window is no evidence, so a connection with a handful of attempts is never marked DEGRADED on its error rate.',
    validate: wholeNumberIn(1, 10_000, 'The minimum'),
    default: INFERENCE_HEALTH_DEFAULTS.degradedMinAttempts,
  },
  {
    ...base,
    key: INFERENCE_HEALTH_KEYS.engineDegradedAfterFailures,
    dataType: 'number',
    label: 'Engine degraded after failures',
    description:
      'Consecutive failed probes of a registered inference engine before it is marked DEGRADED (and refused by routing). One successful probe marks it HEALTHY again.',
    validate: wholeNumberIn(1, 100, 'The failure count'),
    default: INFERENCE_HEALTH_DEFAULTS.engineDegradedAfterFailures,
  },
];
