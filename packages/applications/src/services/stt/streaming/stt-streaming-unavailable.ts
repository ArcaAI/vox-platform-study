import { ServiceUnavailableException } from '@nestjs/common';

/**
 * The `detail.type` `apps/stt` answers a session create with while its streaming module is
 * not started (`STREAMING_UNAVAILABLE_TYPE` in `apps/stt/src/stt/streaming/api/routes.py`).
 * The gateway reads this, never the English text beside it. The other two 503 causes on that
 * route ("At capacity", "Draining") stay plain strings.
 */
export const STT_STREAMING_UNAVAILABLE_TYPE = 'streaming-module-unavailable';

/** The `code` the gateway puts in its own error body for that cause. */
export const STT_STREAMING_UNAVAILABLE_CODE = 'STT_STREAMING_UNAVAILABLE';

/** Whether an STT 503 `detail` says "the streaming module is not started". */
export function isSttStreamingUnavailable(detail: unknown): boolean {
  return typeof detail === 'object' && detail !== null && (detail as { type?: unknown }).type === STT_STREAMING_UNAVAILABLE_TYPE;
}

/**
 * Live transcription cannot start because `apps/stt` is up but its streaming module is not
 * (it keeps retrying). A 503 like "at capacity", but a different cause with different words:
 * waiting a few seconds helps here, and nobody should read it as the platform being full.
 * `Retry-After` is set on every gateway 503 by `ExceptionInterceptor`.
 */
export class SttStreamingUnavailableException extends ServiceUnavailableException {
  constructor() {
    super({
      statusCode: 503,
      code: STT_STREAMING_UNAVAILABLE_CODE,
      message: 'Live transcription is temporarily unavailable. The speech service is still starting; please retry in a few seconds.',
    });
  }
}
