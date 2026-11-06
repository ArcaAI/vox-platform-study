// Consultation-pipeline enforcement gates — `global-kv` kill-switches.
//
// The two `@OnEvent(ContextAdded)` consumers that hang off the consultation
// pipeline — `LoopContextSignalService` and `OcrEnrichmentProcessor` — each
// carry an on/off gate. Both were plain `process.env`-backed flags read ONCE in
// their constructor, which violates the two load-bearing statements of
// `.claude/rules/09-infrastructure-devops.md` §Configuration Tiers:
//
//   • the BOOTSTRAP FLOOR — a variable stays in `env` only if it is required to
//     REACH THE DATABASE or AUTHENTICATE TO VAULT. Neither gate is;
// • env vars are IMMUTABLE for the process lifetime, so anything
//     that must change without a restart is not an env var. A kill-switch that
// needs a redeploy is a build flag, not a kill-switch.
//
// Both keys therefore live in `GlobalSetting` (`global-kv`), are resolved at
// CALL time through `TenantSettingsService.resolvePlatform`, and propagate on
// the existing `app-settings:invalidate` channel — no second flag store, no
// second invalidation contract (the settled `redis-flag` decision, recorded in
// `feature-flags.descriptors.ts`).
//
// KILL-SWITCH POLARITY. Both are ENFORCEMENT/engine gates that ship OFF, not
// PROTECTIONS that ship ON, so both are `killSwitch: true` and both default
// `false` — `SettingsRegistry.killSwitches()` refuses assembly otherwise, and
// `EffectiveSettingsModule.onModuleInit` refuses BOOT.
//
// NO ENV BOOTSTRAP FALLBACK — deliberately, and unlike `platform-knobs.descriptors.ts`.
// That file keeps `<KEY>` as a documented first-boot fallback because its knobs
// have non-trivial defaults a fresh database would otherwise lose. These two do
// not: absence resolves to OFF, which is both the safe answer and the answer the
// descriptor already declares, so an env read could only ever re-introduce the
// immutability defect it exists to remove. There is also nothing to preserve —
// `OCR_ENABLED` and `HARNESS_LOOP_ENABLED` appear in NEITHER `.env.sample` NOR
// `turbo.json#globalEnv`, so neither was ever settable through the supported
// config path in any HOPE environment (see the audit table).

/**
 * the consultation loop's PLATFORM EMERGENCY STOP.
 *
 * REPLACES `harness.loop.enabled`, and the polarity flip is the whole point.
 *
 * WHAT WENT WRONG WITH THE OLD KEY. It tried to be two things at once —
 * commercial eligibility AND an operational stop — and the two want opposite
 * fail-safe defaults, which is exactly the defect it shipped with:
 *
 *   descriptor default `false` (the kill-switch invariant: never ship armed)
 *   seeded row value `'true'` (the product requirement: on for day 1)
 *
 * Those two disagree, and nothing reconciles them. Worse, they disagree
 * SILENTLY in the direction that matters: `packages/database/migrate.sh`
 * defaults `RUN_SEED=none`, and `hope-v2-dev` explicitly pins it to `"none"`
 * (owner decision 2026-08-09), so the row that carries the real intent is never
 * re-asserted. An environment that never seeds — or one seeded before the row
 * existed — resolves the code default and runs no loop, with no signal that the
 * intended answer was the opposite.
 *
 * THE FIX IS TO SEPARATE THE TWO CONCERNS AND GIVE EACH ITS OWN DEFAULT.
 * Eligibility is now the tenant's SUBSCRIPTION ENTITLEMENT
 * (`ResolvedFeatures.agenticLoop`, resolved tenant-plan → platform matrix from
 * the database — owner decision 2026-08-17 row 705). What is left here is a
 * pure operational device, and with NEGATIVE polarity its fail-safe default and
 * the day-1 product requirement finally agree:
 *
 *   default `false` = no emergency in progress = entitled tenants run
 *   set `true` = stop every loop, platform-wide, no redeploy
 *
 * So there is nothing left to seed, and nothing left to disagree about. The
 * `killSwitch: true` classification is retained and honest: the switch still
 * ships DISARMED, which is what `SettingsRegistry.killSwitches()` enforces.
 *
 * COMPOSITION RULE (pinned by `loop/__tests__/loop-entitlement-gate.test.ts`):
 *
 *     signals(tenant) ⇔ entitlement(tenant).agenticLoop AND NOT emergencyStop
 *
 * The stop can only ever SUBTRACT. Engaging it stops an entitled tenant;
 * disengaging it never grants an unentitled one.
 */
export const HARNESS_LOOP_EMERGENCY_STOP_KEY = 'harness.loop.emergencyStop';

/** `GlobalSetting` key for the server-side OCR-enrichment gate. */
export const CONSULTATION_OCR_ENABLED_KEY = 'consultation.ocr.enabled';

/**
 *  — the ONE breaking precondition in the session
 * state-machine rollout: `PRIMED → RECORDING` is enforced only when this
 * gate is ON. Default OFF so no existing SDK/admin-console caller (none of
 * which call `POST :id/prime` yet) is broken on deploy; OFF logs the
 * would-be violation and proceeds, ON enforces (409 on `recording/start`
 * without a prior `prime`). Deleted once makes `prime` the
 * consent checkpoint end-to-end.
 */
/** @deprecated No consumer since the auto-close policy. Kept for one release. */
export const CONSULTATION_REQUIRE_PRIMED_BEFORE_RECORDING_KEY = 'consultation.state.requirePrimedBeforeRecording';

/**
 *  — general session-idleness timeout, in
 * minutes, consulted by the scheduled sweep (`ConsultationTimeoutSweepService`)
 * that transitions stale sessions to `CLOSED_INCOMPLETE`. NOT a kill-switch
 * (no on/off semantics) — a tuning knob, `failMode: open-to-default` so an
 * absent value never stalls the sweep. Documented default 1440 (24h),
 * provisional.
 */
/** @deprecated No consumer since the auto-close policy (`consultation.autoClose`). Kept for one release. */
export const CONSULTATION_SESSION_TIMEOUT_MINUTES_KEY = 'consultation.state.sessionTimeoutMinutes';

/**
 * ( mechanism) — cron cadence for
 * `ConsultationTimeoutSweepService`'s own tick, i.e. how OFTEN the sweep
 * checks for stale sessions (distinct from `..sessionTimeoutMinutes` above,
 * which is HOW STALE a session must be). Mirrors the `audit-retention.cron` /
 * `agentic.trajectory.cron` shape of the other self-scheduling workers. NOT a
 * kill-switch — a tuning knob, `failMode: open-to-default`. Default every 15
 * minutes, a conservative cadence relative to the 24h default staleness
 * window.
 */
export const CONSULTATION_SESSION_TIMEOUT_SWEEP_CRON_KEY = 'consultation.state.sessionTimeoutSweep.cron';

/**
 *  — the RECORDING leg of the sweep (TASK-932 OD-9). A
 * `RECORDING` row whose `updatedAt` is older than this window AND holds no
 * `consultation:live-summary:{id}:lock` key is genuinely orphaned (the
 * capturing tab/browser is gone, not merely between chunks): the sweep stops
 * it through the real client path, `ConsultationService.stopRecording`,
 * landing it in `DRAINING` — where `..sessionTimeoutMinutes` (the OTHER
 * window, M) eventually takes over. A row that still holds the lock is left
 * alone; the two signals (age AND absent lock) are both required. NOT a
 * kill-switch (no on/off semantics) — a tuning knob, `failMode:
 * open-to-default`. Documented default 30 minutes (OD-9: N = 30).
 */
export const CONSULTATION_RECORDING_STALE_MINUTES_KEY = 'consultation.state.recordingStaleMinutes';

/**
 * BUG-103 (OD-3) — how long a PAUSED consultation may sit with no activity before the sweep stops
 * and drains it through the same path as a clinician's Stop. 0 turns this leg off.
 */
export const CONSULTATION_PAUSED_AUTO_STOP_MINUTES_KEY = 'consultation.state.pausedAutoStopMinutes';

/**
 * BUG-103 (OD-3) — the hard ceiling on one encounter's recording, for a client that keeps sending
 * heartbeats so the activity window never elapses. 0 turns this leg off.
 */
export const CONSULTATION_RECORDING_MAX_MINUTES_KEY = 'consultation.state.recordingMaxMinutes';

/**
 * TASK-972 Lane 8 (OD-6) — how long a consultation may sit in `PENDING_REVIEW`
 * with no clinician activity before the sweep transitions it to `TIMED_OUT`.
 *
 * WHY `TIMED_OUT` AND NOT `CLOSED_INCOMPLETE`, which is what every other
 * timeout leg targets. `TIMED_OUT → SIGNED` is a legal edge and
 * `SummaryService.approveSummary` already accepts `TIMED_OUT` as a predecessor
 * of `SIGNED` ("the clock never signs, a human still can"), so a clinician who
 * comes back hours later still signs, still closes, and still yields the
 * `(AI draft, clinician-edited)` training pair the ticket exists to capture.
 * `CLOSED_INCOMPLETE` ends the session (a late sign-off can still sign it since TASK-1001 wave 5,
 * but only a clinician's approve reaches `SIGNED`; nothing else leaves it but `REOPENED`).
 *
 * `PENDING_REVIEW` is the state a real stranded consultation was measured in on
 * `hope-v2-dev` (29.4 h, README §2b) and it was the one state NOTHING in the
 * platform could clear: the general sweep excludes it by design, and the
 * narrower gate-SLA path (`HarnessInternalService.recordEscalation`) only fires
 * when the harness reports a terminal gate abandon, which a Substrate-B
 * consultation never does. This leg is the backstop for that.
 *
 * NOT a kill-switch (no on/off semantics) — a tuning knob,
 * `failMode: open-to-default`. Default 120 minutes (2 h, OD-6).
 */
/** @deprecated No consumer since the auto-close policy. Kept for one release. */
export const CONSULTATION_REVIEW_TIMEOUT_MINUTES_KEY = 'consultation.state.reviewTimeoutMinutes';

/**
 * TASK-972 Lane 8 (OD-7) — how long a consultation may sit in `OPEN` before the
 * sweep transitions it to `CLOSED_INCOMPLETE`.
 *
 * `OPEN` was STRUCTURALLY UNCLOSABLE until Lane 7 added the
 * `OPEN → CLOSED_INCOMPLETE` matrix edge: its only outgoing edge was
 * `OPEN → PRIMED`, so neither a manual `POST :id/close` nor any sweep could
 * ever clear a consultation abandoned before recording began (the ALaaS
 * orphan path — a browser that vanishes without sending `stop` — lands here).
 *
 * Unlike the `PENDING_REVIEW` leg above, this target is NOT recoverable
 * (`CLOSED_INCOMPLETE` leaves only by `REOPENED`, or a clinician approve → `SIGNED`), so the eligibility test carries a
 * SECOND signal: `ConsultationRepository.findIdleOpen` additionally requires
 * that no `ContextItem` was created inside the window. `ContextService` only
 * READS the consultation row, so adding a case note or an attachment does not
 * bump `Consultation.updatedAt` — age alone would close a consultation a
 * clinician is still loading context into. Same two-signal rule the RECORDING
 * leg already applies (age AND an absent live-summary lock).
 *
 * NOT a kill-switch — a tuning knob, `failMode: open-to-default`. Default 120
 * minutes (2 h, OD-6/OD-7), live-tunable: it is a `GlobalSetting`, so the
 * window can be widened with no redeploy if real abandonment data says 2 h is
 * too aggressive.
 */
/** @deprecated No consumer since the auto-close policy. Kept for one release. */
export const CONSULTATION_OPEN_TIMEOUT_MINUTES_KEY = 'consultation.state.openTimeoutMinutes';

/**
 * the PER-TENANT rollout flag for the realtime GRAPH EXECUTOR.
 *
 * The live flush historically ran a hardcoded 11-step sequence for every
 * recording session regardless of what the tenant had authored.
 * replaces that with a walk over a compiled realtime lane — the highest-volume
 * internal hop in the platform, re-anchoring every annotation offset and
 * introducing per-section concurrency. So it lands behind a flag, and the legacy
 * path stays executable until trajectory parity is proven on the same transcript.
 *
 * WHY `maxScope: 'tenant'` AND NOT `globalOnly`, unlike the two switches above.
 * They are platform EMERGENCY STOPS — one operator action for the whole
 * deployment. This is a ROLLOUT gate, and a rollout that can only be all-or-
 * nothing is not a rollout: the whole point is to enable one tenant, compare its
 * trajectories against the legacy engine, and only then widen. A row planted
 * under a tenant therefore SHOULD govern it, which is exactly what the scope
 * cascade already does (`system` row OFF, one `tenant` row ON).
 *
 * Defaults OFF, so `killSwitch: true` is honest: absence resolves to the legacy
 * engine, which is both the fail-safe answer and today's behaviour.
 */
export const CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY = 'consultation.realtime.graphExecutor.enabled';

/**
 * Code defaults — the last fallback in the cascade, and the single source of
 * truth shared by the descriptors and their consumers. Kill-switches default
 * OFF (fail-safe default; a kill-switch must not require a redeploy).
 */
export const CONSULTATION_GATE_DEFAULTS = {
  // `false` = no emergency in progress. Disarmed, and therefore not a veto.
  [HARNESS_LOOP_EMERGENCY_STOP_KEY]: false,
  [CONSULTATION_OCR_ENABLED_KEY]: false,
  [CONSULTATION_REQUIRE_PRIMED_BEFORE_RECORDING_KEY]: false,
  [CONSULTATION_SESSION_TIMEOUT_MINUTES_KEY]: 1440,
  [CONSULTATION_SESSION_TIMEOUT_SWEEP_CRON_KEY]: '*/15 * * * *',
  [CONSULTATION_RECORDING_STALE_MINUTES_KEY]: 30,
  [CONSULTATION_PAUSED_AUTO_STOP_MINUTES_KEY]: 60,
  [CONSULTATION_RECORDING_MAX_MINUTES_KEY]: 240,
  // TASK-972 Lane 8 (OD-6 / OD-7) — the two stranding states, each 2 h.
  [CONSULTATION_REVIEW_TIMEOUT_MINUTES_KEY]: 120,
  [CONSULTATION_OPEN_TIMEOUT_MINUTES_KEY]: 120,
  [CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY]: false,
} as const;
