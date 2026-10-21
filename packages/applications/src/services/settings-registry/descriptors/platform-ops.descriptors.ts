// Platform-operations descriptors (the orphaned keys).
//
// These three families were already live `global-kv` settings — their consuming
// services read them through `IAppSettingsService.getValueWithDefault` — but
// none of them was CATALOGED, so they were invisible to
// `GET /admin/settings/catalog` and unreachable through any write surface.
//
// Registering them changes ZERO runtime behaviour: every `default` below is
// transcribed verbatim from the consuming service's own fallback constant, so
// a read that misses the DB resolves to exactly the value it resolves to today.
// The registry lane merely makes them discoverable and writable.
//
// Sources of truth for the defaults:
//   - rate-limit.* `rate-limit/rate-limit.constants.ts`
//   - audit-retention.* `audit-retention/audit-retention.service.ts`
//   - agentic.trajectory.* `agent-trajectory-retention/agent-trajectory-retention.service.ts`

// Every descriptor here is `failMode: 'open-to-default'`: these are
// schedules, retention windows and enable-flags, so a control-plane miss must
// resolve to the SAME code default the consuming service already falls back to.
// Fail-closed would turn an unwritten row into a broken sweep or a lifted
// throttle — strictly worse than the status quo these descriptors transcribe.

import { SettingDescriptor } from '../registry.types';

export const PLATFORM_OPS_SETTINGS: SettingDescriptor[] = [
  // ── TASK-1047 governed-prompt registry ───────────────────────────────────
  {
    key: 'governedPrompt.screenTimeoutMs',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Governed-prompt screening timeout (ms)',
    description:
      'Upper bound on one authoring-time guardrail screen of a prompt piece (approve, publish, promote-to-system, backfill). A timeout is UNAVAILABLE: the piece is not registered (fail closed) and its calls keep the full per-call screening path.',
    default: 120000,
  },
  {
    key: 'governedPrompt.injectionBlocking',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Governed prompts: injection flag blocks authoring',
    description:
      'Whether an injection/jailbreak flag from guardrail refuses an authored prompt (publish/approve) or is recorded as an advisory. Off by default (owner decision 2026-10-06): the current classifier false-flags clinical instruction text. Turn on once a better-calibrated injection model is approved.',
    default: false,
  },
  {
    key: 'governedPrompt.backfillInitialDelayMs',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Governed-prompt backfill, boot delay (ms)',
    description:
      'How long the gateway waits after boot before screening un-governed published prompts. 0 (the default, TASK-1079 r17) starts at once, so the screened-prompt store is warm before traffic; raise it only to let a cold NLP finish loading its models first. A source left UNAVAILABLE is retried per governedPrompt.backfillRetryMinMs.',
    default: 0,
  },
  {
    key: 'governedPrompt.backfillRetryMinMs',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Governed-prompt backfill retry, first delay (ms)',
    description:
      'After a registry backfill pass leaves sources UNAVAILABLE (guardrail or NLP briefly down), the next pass for just those sources runs after this delay, doubling per retry up to governedPrompt.backfillRetryMaxMs. A FAIL verdict is never retried automatically.',
    default: 30000,
  },
  {
    key: 'governedPrompt.backfillRetryMaxMs',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Governed-prompt backfill retry, maximum delay (ms)',
    description: 'Cap of the exponential backoff between registry backfill retry passes (clamped up to the first delay).',
    default: 900000,
  },

  // ── Rate limiting ────────────────────────────────────────────────────────
  {
    key: 'rate-limit.enabled',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Rate limiting enabled',
    description:
      'Master switch for tiered request rate limiting. NOTE: this is a PROTECTION-ENABLE flag and ' +
      'therefore defaults ON — the opposite polarity to an enforcement kill-switch. It is deliberately ' +
      'NOT marked `killSwitch`, because the registry governance invariant requires kill-switches to ' +
      'default OFF (fail-safe rollout) and turning this OFF REMOVES a protection rather than disabling ' +
      'an enforcement path. Disabling it lifts all request throttling.',
    // Matches RATE_LIMIT_GLOBAL_ENABLED_DEFAULT.
    default: true,
  },

  // ── Audit-log retention ──────────────────────────────────────────────────
  {
    key: 'audit-retention.enabled',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    killSwitch: true,
    label: 'Audit retention sweep enabled',
    description: 'Enables the scheduled audit-log retention purge. Fail-safe: defaults OFF.',
    default: false,
  },
  {
    key: 'audit-retention.cron',
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Audit retention schedule',
    description: 'Cron expression for the audit-log retention sweep.',
    default: '0 3 * * *',
  },
  {
    key: 'audit-retention.retention-days',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Audit retention window (days)',
    description: 'Audit-log rows older than this are purged by the sweep.',
    default: 365,
  },
  {
    key: 'audit-retention.batch-size',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Audit retention batch size',
    description: 'Rows deleted per batch by the retention sweep.',
    default: 1000,
  },
  {
    key: 'audit-retention.max-batches-per-run',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Audit retention max batches per run',
    description: 'Upper bound on batches processed in a single sweep, bounding its runtime.',
    default: 1000,
  },

  // ── Agent-trajectory retention ───────────────────────────────────────────
  {
    key: 'agentic.trajectory.enabled',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    killSwitch: true,
    label: 'Agent trajectory retention enabled',
    description: 'Enables the scheduled agent-trajectory retention purge. Fail-safe: defaults OFF.',
    default: false,
  },
  {
    key: 'agentic.trajectory.cron',
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Agent trajectory retention schedule',
    description: 'Cron expression for the agent-trajectory retention sweep.',
    default: '0 4 * * *',
  },
  // ── Agent golden-library template resync ────
  // ── Origin (CORS) enforcement ────────────────────────────────────────────
  //
  // The ONE switch that decides whether any of the origin machinery
  // enforces. Unlike its neighbours above, this key was not transcribed from an
  // existing service fallback — its DEFAULT IS THE PLATFORM POSTURE. No row is
  // seeded for it — the descriptor default is the value on a fresh database,
  // and the registry write lane creates the row when an operator first sets it.
  //
  // This originally defaulted OFF (permissive: every origin admitted)
  // on an explicit owner directive. That directive was reversed — "no
  // default is off" — so the default below is now `true`: enforcing, out of
  // the box, in every environment including a fresh local `pnpm setup:dev`,
  // with no row present and no opt-in step. This is safe ONLY because
  // the SYSTEM allowed-origin rows are unconditional bootstrap data
  // (`seed/11b-tenant-allowed-origins.ts`, no longer `RUN_SEED`-gated) — an
  // unseeded environment would otherwise refuse every browser origin with no
  // escape hatch.
  //
  // WHY IT IS NOT `killSwitch: true`. The `killSwitch` invariant
  // (`SettingsRegistry.killSwitches()`) requires a DEFAULT-OFF value (fail-safe
  // rollout: an enforcement/engine gate ships OFF so a bad rollout degrades to
  // the previous behaviour) — and would now reject this descriptor outright,
  // since it defaults `true`. That is not incidental: this is a
  // PROTECTION-ENABLE flag, not a rollout gate — turning it off REMOVES a
  // protection rather than disabling a newly-added enforcement path. Same
  // reasoning, and now also the same default polarity, as `rate-limit.enabled`
  // above (both default `true`; unlike a kill-switch, `false` is the state that
  // needs justifying, not `true`).
  {
    key: 'origin.enforcementEnabled',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    // `failMode: 'open-to-default'` is unchanged, but its
    // consequence inverts with the default below. Previously
    // "fails open" meant an unreadable control plane fell back to permissive —
    // the comment here used to argue that was the only acceptable outcome,
    // because failing the other way would turn a settings outage into a
    // platform-wide browser outage. With `default: true`, the SAME mechanism
    // now fails INTO enforcement: a settings-read failure refuses browser
    // origins that are not in the (bootstrap-seeded) allow-list, rather than
    // admitting everything.
    //
    // This is accepted deliberately, not overlooked. Two reasons: (1) the
    // failure window is narrow — a settings backend that cannot be read while
    // the database it lives in is otherwise up is not a state this platform
    // tolerates gracefully anywhere else either (the registry itself has its
    // own fail-closed behaviour on an unreadable table; this key does not
    // invent a second, different failure mode on top of it — `failMode` itself
    // is left untouched). (2) The whole
    // premise is that browser-origin enforcement is the platform's default
    // SECURITY STANCE, not an opt-in hardening step an operator remembers to
    // flip — so the fail-open-to-default behaviour failing into that same
    // stance is consistent, not surprising. A genuinely broken settings
    // backend is an operational incident either way; this key does not change
    // whether that incident happens, only which side of "admit" vs "refuse"
    // browser traffic lands on while it is unresolved.
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Origin (CORS) enforcement enabled',
    description:
      'Master switch for browser-origin enforcement. TRUE is the DEFAULT — for every tenant including SYSTEM and GLOBAL, in every environment, with no row present and no opt-in step (enforcing-by-default; reverses the earlier permissive-by-default posture): ' +
      '`isOriginAllowed` consults the `TenantAllowedOrigin` registry, `OriginTenantBindingGuard` enforces origin↔tenant binding, and the STT WebSocket handshake checks the registry — an unregistered origin is refused. ' +
      'Setting it FALSE restores the original permissive-by-default behaviour live, with no redeploy: every origin is admitted for every tenant and the allow-list is not consulted. ' +
      'Register the origins each tenant needs BEFORE relying on enforcement, or legitimate browser traffic gets refused (grep the `origin_registry_miss` log reason). The SYSTEM rows needed for local development ship as unconditional bootstrap seed data, not demo data, precisely so this default is safe on a fresh database. ' +
      'Authentication and tenancy remain the enforcing controls either way; CORS is advisory browser behaviour and never was an authorization boundary.',
    default: true,
  },
  {
    key: 'agentic.trajectory.retentionDays',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'Agent trajectory retention window (days)',
    description: 'Agent-trajectory rows older than this are purged by the sweep.',
    default: 30,
  },

  // ── DNA writing-style profile retention ──────────────
  //
  // Owner ruling 2026-08-20: a clinician's profile reset is "soft delete
  // now, purge later" — DnaWritingStyleService.resetMyDnaProfile/.deleteReport
  // soft-delete immediately (reversible); this sweep is the "purge later"
  // half, hard-deleting DnaWritingStyleReport/…Version rows that have been
  // soft-deleted longer than the retention window. Same shape as
  // audit-retention.* above.
  {
    key: 'dna-profile-retention.enabled',
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    killSwitch: true,
    label: 'DNA profile retention sweep enabled',
    description: 'Enables the scheduled hard-delete of soft-deleted DNA writing-style profiles past their retention window. Fail-safe: defaults OFF.',
    default: false,
  },
  {
    key: 'dna-profile-retention.cron',
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'DNA profile retention schedule',
    description: 'Cron expression for the DNA profile retention sweep.',
    default: '45 3 * * *',
  },
  {
    key: 'dna-profile-retention.retention-days',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'DNA profile retention window (days)',
    description: 'Soft-deleted DNA writing-style reports (and their versions) older than this are hard-deleted by the sweep.',
    default: 30,
  },
  {
    key: 'dna-profile-retention.batch-size',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'DNA profile retention batch size',
    description: 'Reports deleted per batch by the retention sweep.',
    default: 200,
  },
  {
    key: 'dna-profile-retention.max-batches-per-run',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Platform Operations',
    label: 'DNA profile retention max batches per run',
    description: 'Upper bound on batches processed in a single sweep, bounding its runtime.',
    default: 100,
  },
];
