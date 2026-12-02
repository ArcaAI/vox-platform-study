// TASK-1184 W12 (F-E14-8, lab E-14 r3 2026-11-27) — the GATEWAY's budget for tearing down an STT
// streaming session (`DELETE /internal/streaming/sessions/:id`).
//
// It was the literal `timeout: 30000` in `StreamingSessionService.removeSession`. In E-14 r3, after a
// Postgres primary VM stop, ten sessions' teardowns waited ~61 s on an STT tail flush that was already
// claimed. The gateway gave up at 30 s and parked the removal for retry; STT then handed the teardown
// summary to the abandoned request, the retry got 204, and the ten TranscriptionJob rows stayed
// PROCESSING until the 60-min reaper (`stt.streaming.staleMinutes`).
//
// A teardown budget moves with STT's flush tail (recording upload, store latency), which is exactly
// what a compile-time constant cannot follow (`09-infrastructure-devops.md` §Configuration Tiers, L1).
// Same shape as the session-create budget (`sttStreaming.sessionCreateTimeoutMs`): platform-owned,
// `global-kv`, open-to-default, read per call by the gateway about its own hop, so not `consumedBy`.

import { SettingDescriptor } from '../registry.types';

/** The governed gateway→STT session-teardown budget (ms). */
export const STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY = 'stt.streaming.teardownTimeoutMs';

/** Twice the ~61 s teardown E-14 r3 measured, so a slow tail flush still hands its summary to a live request. */
export const STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT = 120_000;

/** At least 5 s (a healthy teardown is well under 1 s); at most 10 min, past which the reaper is the better answer. */
const TEARDOWN_TIMEOUT_MS_RANGE = { min: 5_000, max: 600_000 } as const;

function teardownTimeoutProblem(value: unknown): string | void {
  const { min, max } = TEARDOWN_TIMEOUT_MS_RANGE;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return `Must be a whole number of milliseconds from ${min} to ${max}.`;
  }
}

export const STT_STREAMING_TEARDOWN_SETTINGS: SettingDescriptor[] = [
  {
    key: STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-owned: it budgets the platform's own gateway→STT hop, not a clinical preference.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // TUNING: an absent row degrades to the code default, never to an outage.
    failMode: 'open-to-default',
    validate: teardownTimeoutProblem,
    category: 'Service Runtime',
    label: 'STT session-teardown timeout (ms)',
    description:
      'How long the gateway waits for `DELETE /internal/streaming/sessions/:id` when a realtime session ends. STT ' +
      'answers that request with the session`s usage summary, which is what closes its job row and bills it, so a ' +
      'budget below STT`s slowest teardown sends the summary to an abandoned request. E-14 measured ~61 s on a slow ' +
      'tail flush while the former hard-coded 30 000 ms gave up. Set it above the slowest teardown you run. ' +
      '5 000–600 000; read on every teardown.',
    default: STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT,
  },
];
