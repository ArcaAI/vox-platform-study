/**
 * TASK-1083 — `apps/text` now puts `ttft_ms` (server-measured time to first token) on the usage
 * block of a STREAMED generation. Like `engine_ms` it is omitted when nothing measured it, so the
 * parser must keep "absent" distinct from a measured zero.
 */
import { describe, expect, it } from 'vitest';

import { parseTextUsageDetail } from '../text-usage';

const block = (extra: Record<string, unknown> = {}) => ({
  task_id: 'task-1',
  provider: 'lm-studio',
  model: 'medgemma',
  endpoint_kind: 'openai.chat',
  prompt_tokens: 10,
  completion_tokens: 5,
  total_ms: 900,
  ...extra,
});

describe('parseTextUsageDetail — ttft_ms (TASK-1083)', () => {
  it('reads a measured time to first token', () => {
    expect(parseTextUsageDetail(block({ ttft_ms: 240 }))?.ttftMs).toBe(240);
  });

  it('keeps a measured zero distinct from absent', () => {
    expect(parseTextUsageDetail(block({ ttft_ms: 0 }))?.ttftMs).toBe(0);
    expect(parseTextUsageDetail(block())?.ttftMs).toBeNull();
  });

  it('refuses a negative or non-numeric reading', () => {
    expect(parseTextUsageDetail(block({ ttft_ms: -5 }))?.ttftMs).toBeNull();
    expect(parseTextUsageDetail(block({ ttft_ms: 'soon' }))?.ttftMs).toBeNull();
  });
});
