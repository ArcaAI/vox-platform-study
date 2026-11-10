/** TASK-1169 AC-24 — the closed vocabulary names a platform-defaults-off stop. */
import { describe, expect, it, vi } from 'vitest';
import { PlatformDefaultsOffException } from '../../../agent';
import { LivePreSummaryAdapter } from '../../summary/live-pre-summary.adapter';
import { LIVE_DEGRADE_CODES, LIVE_DEGRADE_PLATFORM_DEFAULTS_OFF, TRANSIENT_LIVE_DEGRADE_CODES, degradeCode } from '../degrade-codes';

describe('degradeCode — platform defaults off', () => {
  it('classifies the exception, ahead of the 5xx rule (it is a 503)', () => {
    expect(degradeCode(new PlatformDefaultsOffException('text.generation', 'a'), 'generation_failed')).toBe('platform_defaults_off');
  });

  it('classifies an error that only carries the code in its message or body', () => {
    expect(degradeCode(new Error('503 PLATFORM_DEFAULTS_OFF'), 'pre_summary_failed')).toBe('platform_defaults_off');
    expect(degradeCode({ response: { status: 503, data: { code: 'PLATFORM_DEFAULTS_OFF' } } }, 'generation_failed')).toBe('platform_defaults_off');
  });

  it('is in the vocabulary and is retried like an outage', () => {
    expect(LIVE_DEGRADE_PLATFORM_DEFAULTS_OFF).toBe('platform_defaults_off');
    expect(LIVE_DEGRADE_CODES).toContain('platform_defaults_off');
    expect(TRANSIENT_LIVE_DEGRADE_CODES.has('platform_defaults_off')).toBe(true);
  });
});

describe('AC-27 — the live pre-summary adapter', () => {
  it('reports platform_defaults_off when the walker threw the exception', async () => {
    const summaryService = { generatePreSummary: vi.fn(async () => Promise.reject(new PlatformDefaultsOffException('text.generation', 'a'))) };
    const adapter = new LivePreSummaryAdapter(summaryService as never, undefined);
    await expect(adapter.run({ consultationId: 'c', tenantId: 't', userId: 'u', agentSlug: 's' })).resolves.toEqual({ status: 'degraded', reason: 'platform_defaults_off' });
  });
});
