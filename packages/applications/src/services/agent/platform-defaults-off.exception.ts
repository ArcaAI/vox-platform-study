import { ServiceUnavailableException } from '@nestjs/common';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import type { InferenceTaskKey } from './inference-chain';

/** The structured log reason that goes with {@link PlatformDefaultsOffException} (TASK-1168 AC-4). */
export const PLATFORM_DEFAULTS_OFF_REASON = 'platform-defaults-off';

/**
 * TASK-1168 (OD-2, AC-4) — the chain ran out, and the platform default was not in it because the
 * tenant's "Follow platform defaults" switch is off for this task. Every candidate the tenant allows
 * failed, or none was left to try.
 *
 * 503, like any other "nothing could serve this", but with its own stable `code` so the caller is
 * told the cause instead of a generic unavailable: the tenant admin can fix it by turning the switch
 * back on for the task. Only raised when the switch actually left the tier out; with the switch on,
 * the old refusal stands.
 */
export class PlatformDefaultsOffException extends ServiceUnavailableException {
  readonly taskKey: InferenceTaskKey;

  constructor(taskKey: InferenceTaskKey, agentSlug: string, cause?: unknown) {
    super(
      {
        code: PLATFORM_DEFAULTS_OFF,
        reason: PLATFORM_DEFAULTS_OFF_REASON,
        taskKey,
        message:
          `No model could serve agent '${agentSlug}' for ${taskKey}, and platform defaults are off for this task, so the platform default was not tried. ` +
          'Turn "Use platform defaults" on for this task, or add a model that can serve it.',
      },
      cause === undefined ? undefined : { cause },
    );
    this.taskKey = taskKey;
  }
}
