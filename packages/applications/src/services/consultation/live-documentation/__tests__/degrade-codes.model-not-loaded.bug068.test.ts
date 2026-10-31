/**
 * BUG-068 — on 2026-10-13 every dev promotion restarted LM Studio, and a warm start that ran while it
 * had no model loaded got TEXT's 422 `PROVIDER_INVALID_REQUEST` "No models loaded" (consultation
 * 097f961b18f9, 07:25:18 UTC). That is an outage of the model server, not a verdict about the
 * request, so it classifies as the transient `text_unavailable` (retried once by the warm start)
 * instead of falling through to the terminal fallback.
 */
import { describe, expect, it } from 'vitest';

import { LIVE_DEGRADE_FALLBACK, PRE_SUMMARY_DEGRADE_FALLBACK, TRANSIENT_LIVE_DEGRADE_CODES, degradeCode } from '../degrade-codes';

class HttpError extends Error {
  constructor(
    message: string,
    readonly response?: { status?: number; data?: unknown },
  ) {
    super(message);
    this.name = 'AxiosError';
  }
}

const noModelsLoaded = (data: unknown) => new HttpError('Request failed with status code 422', { status: 422, data });
const MESSAGE =
  "Error code: 400 - {'error': {'message': \"No models loaded. Please load a model in the developer page or use the 'lms load' command.\"}}";

describe('BUG-068 — a model server with no model loaded is an outage', () => {
  it('classifies the provider-4xx envelope and the error_code shape as text_unavailable', () => {
    expect(degradeCode(noModelsLoaded({ detail: { error: MESSAGE, code: 'PROVIDER_INVALID_REQUEST' } }), PRE_SUMMARY_DEGRADE_FALLBACK)).toBe(
      'text_unavailable',
    );
    expect(degradeCode(noModelsLoaded({ error_code: 'PROVIDER_INVALID_REQUEST', detail: MESSAGE }), LIVE_DEGRADE_FALLBACK)).toBe('text_unavailable');
    expect(TRANSIENT_LIVE_DEGRADE_CODES.has('text_unavailable')).toBe(true);
  });

  it('leaves an ordinary invalid request on the fallback', () => {
    expect(
      degradeCode(noModelsLoaded({ detail: { error: 'temperature must be <= 2', code: 'PROVIDER_INVALID_REQUEST' } }), PRE_SUMMARY_DEGRADE_FALLBACK),
    ).toBe(PRE_SUMMARY_DEGRADE_FALLBACK);
  });
});
