// TASK-1150 (OD-5, OD-6) — how hard one inference call tries before it fails.
//
// `global-kv`, tenant → SYSTEM → this default, because that is the registry lane that cascades by
// tenant. The ticket's `db-config` is a per-family table lane with no tenant cascade.
//
// VALUES, and what they are based on:
//   maxRetries 3         OD-5, and `retry_handler.MAX_RETRIES`, which is apps/text's hard ceiling.
//   live.maxRetries 1    OD-6. One backoff is about 1.1 s; a second would add 2.2 s to a flush.
//   totalBudgetMs 600 s  Two times `PROVIDER_TIMEOUT_FLOOR_S` (300 s): a call that hangs to the
//                        provider timeout still leaves room for one more attempt or candidate.
//                        Durable runs stay inside the harness `ActivityBudget` (330 s) as well.
//   live.totalBudgetMs 8 s  A fast failure (refused connection, 503) plus one retry and the next
//                        candidate's start fit; it stays under `consultation.realtime.textTimeoutMs`,
//                        which bounds the same HTTP call from the gateway.
//
// The budget gates STARTING an attempt. It never cancels one in flight. A hung endpoint therefore
// costs one provider timeout until its breaker opens, then fails fast and the chain walks on.

import { SettingDescriptor } from '../registry.types';

export const INFERENCE_RETRY_MAX_RETRIES_KEY = 'inference.retry.maxRetries';
export const INFERENCE_RETRY_LIVE_MAX_RETRIES_KEY = 'inference.retry.live.maxRetries';
export const INFERENCE_RETRY_TOTAL_BUDGET_MS_KEY = 'inference.retry.totalBudgetMs';
export const INFERENCE_RETRY_LIVE_TOTAL_BUDGET_MS_KEY = 'inference.retry.live.totalBudgetMs';

/** `apps/text` holds any request to this many retries, so a larger value here would be a lie. */
const RETRY_CEILING = 3;

const wholeNumberIn = (min: number, max: number, what: string) => (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? undefined
    : `${what} must be a whole number from ${min} to ${max}.`;

const base = {
  tier: 'global-kv',
  dataType: 'number',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  category: 'Inference',
} as const;

export const INFERENCE_RETRY_SETTINGS: SettingDescriptor[] = [
  {
    ...base,
    key: INFERENCE_RETRY_MAX_RETRIES_KEY,
    label: 'Inference retries, batch work',
    description:
      'How many times one model is retried after its first attempt on batch work (finalize, batch transcription, workflows) before the next model in the chain starts. 3 means 4 attempts. A request the model rejected outright, or an open circuit breaker, is not retried.',
    validate: wholeNumberIn(0, RETRY_CEILING, 'Retries'),
    default: 3,
  },
  {
    ...base,
    key: INFERENCE_RETRY_LIVE_MAX_RETRIES_KEY,
    label: 'Inference retries, live paths',
    description:
      'How many times one model is retried after its first attempt on a live path (the realtime note, a live transcription session, a speech stream). A stream is only retried before its first token or audio frame.',
    validate: wholeNumberIn(0, RETRY_CEILING, 'Retries'),
    default: 1,
  },
  {
    ...base,
    key: INFERENCE_RETRY_TOTAL_BUDGET_MS_KEY,
    label: 'Inference time limit, batch work (ms)',
    description:
      'How long one batch call may keep starting attempts, across every model in its chain. Once it is spent no new attempt starts and the call fails with that reason. An attempt already running is not cancelled.',
    validate: wholeNumberIn(1000, 3_600_000, 'The time limit'),
    default: 600_000,
  },
  {
    ...base,
    key: INFERENCE_RETRY_LIVE_TOTAL_BUDGET_MS_KEY,
    label: 'Inference time limit, live paths (ms)',
    description:
      'How long one live call may keep starting attempts, across every model in its chain. Once it is spent no new attempt starts and the call fails with that reason. An attempt already running is not cancelled.',
    validate: wholeNumberIn(500, 60_000, 'The time limit'),
    default: 8000,
  },
];
