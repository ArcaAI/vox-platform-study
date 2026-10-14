/**
 * How long the gateway's completion watcher stays attached to a consultation's GOVERNING run.
 *
 * A standalone run has its own fixed ceiling. A consultation's governing run does not end on a
 * clock of its own: it can wait on a clinician (a review gate, a guardrail hold) for as long as the
 * consultation stays open. So the watcher follows the consultation's auto-close instead — it stays
 * until the tenant's `consultation.autoClose` policy would close the consultation, plus a grace
 * window that covers the sweep's cadence, and is recomputed while it waits so new activity on the
 * consultation pushes the deadline out. A closed consultation keeps it only for the grace window.
 *
 * The absolute backstop is the longest idle window a tenant may configure plus the grace, measured
 * from when the watcher attached: no policy and no amount of activity keeps one watcher alive past
 * it. A run still going after that is picked up again by the reconcile pass (boot and sweep tick).
 */
import {
  CONSULTATION_AUTO_CLOSE_KEY,
  CONSULTATION_AUTO_CLOSE_MAX_IDLE_MINUTES,
  resolveAutoClosePolicy,
} from '../settings-registry/descriptors/consultation-lifecycle.descriptors';
import {
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT,
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY,
  isValidTimeZone,
} from '../settings-registry/descriptors/consultation-appointment-day.descriptors';
import { computeAutoCloseAt } from './encounter/lifecycle-view';

const MS_PER_MINUTE = 60_000;

/** Time after the auto-close moment the watcher keeps listening (the sweep runs every 15 minutes by default). */
export const GOVERNING_RUN_WATCH_GRACE_MS = 30 * MS_PER_MINUTE;

/** The longest one watcher may stay attached: the maximum idle window (7 days) plus the grace. */
export const GOVERNING_RUN_WATCH_BACKSTOP_MS = CONSULTATION_AUTO_CLOSE_MAX_IDLE_MINUTES * MS_PER_MINUTE + GOVERNING_RUN_WATCH_GRACE_MS;

/** The settings the deadline reads, resolved for the run's tenant (tenant, then platform default). */
export const GOVERNING_RUN_WATCH_SETTING_KEYS = Object.freeze({
  autoClose: CONSULTATION_AUTO_CLOSE_KEY,
  timeZone: CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY,
});

export interface GoverningRunWatchDeadlineInput {
  /** The raw `consultation.autoClose` value; anything invalid serves the platform default policy. */
  autoClose: unknown;
  /** The raw `consultation.appointmentDay.timeZone` value; anything invalid reads as UTC. */
  timeZone: unknown;
  lastActivityAt: Date;
  /** Set when the consultation is already closed. */
  closedAt: Date | null;
  now: Date;
  /** When this watcher attached; the backstop is measured from here. */
  watchStartedAt: Date;
}

/**
 * The moment the watcher stops listening for a consultation's governing run. Pure.
 *
 * Open consultation: the auto-close moment (`computeAutoCloseAt`) plus the grace. Closed
 * consultation: the close plus the grace. Never later than the backstop.
 */
export function governingRunWatchDeadline(input: GoverningRunWatchDeadlineInput): Date {
  const backstop = input.watchStartedAt.getTime() + GOVERNING_RUN_WATCH_BACKSTOP_MS;
  let closesAt: number;
  if (input.closedAt) {
    closesAt = input.closedAt.getTime();
  } else {
    const policy = resolveAutoClosePolicy(input.autoClose);
    const timeZone = isValidTimeZone(input.timeZone) ? input.timeZone : CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT;
    const at = computeAutoCloseAt(policy, { lastActivityAt: input.lastActivityAt, now: input.now, timeZone });
    closesAt = at ? at.getTime() : input.lastActivityAt.getTime() + policy.idleMinutes * MS_PER_MINUTE;
  }
  return new Date(Math.min(closesAt + GOVERNING_RUN_WATCH_GRACE_MS, backstop));
}
