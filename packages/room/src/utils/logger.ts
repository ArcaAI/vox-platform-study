/**
 * @arcaai/room - injectable logger (TASK-1180 FE-5).
 *
 * The audio packages never write to the console on their own. A host that wants their
 * diagnostics calls `setLogger(...)` once (`setLogger(console)` is valid); the default is a no-op.
 * `@arcaai/stt` shares this logger.
 *
 * Contract for callers: pass counts, codes and error NAMES in `context`, never audio, transcript
 * text or a raw server message.
 */

export interface RoomLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

const noop = (): void => {};
const NOOP_LOGGER: RoomLogger = { debug: noop, info: noop, warn: noop, error: noop };

let current: RoomLogger = NOOP_LOGGER;

/** Install the host logger; `null` restores the silent default. */
export function setLogger(logger: RoomLogger | null): void {
  current = logger ?? NOOP_LOGGER;
}

export function getLogger(): RoomLogger {
  return current;
}

/** The name of a caught value, for use in a log context (the message may carry user data). */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
