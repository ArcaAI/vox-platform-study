// TASK-1021 (C-4) — the PLATFORM knobs of `apps/vllm`, the OpenAI-compatible vLLM inference
// service. Replaces TASK-1010's `asrVllm.*` family (`apps/asr-vllm`).
//
// WHAT MOVED OUT: the four `asrVllm.engine.*` knobs sized ONE engine for every model. Engine sizing
// is a fact about the WEIGHTS, so it now rides the model row — `AiModel._metadata.serving`
// (`vramGiB`, `maxNumSeqs`, `enforceEager`), served per slug on the internal serving-spec route
// (D-11). What stays platform-wide is how the GPU is carved into POOLS, and the truncation heuristic.
//
// SCOPE: platform-only (`maxScope: 'system'`, `globalOnly: true`), the owner-approved exception to
// tenant → platform resolution TASK-1010 took: a pool is ONE shared slice of a GPU that serves every
// tenant, so there is no tenant opinion to express.
//
// FAIL MODE: `open-to-default` throughout. Nothing here SELECTS a model — the model arrives per
// request, chosen by the tenant's agent. An unreadable row degrades to the default, never an outage.
//
// POOL IDENTITY: each `apps/vllm` replica reads its own pool by name from `VLLM_POOL` (env, default
// `default`) — a process identity, so it stays on the bootstrap floor.
//
// READERS: `apps/vllm` pulls them over `GET /internal/effective-config?service=vllm` —
// `consumedBy: ['vllm']` is the ONE wiring step. No `envOverride` lane: a stale env value must not
// be able to win over the registry.

import { SERVING_KINDS } from '@arcaai/types';
import type { VllmAutoscalePolicy, VllmAutoscaleSetting } from '../../model-residency/autoscale/IVllmAutoscaleService';
import { SettingDescriptor } from '../registry.types';

const CATEGORY = 'vLLM Runtime';

export const VLLM_POOLS_KEY = 'vllm.pools';
/** TASK-1178 C-4 — the autoscale POLICY per pool (gateway-only; see `VLLM_AUTOSCALE_DESCRIPTOR`). */
export const VLLM_AUTOSCALE_KEY = 'vllm.autoscale';

export const VLLM_DEFAULTS = {
  // OD-4 — the dev `asr` pool takes ONE of the two free time-sliced units: a 6 GiB budget on a
  // 16 GB card, one resident engine (the Whisper row declares `vramGiB: 5`). `asr` is the pool the
  // dev overlay's replica names (`VLLM_POOL=asr`); it is declared HERE so a replica that cannot
  // reach the gateway at start still finds its pool. Both sides pin this map to
  // `tests/contracts/vllm-default-pools.fixture.json` (`apps/vllm` `DEFAULT_POOLS`).
  [VLLM_POOLS_KEY]: {
    default: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1, inflightFactor: 2 },
    asr: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1, inflightFactor: 2 },
  },
  // Unchanged from the `asrVllm.truncation.*` keys they replace. Uncalibrated until the GPU run
  // measures them.
  'vllm.truncation.minCharsPerVoicedSecond': 3.0,
  'vllm.truncation.voicedDbfs': -40.0,
} as const;

export type VllmSettingKey = keyof typeof VLLM_DEFAULTS;

/**
 * One pool of `vllm.pools`, mirroring `apps/vllm/src/hope_vllm/core/control_plane.py` `PoolModel`.
 * `evict` (TASK-1164 C-2) is optional — absent means `[]` — and is NOT in the default map, which is
 * pinned to `tests/contracts/vllm-default-pools.fixture.json` on both sides.
 */
export interface VllmPoolConfig {
  acceptedKinds: string[];
  pins: string[];
  /** TASK-1164 C-2 — slugs every replica of the pool unloads (and refuses the SYSTEM row of) while listed. */
  evict?: string[];
  vramBudgetGiB: number;
  maxResidentEngines: number;
  inflightFactor?: number;
}

export type VllmPoolsConfig = Record<string, VllmPoolConfig>;

/** An inclusive bound, refused rather than clamped so an admin is told. */
const numberBetween =
  (min: number, max: number, what: string, integer = true) =>
  (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
      return `${what} must be a ${integer ? 'whole ' : ''}number between ${min} and ${max}.`;
    }
  };

/** A finite, non-negative number with no ceiling. */
const nonNegative = (what: string) => (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return `${what} must be a finite number of at least 0.`;
};

const POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const POOL_FIELDS = ['acceptedKinds', 'pins', 'evict', 'vramBudgetGiB', 'maxResidentEngines', 'inflightFactor'];

/** Every problem in ONE pool, named by its field, so a hand-edited map is fixed in one pass. */
function poolProblems(name: string, pool: unknown): string[] {
  if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) return [`pool "${name}" must be an object`];
  const p = pool as Record<string, unknown>;
  const problems: string[] = [];
  const kinds = p.acceptedKinds;
  if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every((k) => (SERVING_KINDS as readonly unknown[]).includes(k))) {
    problems.push(`pool "${name}".acceptedKinds must be a non-empty array of: ${SERVING_KINDS.join(', ')}`);
  }
  if (!Array.isArray(p.pins) || !p.pins.every((slug) => typeof slug === 'string' && slug.trim().length > 0)) {
    problems.push(`pool "${name}".pins must be an array of model slugs`);
  }
  // TASK-1164 C-2 — optional; the vllm side refuses the WHOLE map when a slug is both pinned and evicted.
  if (p.evict !== undefined) {
    if (!Array.isArray(p.evict) || !p.evict.every((slug) => typeof slug === 'string' && slug.trim().length > 0)) {
      problems.push(`pool "${name}".evict must be an array of model slugs`);
    } else if (Array.isArray(p.pins)) {
      const both = [...new Set(p.evict as string[])].filter((slug) => (p.pins as unknown[]).includes(slug)).sort();
      if (both.length > 0) problems.push(`pool "${name}" cannot both pin and evict: ${both.join(', ')}`);
    }
  }
  if (typeof p.vramBudgetGiB !== 'number' || !Number.isFinite(p.vramBudgetGiB) || p.vramBudgetGiB <= 0) {
    problems.push(`pool "${name}".vramBudgetGiB must be a number of GiB greater than 0`);
  }
  if (typeof p.maxResidentEngines !== 'number' || !Number.isInteger(p.maxResidentEngines) || p.maxResidentEngines < 1) {
    problems.push(`pool "${name}".maxResidentEngines must be a whole number of at least 1`);
  }
  if (p.inflightFactor !== undefined && (typeof p.inflightFactor !== 'number' || !Number.isFinite(p.inflightFactor) || p.inflightFactor < 1)) {
    problems.push(`pool "${name}".inflightFactor must be a number of at least 1 (or omitted for 2)`);
  }
  for (const key of Object.keys(p)) {
    if (!POOL_FIELDS.includes(key)) problems.push(`pool "${name}".${key} is not a pool field (${POOL_FIELDS.join(', ')})`);
  }
  return problems;
}

/** `vllm.pools`: a non-empty map of pool name → pool. Reports every bad entry, not the first. */
function validatePools(value: unknown): string | void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return `${VLLM_POOLS_KEY} must be a JSON object mapping a pool name to its pool.`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return `${VLLM_POOLS_KEY} must declare at least one pool.`;
  const problems: string[] = [];
  for (const [name, pool] of entries) {
    if (!POOL_NAME.test(name)) problems.push(`pool name "${name}" must be lowercase letters, digits and hyphens`);
    problems.push(...poolProblems(name, pool));
  }
  if (problems.length > 0) return `${VLLM_POOLS_KEY} is invalid — ${problems.join(' | ')}.`;
}

// ── TASK-1178 C-4 — `vllm.autoscale` ───────────────────────────────────────
// Saved configuration that drives a RECOMMENDATION (OD-3): nothing scales on its own, no scaler is
// installed. Gateway-only (no `consumedBy`): a vllm replica never reads it. Platform tier only
// (OD-5): tenants never scale platform engines. Kept OUT of `VLLM_DEFAULTS`, which is the pull
// route's default map pinned to `apps/vllm`.

/** No pool has a policy until an admin saves one. */
export const VLLM_AUTOSCALE_DEFAULT: VllmAutoscaleSetting = {};

export const VLLM_AUTOSCALE_LIMITS = { maxReplicas: 16, minWindowSeconds: 30, maxWindowSeconds: 3600 } as const;
export const VLLM_AUTOSCALE_MODES = ['manual', 'autoscale'] as const;
export const VLLM_AUTOSCALE_SIGNALS = ['final_text_p95', 'rps_per_replica', 'queue_depth'] as const;
const POLICY_FIELDS: ReadonlyArray<keyof VllmAutoscalePolicy> = [
  'mode',
  'minReplicas',
  'maxReplicas',
  'signal',
  'target',
  'scaleUpAfterSeconds',
  'scaleDownAfterSeconds',
];

export interface AutoscalePolicyProblem {
  field: string;
  message: string;
}

const wholeBetween = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/**
 * The FIRST problem with one pool's policy, named by its field (the PUT route answers 400
 * `AUTOSCALE_POLICY_INVALID` with it), or `null` when the policy is valid.
 */
export function autoscalePolicyProblem(policy: unknown): AutoscalePolicyProblem | null {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy))
    return { field: 'policy', message: 'An autoscale policy must be an object.' };
  const p = policy as Record<string, unknown>;
  const { maxReplicas: maxCap, minWindowSeconds: lo, maxWindowSeconds: hi } = VLLM_AUTOSCALE_LIMITS;
  if (!(VLLM_AUTOSCALE_MODES as readonly unknown[]).includes(p.mode))
    return { field: 'mode', message: `mode must be one of ${VLLM_AUTOSCALE_MODES.join(', ')}.` };
  if (!wholeBetween(p.minReplicas, 0, maxCap))
    return { field: 'minReplicas', message: `minReplicas must be a whole number between 0 and ${maxCap}.` };
  if (!wholeBetween(p.maxReplicas, 0, maxCap))
    return { field: 'maxReplicas', message: `maxReplicas must be a whole number between 0 and ${maxCap}.` };
  if ((p.minReplicas as number) > (p.maxReplicas as number)) return { field: 'maxReplicas', message: 'maxReplicas must be at least minReplicas.' };
  if (!(VLLM_AUTOSCALE_SIGNALS as readonly unknown[]).includes(p.signal)) {
    return { field: 'signal', message: `signal must be one of ${VLLM_AUTOSCALE_SIGNALS.join(', ')}.` };
  }
  if (typeof p.target !== 'number' || !Number.isFinite(p.target) || p.target <= 0)
    return { field: 'target', message: 'target must be a number greater than 0.' };
  for (const field of ['scaleUpAfterSeconds', 'scaleDownAfterSeconds'] as const) {
    if (!wholeBetween(p[field], lo, hi)) return { field, message: `${field} must be a whole number of seconds between ${lo} and ${hi}.` };
  }
  const extra = Object.keys(p).find((key) => !(POLICY_FIELDS as readonly string[]).includes(key));
  if (extra) return { field: extra, message: `${extra} is not an autoscale policy field (${POLICY_FIELDS.join(', ')}).` };
  return null;
}

/** `vllm.autoscale`: pool name → policy. Reports every bad pool, not the first. */
function validateAutoscale(value: unknown): string | void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return `${VLLM_AUTOSCALE_KEY} must be a JSON object mapping a pool name to its autoscale policy.`;
  }
  const problems: string[] = [];
  for (const [name, policy] of Object.entries(value as Record<string, unknown>)) {
    if (!POOL_NAME.test(name)) problems.push(`pool name "${name}" must be lowercase letters, digits and hyphens`);
    const problem = autoscalePolicyProblem(policy);
    if (problem) problems.push(`pool "${name}": ${problem.message}`);
  }
  if (problems.length > 0) return `${VLLM_AUTOSCALE_KEY} is invalid — ${problems.join(' | ')}`;
}

/** The fields every descriptor in this family shares. */
const PLATFORM_KNOB = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'all',
  globalOnly: true,
  failMode: 'open-to-default',
  consumedBy: ['vllm'],
  category: CATEGORY,
} as const;

export const VLLM_SETTINGS: SettingDescriptor[] = [
  {
    ...PLATFORM_KNOB,
    key: VLLM_POOLS_KEY,
    managedBy: 'vllm-pools', // TASK-1165: written only by its service (async GPU-capacity / placement guards)
    dataType: 'json',
    label: 'vLLM: GPU pools',
    description:
      'How `apps/vllm` carves its GPU into pools, by pool name (each replica serves the pool its `VLLM_POOL` names). Per pool: `acceptedKinds` (asr | llm | tts), `pins` (model slugs kept resident), `evict` (optional: model slugs every replica unloads and refuses while listed; never also pinned), `vramBudgetGiB` (GiB of GPU memory the pool may fill with engines — each engine claims its model row`s `vramGiB`), `maxResidentEngines` (the idle least-recently-used engine is evicted beyond it) and `inflightFactor` (queued requests admitted per engine slot; default 2). A time-sliced GPU gives no memory isolation, so the budget is the pool`s share of a card, not "how much is free".',
    default: VLLM_DEFAULTS[VLLM_POOLS_KEY],
    validate: validatePools,
  },
  {
    ...PLATFORM_KNOB,
    key: 'vllm.truncation.minCharsPerVoicedSecond',
    dataType: 'number',
    label: 'vLLM: truncation heuristic — min characters per voiced second',
    description:
      'The vllm#53144 guard: a transcription whose text has fewer non-space characters than this per second of VOICED audio is flagged `short_output_for_voiced_audio` (a suspected silent drop). Information only — the service never alters a transcript because of it. Uncalibrated until measured on the ml-en fixtures. Applies per request.',
    default: VLLM_DEFAULTS['vllm.truncation.minCharsPerVoicedSecond'],
    validate: nonNegative('Minimum characters per voiced second'),
  },
  {
    ...PLATFORM_KNOB,
    key: 'vllm.truncation.voicedDbfs',
    dataType: 'number',
    label: 'vLLM: truncation heuristic — voiced level (dBFS)',
    description:
      'Audio at or above this level counts as VOICED when the truncation heuristic measures how much speech a request held. Applies per request.',
    default: VLLM_DEFAULTS['vllm.truncation.voicedDbfs'],
    validate: numberBetween(-90, 0, 'Voiced level (dBFS)', false),
  },
  {
    tier: 'global-kv',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'all',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CATEGORY,
    key: VLLM_AUTOSCALE_KEY,
    managedBy: 'vllm-autoscale', // TASK-1178: written only by its service (pool must exist in `vllm.pools`, audited with a reason)
    dataType: 'json',
    label: 'vLLM: autoscale policy per pool',
    description:
      'The autoscale policy of each `vllm.pools` pool, by pool name: `mode` (manual | autoscale), `minReplicas` / `maxReplicas` (0 to 16), `signal` (final_text_p95 | rps_per_replica | queue_depth), `target` (> 0) and the `scaleUpAfterSeconds` / `scaleDownAfterSeconds` windows (30 to 3600). It drives a RECOMMENDATION shown on the model residency screen; no scaler is installed, so nothing changes the replica count on its own.',
    default: VLLM_AUTOSCALE_DEFAULT,
    validate: validateAutoscale,
  },
];
