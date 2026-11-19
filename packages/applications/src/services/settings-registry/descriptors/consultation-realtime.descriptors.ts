// TASK-891 B1 — realtime consultation-scribe runtime budgets.
//
// ## Why this key exists
//
// `LIVE_DOC_TEXT_TIMEOUT_MS` was a raw env read in the live-documentation
// constructor with a hard-coded `?? 20000` fallback and no row anywhere. Measured on
// `hope-v2-dev` (2026-09-07): ONE realtime SOAP generation takes **14.06 s on an idle
// cluster** with a 136-token transcript, and 20–52 s when Whisper is competing for the
// same time-sliced GPUs. The budget was therefore below the p50 of the thing it was
// budgeting, and EVERY realtime summary call timed out — the gateway logged
// `timeout of 20000ms exceeded` on every flush of the traced session.
//
// A budget that must move when a model, a GPU or a load profile changes is not a
// deploy-time constant (`09-infrastructure-devops.md` §Configuration Tiers, corollary
// L1: an env var is immutable for the process lifetime). It is a tuning knob, so it is
// `global-kv` / `open-to-default`, resolved on every flush like the `agentic.context.*`
// siblings — a super admin's write governs the next flush with no redeploy.
//
// The env var stays supported as the OPERATIONAL lane and deliberately LOSES to a
// stored value, exactly as `agentic-context.descriptors.ts` documents for its own keys:
// the registry is the control plane.
//
// ## Why the default is 60000 and not "a bit more than 20000"
//
// The observed distribution is 14 s idle → 52 s loaded. A budget must sit above the
// tail it is protecting against, or it converts a slow flush into no flush at all —
// which is the failure this ticket exists to fix. The single-flight gate (B3) is what
// bounds the cost of a generous budget: at most ONE generation per session is ever in
// flight, so a slow model degrades cadence rather than piling up concurrent calls.

import { SettingDescriptor } from '../registry.types';

/** The governed realtime TEXT budget (ms). */
export const CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY = 'consultation.realtime.textTimeoutMs';

// ─── TASK-940 — the seven remaining constructor freezes ──────────────────────
//
// Each of these was `Number(this.configService.get('LIVE_DOC_…') ?? <literal>)`
// read ONCE in the `LiveDocumentationService` constructor, so the value was
// immutable for the process lifetime. That is the disqualifying property, not a
// stylistic one: `09-infrastructure-devops.md` §Configuration Tiers corollary L1
// says a value that must change without a restart is not an env var, and every
// one of these is a budget or a cadence an operator tunes against a live GPU
// load profile. They join `textTimeoutMs` above on exactly its contract —
// `global-kv`, `open-to-default`, stored row wins, env loses.
//
// ## Which ones kept an env override, and why the answer differs
//
// Four kept theirs as a PRE-FIRST-FLUSH seed, the same role `textTimeoutMs`'s
// plays: they are consulted during a flush, and the seed makes the value before
// the first resolve identical to what that resolve returns.
//
// Two did NOT: `heartbeatMs` and `statsTtlSec`. Before retiring them it was
// measured that no DEPLOYMENT set any of the seven — not `.env.dev`/`.env.test`/any
// `.env.sample`, and not `hope-v2-deployment` (`base/config/api.env` and the dev
// overlay set exactly one `LIVE_DOC_*`, and it is `LIVE_DOC_TEXT_TIMEOUT_MS`). So
// no deployment loses a configured value, and each retired name is one fewer entry
// hashed into every turbo task's cache key for a lane nobody uses.
//
// `durableSnapshotMs` was in that retirement list and came OUT of it on evidence.
// The deployment scan missed TEST FIXTURES, and three set it — one to `0`, which is
// a meaningful value here (it disables periodic durable writes). More importantly
// the harness they use passes NO settings facade, so retiring the env name would
// have left that knob with no lane at all rather than one fewer lane. That is the
// case the `textTimeoutMs` exemplar kept its own env var for in the first place
// ("the fallback for an unwired settings graph"), and it applies unchanged here.
//
// ## `heartbeatMs` is honest about its granularity
//
// Six are read during a flush, so a write governs the next one. `heartbeatMs` is
// read once per SSE subscription in `subscribeToLiveSummary`, which is
// synchronous and holds no tenant — so a write reaches subscriptions opened after
// the next flush refreshes the mirror. It is governed (a restart is no longer
// required) but it is not per-flush, and the descriptor says so rather than
// claiming a granularity the call site cannot deliver.

/** SSE heartbeat interval for the live-summary channel (ms). */
export const CONSULTATION_REALTIME_HEARTBEAT_MS_KEY = 'consultation.realtime.heartbeatMs';
/** Durable-snapshot write throttle (ms); 0 disables periodic durable writes. */
export const CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY = 'consultation.realtime.durableSnapshotMs';
/** TTL on the per-session Redis stats snapshot and the active-session set (seconds). */
export const CONSULTATION_REALTIME_STATS_TTL_SEC_KEY = 'consultation.realtime.statsTtlSec';
/** `max_tokens` ceiling on every realtime TEXT generation. */
export const CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY = 'consultation.realtime.textMaxTokens';
/** Per-call budget for the gateway→guardrail groundedness hop (ms). */
export const CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY = 'consultation.realtime.groundedness.timeoutMs';
/** Bounded retries for a failed groundedness call. */
export const CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY = 'consultation.realtime.groundedness.maxRetries';
/** Backoff between groundedness retries (ms). */
export const CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY = 'consultation.realtime.groundedness.retryBackoffMs';

/**
 * How long a live-handoff read waits for an in-flight note-plan composition before answering
 * `ended: false` (`pendingReason: NOTE_PLAN_COMPOSING`).
 *
 * Composition waits for each encounter's fact ledger, which completes 10–27 s after the stop, so
 * the former 10 s constant sent almost every stop through a second harness poll 15 s later. 30 s
 * covers the measured tail in one read. Bounded 5–60 s because the harness sizes its handoff read
 * timeout (bound + 10 s) and the `load_live_outputs` activity's start-to-close (bound + 20 s) on
 * the UPPER bound: a wait above it would turn a slow answer into a harness read timeout.
 *
 * Deliberately NOT in {@link CONSULTATION_REALTIME_DEFAULTS}: that table is the per-flush budget
 * batch; this value is read per handoff read.
 */
export const CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY = 'consultation.realtime.handoff.notePlanWaitMs';
export const CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_DEFAULT = 30_000;
export const CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN = 5_000;
export const CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX = 60_000;

/**
 * TASK-1079 r14 lane V (e) — the LIVE CHIP filter. e2e r14 served "traffic" (from "the traffic was
 * terrible") as a DISEASE_DISORDER chip at NER confidence 0.096, and "office", "clear" ("the chest is
 * clear") and "parents" beside it. Two knobs, both tenant → SYSTEM, both open-to-default:
 *  - a STOPLIST of common non-clinical surface forms, merged with the selected NER row's own
 *    `labelTaxonomy.stoplist` (a lexicon-labelled mention is still kept);
 *  - a minimum NER CONFIDENCE (the score the NER response already carries); a mention with no score is
 *    kept, and 0 turns the floor off.
 * Read once per flush generation with the row hygiene. Deliberately NOT in
 * {@link CONSULTATION_REALTIME_DEFAULTS} (the per-flush budget batch).
 */
export const CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY = 'consultation.realtime.entities.stoplist';
export const CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT: readonly string[] = ['traffic', 'office', 'clear', 'parents', 'lab', 'area'];
export const CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY = 'consultation.realtime.entities.minConfidence';
export const CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT = 0.15;

/**
 * TASK-1079 r17 lane L (D10) — how long `stop()` waits for NER over the unflushed transcript tail
 * before closing without it. Was the code literal `STOP_NER_TIMEOUT_MS = 10_000` in the
 * live-documentation service. 10 s covers the NLP service's cold token-classifier load (4.5 s measured,
 * round 11). Bounded 1–20 s: below 1 s the pass could never finish, and above 20 s the stop would outlast
 * the warm-start settle bound (20 s) the same stop may already wait for, inside the non-owner's 45 s
 * forwarded-stop timeout. Tenant → SYSTEM like the live-chip knobs; read once per stop. Deliberately NOT
 * in {@link CONSULTATION_REALTIME_DEFAULTS} (the per-flush budget batch).
 */
export const CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY = 'consultation.realtime.stopNerTimeoutMs';
export const CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT = 10_000;
export const CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN = 1_000;
export const CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX = 20_000;

/**
 * TASK-1181 OD-17 (owner, 2026-11-18) — how long a realtime flush waits for the start-time load of the
 * clinician's DNA texts before binding them `''`. Was the code constant `REALTIME_DNA_LOAD_CAP_MS = 2000`;
 * the owner asked for it governed (rule 00 §Configuration Principles: a threshold is configuration).
 * Past the cap only THAT flush goes without the texts — the load stays memoised and a later flush gets
 * the settled value — so a low value costs early guidance, never a note. Bounded 1–10 000 ms: a positive
 * whole number, and no flush should wait longer than 10 s on a settings-tier read. Tenant → SYSTEM like
 * `stopNerTimeoutMs`; read ONCE per consultation, at session start. Deliberately NOT in
 * {@link CONSULTATION_REALTIME_DEFAULTS} (the per-flush budget batch).
 */
export const CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY = 'consultation.realtime.dnaLoadCapMs';
export const CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT = 2_000;
export const CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN = 1;
export const CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX = 10_000;

/**
 * Code defaults for the `consultation.realtime.*` runtime budgets — the single source
 * of truth shared by the descriptors below and the live-documentation consumer.
 */
export const CONSULTATION_REALTIME_DEFAULTS = {
  // TASK-1000 (OD-4) — 60000 -> 300000, raised WITH the output budget it has to admit.
  //
  // The two numbers are one decision. The realtime ceiling below now allows 16,384 output tokens
  // on the corrective retry, and the live path was measured at 57-70 tok/s on
  // `gemma-4-e2b-it-qat` (dev, 2026-09-22: 29,205-45,110 ms for 2,048 predicted). 16,384 at the
  // slow end is ~287 s, so a 60 s budget would have converted every truncation this ticket fixes
  // into a timeout — the same flush lost, reported differently. 300000 also matches the
  // per-call LLM bound TASK-995 established for the harness plane on owner directive.
  //
  // A generous budget is affordable here for the reason the 60000 comment gives: the
  // single-flight gate means at most ONE generation per session is ever in flight, so a slow
  // model degrades cadence rather than piling up calls. It is a CEILING, not a target — the
  // measured flushes take 6-35 s.
  [CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY]: 300000,
  // TASK-940 — byte-identical to the constructor literals these replace. A
  // migration that also re-tunes a live clinical loop is two changes wearing one
  // commit, and only one of them would be under test.
  [CONSULTATION_REALTIME_HEARTBEAT_MS_KEY]: 15000,
  [CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY]: 30000,
  [CONSULTATION_REALTIME_STATS_TTL_SEC_KEY]: 300,
  // TASK-1000 — 8192 -> 16384, and it is now a REAL ceiling.
  //
  // This value was documented as a "`max_tokens` ceiling on every realtime TEXT generation" but
  // applied as `agent.maxTokens ?? ceiling`, so any agent value REPLACED it — which is how 22
  // agents declaring 2048 silently ran under a quarter of the platform budget. `callText` now
  // clamps into `[templateFloor, thisCeiling]` (see `live-documentation/output-budget.ts`).
  //
  // It rises because it must stay above the largest floor that rule can produce (23 sections x
  // 512 = 11,776) AND above the doubled retry budget, or the clamp would contradict itself.
  [CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY]: 16384,
  [CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY]: 5000,
  [CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY]: 1,
  [CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY]: 200,
} as const;

/** Every `consultation.realtime.*` key, in declaration order. */
export const CONSULTATION_REALTIME_KEYS = Object.keys(CONSULTATION_REALTIME_DEFAULTS) as ReadonlyArray<keyof typeof CONSULTATION_REALTIME_DEFAULTS>;

export const CONSULTATION_REALTIME_SETTINGS: SettingDescriptor[] = [
  {
    key: CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-owned, like every other `agentic`/live-loop knob: this is a budget for
    // the platform's own gateway→TEXT hop, not a clinical preference a tenant holds an
    // opinion about. A per-tenant row would also multiply the resolution cardinality of
    // a value read on every flush.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A tuning knob: an absent row degrades to the code default, never to an outage.
    // (`failMode` governs an ABSENT VALUE only — a settings-backend error still
    // propagates and is never disguised as "the default".)
    failMode: 'open-to-default',
    // Still honoured as an override, and seeded in the consumer's constructor so
    // the value before the first resolve matches what that resolve returns.
    // Declared so `turbo.json#globalEnv` hashes a name the gateway really reads
    // (TASK-940) — it is never rendered into an operator-facing `.env.sample`.
    envOverride: ['LIVE_DOC_TEXT_TIMEOUT_MS'],
    category: 'Agentic Context',
    label: 'Realtime TEXT generation timeout (ms)',
    description:
      'Per-call budget for the gateway→TEXT hop on the REALTIME consultation lane (the running note, the grammar/corrections pass and the important-findings pass). Replaces the hard-coded 20000 ms behind `LIVE_DOC_TEXT_TIMEOUT_MS`, which sat BELOW the measured p50 of a realtime SOAP generation (14 s idle, 20–52 s under GPU contention) and therefore timed out every flush. The env var is still read as an operational override and deliberately loses to a stored value. Raising it is bounded by the single-flight flush gate: at most one generation per session is ever in flight.',
    default: CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY],
  },
  // TASK-940 — the seven former constructor freezes, on the same contract as the
  // exemplar above. Built through `budget()` because the SHARED half (tier, scope,
  // failMode, category) must be identical by construction: seven hand-copied
  // descriptors are seven chances for one to drift to `maxScope: 'tenant'` and
  // multiply the resolution cardinality of a value read on every flush.
  ...(
    [
      {
        key: CONSULTATION_REALTIME_HEARTBEAT_MS_KEY,
        label: 'Realtime SSE heartbeat (ms)',
        description:
          'Interval between keep-alive frames on the live-summary SSE channel. Replaces `LIVE_DOC_HEARTBEAT_MS`, read once in the live-documentation constructor. NOTE the granularity: this value is read when a SUBSCRIPTION opens, not on each flush, so a write here reaches subscriptions opened after the next flush refreshes the in-memory mirror — it is governed, but it is not per-flush. Too long and an idle proxy may drop the connection; too short and every quiet consultation pays for traffic it does not need.',
        envOverride: undefined,
      },
      {
        key: CONSULTATION_REALTIME_DURABLE_SNAPSHOT_MS_KEY,
        label: 'Durable snapshot throttle (ms)',
        description:
          'Minimum time between DURABLE writes of the live note, so a busy consultation does not write the same document to Postgres on every flush. 0 disables periodic durable writes entirely, leaving only the forced writes at section confirm and close. Replaces `LIVE_DOC_DURABLE_SNAPSHOT_MS`, which it still honours as a pre-resolution override. Raising it reduces write load and widens the window a crash can lose; lowering it does the reverse.',
        envOverride: ['LIVE_DOC_DURABLE_SNAPSHOT_MS'],
      },
      {
        key: CONSULTATION_REALTIME_STATS_TTL_SEC_KEY,
        label: 'Live stats snapshot TTL (seconds)',
        description:
          'How long a per-session Redis stats snapshot and its entry in the tenant active-set survive without a refresh. Refreshed on every flush, so this is also the window after which a CRASHED or quiet session drops out of the admin "live sessions" list. Replaces `LIVE_DOC_STATS_TTL_SEC`. Too short and an actively-recording but slow session disappears from the admin view; too long and dead sessions linger in it.',
        envOverride: undefined,
      },
      {
        key: CONSULTATION_REALTIME_TEXT_MAX_TOKENS_KEY,
        label: 'Realtime TEXT max tokens',
        description:
          "Ceiling on `max_tokens` for every realtime TEXT generation (the running note, the grammar pass and the important-findings pass). This is the LANE budget and is deliberately distinct from the selected agent's own `parameters.generation.maxTokens`, which wins where it is set. Replaces `LIVE_DOC_TEXT_MAX_TOKENS`. Set it below the note a template asks for and sections arrive truncated, which reads as a model fault and is not one.",
        envOverride: ['LIVE_DOC_TEXT_MAX_TOKENS'],
      },
      {
        key: CONSULTATION_REALTIME_GROUNDEDNESS_TIMEOUT_MS_KEY,
        label: 'Groundedness call timeout (ms)',
        description:
          'Per-call budget for the gateway→guardrail groundedness hop that verifies the generated note against the source transcript. Replaces `LIVE_DOC_GROUNDEDNESS_TIMEOUT_MS`. Degrade is fail-CLOSED: exhausting this budget marks segments `unverified`, never `grounded` — so a value set too low does not weaken the gate, it stops the gate from ever passing.',
        envOverride: ['LIVE_DOC_GROUNDEDNESS_TIMEOUT_MS'],
      },
      {
        key: CONSULTATION_REALTIME_GROUNDEDNESS_MAX_RETRIES_KEY,
        label: 'Groundedness max retries',
        description:
          'How many times a failed groundedness call is retried before the flush gives up and marks its segments `unverified`. The bounded retry is what absorbs a transient guardrail blip without stalling the clinical loop. Replaces `LIVE_DOC_GROUNDEDNESS_MAX_RETRIES`.',
        envOverride: ['LIVE_DOC_GROUNDEDNESS_MAX_RETRIES'],
      },
      {
        key: CONSULTATION_REALTIME_GROUNDEDNESS_RETRY_BACKOFF_MS_KEY,
        label: 'Groundedness retry backoff (ms)',
        description:
          'Delay before retrying a failed groundedness call. Replaces `LIVE_DOC_GROUNDEDNESS_RETRY_BACKOFF_MS`. It is paid inside the flush, so this plus the timeout bounds how long groundedness can hold a note back from the clinician.',
        envOverride: ['LIVE_DOC_GROUNDEDNESS_RETRY_BACKOFF_MS'],
      },
    ] as const
  ).map<SettingDescriptor>((budget) => ({
    key: budget.key,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-owned, for the same reason the exemplar above is: these are
    // budgets for the platform's own hops, not clinical preferences a tenant
    // holds an opinion about — and a per-tenant row would multiply the
    // resolution cardinality of a value read on every flush.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // Tuning knobs: an absent row degrades to the code default, never to an
    // outage. (`failMode` governs an ABSENT VALUE only — a settings-backend
    // error still propagates and is never disguised as "the default".)
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: budget.label,
    description: budget.description,
    default: CONSULTATION_REALTIME_DEFAULTS[budget.key],
    ...(budget.envOverride ? { envOverride: budget.envOverride } : {}),
  })),
  {
    key: CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-owned: a budget on the platform's own gateway↔harness handoff, not a clinical
    // preference — and the harness timeouts are sized on its upper bound, platform-wide.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: 'Live handoff note-plan wait (ms)',
    description: `How long the harness's live-handoff read waits for the note plan to finish composing before answering "not ended yet" (the harness then polls again 15 s later). Composition waits for each encounter's fact ledger, which completes 10–27 s after the stop. Too short and most stops pay an extra poll interval before the note starts; it is bounded to ${CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN}–${CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX} ms because the harness read and activity timeouts are sized on the upper bound.`,
    default: CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_DEFAULT,
    validate: (value: unknown): string | void => {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN ||
        value > CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX
      ) {
        return `${CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY} must be a whole number of milliseconds between ${CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MIN} and ${CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX}.`;
      }
    },
  },
  {
    key: CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY,
    tier: 'global-kv',
    dataType: 'string[]',
    sensitivity: 'internal',
    // A tenant may hold its own view of what is noise in its clinics; absent ⇒ the platform list.
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: false,
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: 'Live chips: non-clinical words',
    description:
      'Surface forms the live consultation view never shows as a highlighted finding chip (case-insensitive, whole mention), added to the selected NER model\'s own stoplist. For common words the NER model mislabels ("traffic" as a disease, "clear" as a lab value). A term the model\'s lexicon labels is still shown. Read at the next live flush.',
    default: [...CONSULTATION_REALTIME_ENTITY_STOPLIST_DEFAULT],
    validate: (value: unknown): string | void => {
      if (
        !Array.isArray(value) ||
        value.length > 200 ||
        !value.every((term) => typeof term === 'string' && term.trim().length > 0 && term.length <= 80)
      ) {
        return `${CONSULTATION_REALTIME_ENTITY_STOPLIST_KEY} must be a list of at most 200 non-empty words or phrases of up to 80 characters.`;
      }
    },
  },
  {
    key: CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: false,
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: 'Live chips: minimum NER confidence',
    description:
      "A mention the NER model scores below this is not shown as a live finding chip (0 shows every mention). The score is the one the NER response carries; a mention with no score, and a term the model's lexicon labels, is always shown. Read at the next live flush.",
    default: CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_DEFAULT,
    validate: (value: unknown): string | void => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        return `${CONSULTATION_REALTIME_ENTITY_MIN_CONFIDENCE_KEY} must be a number between 0 and 1.`;
      }
    },
  },
  {
    key: CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // A tenant may run its own NLP hardware/profile; absent ⇒ the platform value.
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: false,
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: 'Stop: tail NER budget (ms)',
    description: `How long Stop waits for entity extraction over the transcript said after the last live update before closing the consultation without it. The pass only enriches the closing snapshot, so it never holds the stop longer than this. The NLP service loads its classifier on first use (about 4.5 s measured), so the default leaves headroom for a cold start. Bounded to ${CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN}–${CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX} ms. Read at the next stop.`,
    default: CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_DEFAULT,
    validate: (value: unknown): string | void => {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN ||
        value > CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX
      ) {
        return `${CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_KEY} must be a whole number of milliseconds between ${CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MIN} and ${CONSULTATION_REALTIME_STOP_NER_TIMEOUT_MS_MAX}.`;
      }
    },
  },
  {
    key: CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // A tenant may run its own (slower) secrets or DB path; absent ⇒ the platform value.
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: false,
    failMode: 'open-to-default',
    category: 'Agentic Context',
    label: 'Live note: DNA texts load cap (ms)',
    description: `How long a live-note update waits for the clinician's DNA writing style and redaction rules to load at the start of a consultation. Past this, that update is written without them and a later update uses them once loaded. Bounded to ${CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN}–${CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX} ms. Read once per consultation, when it starts.`,
    default: CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT,
    validate: (value: unknown): string | void => {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN ||
        value > CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX
      ) {
        return `${CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY} must be a whole number of milliseconds between ${CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MIN} and ${CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX}.`;
      }
    },
  },
];
