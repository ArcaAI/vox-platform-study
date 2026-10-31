// =============================================================================
// env -> LM Studio kvConfig. PURE. No I/O, no SDK import, no daemon.
// =============================================================================
// WHY THIS MODULE EXISTS AT ALL
//
// `lms load` and `POST /api/v1/models/load` between them cannot set three
// things HOPE needs (ticket §2.3, all measured):
//
//   llm.load.llama.flashAttention        - the single biggest latency lever
//   llm.load.llama.{k,v}CacheQuantizationType - ~10.5 GiB of f16 KV today
//   load.gpuSplitConfig                  - which card a model lands on (R-6)
//
// The daemon supports all three. Only the transport was missing: they are
// reachable exclusively as kvConfig fields over the websocket the
// `@lmstudio/sdk` speaks. So this file decides WHAT to send and load.mjs sends
// it — split that way because "which key, which value" is the half that can be
// silently wrong, and it must be testable in milliseconds with no daemon.
//
// -----------------------------------------------------------------------------
// PROVENANCE OF THE KEY NAMES — these are measured, not guessed
// -----------------------------------------------------------------------------
// A kvConfig is an untyped `{fields: [{key, value}]}` bag. An unknown key is
// therefore not an error: it is IGNORED. That is the opposite of the REST API,
// which at least answered `unrecognized_keys`, and it is exactly the silent
// divergence this whole loader exists to prevent. So every key below was
// obtained by RUNNING the SDK's own converter, never by reading docs:
//
//   node -e 'new LMStudioClient({...}).llm.loadConfigToKVConfig({ contextLength,
//            flashAttention, llamaKCacheQuantizationType, evalBatchSize, gpu })'
//   -> llm.load.contextLength
//      llm.load.llama.acceleration.offloadRatio
//      llm.load.llama.flashAttention
//      llm.load.llama.{k,v}CacheQuantizationType   {checked, value}
//      load.gpuSplitConfig                          <- NOT llm.load.*
//
// `load.gpuSplitConfig` really does sit in the shared `load` scope, not under
// `llm.load`. Verified twice: the SDK emits that literal string, and the `lms`
// binary builds its schematics as
//   globalConfigSchematics.scoped("llm.load")
//     .union(globalConfigSchematics.sliced("envVars"))
//     .union(globalConfigSchematics.scoped("load"))
// so the two namespaces are unioned and `gpuSplitConfig` is declared in `load`.
// Putting it under `llm.load.` would be silently dropped.
//
// `llm.load.numParallelSessions` is the odd one out: SDK 1.5.0 on npm had no
// `parallel` anywhere, so it could not be reached through the typed config at all
// — which is the reason this module hand-assembles the field list instead of
// filling in `LLMLoadModelConfig` and letting the SDK convert. (SDK 2.1.0,
// TASK-1113, does map `maxParallelPredictions` onto this exact key — measured by
// running its converter — which confirms the name; the hand-built list stays.) The name and
// scope come from the shipping `lms` binary, which maps its own CLI-side
// `maxParallelPredictions` onto `numParallelSessions` inside the `llm.load`
// scope:
//   const top = llmLoadSchematics.buildPartialConfig({
//     gpuSplitConfig: ..., numParallelSessions: config2.maxParallelPredictions,
//     contextLength: ..., "llama.flashAttention": ..., ... })
// That is the same knob `lms load --parallel` set, so replacing the CLI does
// not lose it.
//
// -----------------------------------------------------------------------------
// WHAT THESE ENV VARS ARE
// -----------------------------------------------------------------------------
// The BOOTSTRAP FLOOR, and nothing more: the values the pod loads with before
// the database is reachable. Steady-state serving configuration is governed
// (TASK-996 Phase 2+); env governs cold start only. That is why an UNSET
// variable emits no field rather than a default — a field we do not send is a
// decision we have not taken, and the daemon's own default applies. Only
// LMS_GPU has a default here, because `lms load` had one (`--gpu max`) and
// changing how much of a model is offloaded is not a side effect this ticket
// gets to have.
//
// These LMS_* variables describe ONE model and are now the LAST fallback: a
// governed multi-model plan (gateway, then LMS_PRELOAD_PLAN) wins when present
// — see resolvePreloadRequests at the end of this file (TASK-1031).
// =============================================================================

/**
 * A configuration fault, always attributable to one environment variable.
 * Never a crash: the caller turns this into the same EX_CONFIG exit the rest
 * of entrypoint.sh uses, so `kubectl describe` distinguishes "misconfigured"
 * from "died".
 */
export class KvConfigError extends Error {
  constructor(envVar, message) {
    super(`${envVar}: ${message}`);
    this.name = 'KvConfigError';
    this.envVar = envVar;
  }
}

/**
 * `LLMLlamaCacheQuantizationType`, @lmstudio/sdk 2.1.0 index.d.ts:3910
 * (unchanged from 1.5.0 index.d.ts:4797).
 * Exported so the test asserts against the SDK's list rather than a copy of it
 * that could drift.
 */
export const CACHE_QUANTIZATION_TYPES = Object.freeze([
  'f32',
  'f16',
  'q8_0',
  'q4_0',
  'q4_1',
  'iq4_nl',
  'q5_0',
  'q5_1',
]);

/**
 * `gpuSplitConfig.strategy`.
 *
 * @lmstudio/sdk 2.1.0 on npm declares all four (index.d.ts:3020), so npm now
 * agrees with the vendored copy described next (TASK-1113).
 *
 * The two copies of "@lmstudio/sdk@1.5.0" DISAGREED about this union, and the
 * disagreement is real, not a misreading: the npm tarball declares
 * `"custom" | "evenly" | "priorityOrder"`, while the copy vendored inside the
 * llmster image (same version string, different build, CRLF line endings)
 * declares those three plus `"tensor"`. The daemon is the only authority on
 * which it accepts, and it rejects what it does not know. Refusing "tensor"
 * here would invent a restriction the running daemon may not have and would
 * make R-6 undeliverable for no reason; accepting it costs nothing, because a
 * daemon that does not know it fails the load and load.mjs refuses to serve.
 * The value of validating at all is catching a TYPO ("even", "evenly " ) before
 * it reaches a bag that silently ignores unknown values.
 */
export const GPU_SPLIT_STRATEGIES = Object.freeze(['custom', 'evenly', 'priorityOrder', 'tensor']);

const TRUE_WORDS = new Set(['true', '1', 'on', 'yes']);
const FALSE_WORDS = new Set(['false', '0', 'off', 'no']);

/** Treat unset and empty alike: `${VAR:+...}` in the shell did, and manifests set empty strings. */
const read = (env, name) => {
  const raw = env[name];
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  return trimmed === '' ? undefined : trimmed;
};

const parseBoolean = (env, name) => {
  const raw = read(env, name);
  if (raw === undefined) return undefined;
  const word = raw.toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  throw new KvConfigError(
    name,
    `expected a boolean (${[...TRUE_WORDS].join('/')} or ${[...FALSE_WORDS].join('/')}), got "${raw}"`,
  );
};

const parsePositiveInt = (env, name) => {
  const raw = read(env, name);
  if (raw === undefined) return undefined;
  // Number() rather than parseInt(): parseInt("64k") is 64, which is exactly
  // the kind of quiet mis-load this loader exists to make impossible.
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new KvConfigError(name, `expected a positive integer, got "${raw}"`);
  }
  return value;
};

/**
 * `LLMLlamaAccelerationOffloadRatio`: a 0..1 ratio, or the words "off"/"max".
 *
 * CANONICALISED TO THE NUMBER on the way out, because the daemon stores it as
 * one. Measured on the live pod: a model loaded with `--gpu max` reads back
 * `llm.load.llama.acceleration.offloadRatio = 1`, not `"max"`. Both forms are
 * accepted on the wire (the SDK's own schema is `number | "off" | "max"`), so
 * sending the canonical form costs nothing and keeps load.mjs's read-back an
 * exact comparison instead of one carrying a special case. The env surface
 * still takes the words, because `lms load --gpu max` did.
 */
const parseOffloadRatio = (env, name, fallback) => {
  const raw = read(env, name) ?? fallback;
  if (raw === undefined) return undefined;
  if (raw === 'max') return 1;
  if (raw === 'off') return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new KvConfigError(name, `expected "max", "off", or a ratio between 0 and 1, got "${raw}"`);
  }
  return value;
};

/** A comma-separated list of GPU indices. Order is meaningful for `priority`. */
const parseGpuIndexList = (env, name) => {
  const raw = read(env, name);
  if (raw === undefined) return undefined;
  const parts = raw.split(',').map((p) => p.trim());
  const indices = parts.map((part) => {
    const value = Number(part);
    if (part === '' || !Number.isSafeInteger(value) || value < 0) {
      throw new KvConfigError(name, `expected comma-separated GPU indices (0-based), got "${raw}"`);
    }
    return value;
  });
  // A duplicate is never a preference — "priority: [0,0]" and "disabled: [1,1]"
  // are both a hand slipping on a manifest, and both are cheaper to catch here
  // than to diagnose from an unexpected VRAM split hours later.
  if (new Set(indices).size !== indices.length) {
    throw new KvConfigError(name, `repeats a GPU index: "${raw}"`);
  }
  return indices;
};

/** A comma-separated list of non-negative split weights for `strategy: "custom"`. */
const parseRatioList = (env, name) => {
  const raw = read(env, name);
  if (raw === undefined) return undefined;
  return raw.split(',').map((p) => p.trim()).map((part) => {
    const value = Number(part);
    if (part === '' || !Number.isFinite(value) || value < 0) {
      throw new KvConfigError(name, `expected comma-separated non-negative numbers, got "${raw}"`);
    }
    return value;
  });
};

/**
 * `{checked, value}` — the checkbox shape the daemon stores these in, mirroring
 * the SDK's own `cacheQuantizationTypeToCheckbox({value, falseDefault: "f16"})`.
 * A bare string here is silently ignored by the daemon, so the shape matters as
 * much as the key.
 */
const parseCacheQuantization = (env, name) => {
  const raw = read(env, name);
  if (raw === undefined) return undefined;
  if (FALSE_WORDS.has(raw.toLowerCase())) return { checked: false, value: 'f16' };
  if (!CACHE_QUANTIZATION_TYPES.includes(raw)) {
    throw new KvConfigError(
      name,
      `expected one of ${CACHE_QUANTIZATION_TYPES.join(', ')} (or "off" to disable), got "${raw}"`,
    );
  }
  return { checked: true, value: raw };
};

/**
 * All four sub-fields are REQUIRED by the daemon's type, so the moment any one
 * gpu-split variable is set we must supply a complete object. The defaults
 * restated here ("evenly", empty lists) are the daemon's own — which is also
 * why nothing is emitted at all when no variable is set: sending the default
 * explicitly and sending nothing are the same to the daemon today, but only the
 * latter stays correct if the default changes.
 */
const buildGpuSplitConfig = (env) => {
  const rawStrategy = read(env, 'LMS_GPU_SPLIT_STRATEGY');
  const disabledGpus = parseGpuIndexList(env, 'LMS_GPU_DISABLED');
  const priority = parseGpuIndexList(env, 'LMS_GPU_PRIORITY');
  const customRatio = parseRatioList(env, 'LMS_GPU_CUSTOM_RATIO');

  if (rawStrategy === undefined && disabledGpus === undefined && priority === undefined && customRatio === undefined) {
    return undefined;
  }

  return completeGpuSplit(
    { strategy: rawStrategy, disabledGpus, priority, customRatio },
    {
      strategy: 'LMS_GPU_SPLIT_STRATEGY',
      priority: 'LMS_GPU_PRIORITY',
      customRatio: 'LMS_GPU_CUSTOM_RATIO',
      disabledGpus: 'LMS_GPU_DISABLED',
    },
  );
};

/**
 * Validate a gpu-split and complete it to the four-field shape the daemon
 * requires. Shared by the env path and the preload-plan path; `names` says
 * which variable (or plan field) to blame.
 */
const completeGpuSplit = ({ strategy: rawStrategy, disabledGpus, priority, customRatio }, names) => {
  if (rawStrategy !== undefined && !GPU_SPLIT_STRATEGIES.includes(rawStrategy)) {
    throw new KvConfigError(
      names.strategy,
      `unknown strategy "${rawStrategy}" — expected one of ${GPU_SPLIT_STRATEGIES.join(', ')}`,
    );
  }
  const strategy = rawStrategy ?? 'evenly';

  // A strategy that reads a list it was not given does not fail — it falls back
  // to splitting evenly, which is precisely the 4,996/8,908 MiB split R-6 is
  // meant to end. Silence here would look like the feature simply not working.
  if (strategy === 'priorityOrder' && (priority === undefined || priority.length === 0)) {
    throw new KvConfigError(
      names.strategy,
      `strategy "priorityOrder" needs ${names.priority} — without it the daemon splits evenly and the pin is lost`,
    );
  }
  if (strategy === 'custom' && (customRatio === undefined || customRatio.length === 0)) {
    throw new KvConfigError(
      names.strategy,
      `strategy "custom" needs ${names.customRatio} — without it there is no split to apply`,
    );
  }

  const resolvedDisabled = disabledGpus ?? [];
  const resolvedPriority = priority ?? [];
  const contradictions = resolvedPriority.filter((gpu) => resolvedDisabled.includes(gpu));
  if (contradictions.length > 0) {
    throw new KvConfigError(
      names.priority,
      `GPU ${contradictions.join(', ')} is both prioritised and disabled by ${names.disabledGpus}`,
    );
  }

  // Deliberately NOT validated: whether these indices exist. The daemon can see
  // the devices and refuses an impossible split itself. (The preload plan's
  // `gpu` shorthand is the one place a device count is needed — see
  // assemblePlanRequest — and there it comes from nvidia-smi, never a guess.)
  return { strategy, disabledGpus: resolvedDisabled, priority: resolvedPriority, customRatio: customRatio ?? [] };
};

/**
 * Assemble the whole load request from the environment.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ modelKey: string, identifier?: string, ttlMs?: number,
 *             kvConfig: { fields: Array<{ key: string, value: unknown }> } }}
 * @throws {KvConfigError} naming the offending variable.
 */
export function assembleLoadRequest(env) {
  const modelKey = read(env, 'LMS_LOAD');
  if (modelKey === undefined) {
    throw new KvConfigError('LMS_LOAD', 'no model key — there is nothing to preload');
  }

  const flashAttention = parseBoolean(env, 'LMS_FLASH_ATTENTION');
  const kCache = parseCacheQuantization(env, 'LMS_KV_CACHE_K');
  const vCache = parseCacheQuantization(env, 'LMS_KV_CACHE_V');

  // llama.cpp cannot quantize the V cache without flash attention — the SDK
  // says so on `llamaVCacheQuantizationType` and llama.cpp refuses at load.
  // The K cache is held to the same rule on purpose: a request that quantizes
  // half the cache while attention runs naively is a manifest someone got
  // wrong, and this is a fail-closed boot path. Refusing costs one clear
  // message; accepting it means serving on parameters nobody asked for.
  for (const [name, quant] of [['LMS_KV_CACHE_K', kCache], ['LMS_KV_CACHE_V', vCache]]) {
    if (quant?.checked && flashAttention !== true) {
      throw new KvConfigError(
        name,
        `KV cache quantization ("${quant.value}") requires flash attention — set LMS_FLASH_ATTENTION=true, ` +
          'or drop the quantization. llama.cpp cannot serve this combination',
      );
    }
  }

  const gpuSplitConfig = buildGpuSplitConfig(env);
  const ttlSeconds = parsePositiveInt(env, 'LMS_TTL');

  // Insertion order IS the wire order, so a failed load logs a stable,
  // diffable request rather than a reshuffled one.
  const candidates = [
    ['llm.load.contextLength', parsePositiveInt(env, 'LMS_CONTEXT')],
    ['llm.load.numParallelSessions', parsePositiveInt(env, 'LMS_PARALLEL')],
    ['llm.load.llama.acceleration.offloadRatio', parseOffloadRatio(env, 'LMS_GPU', 'max')],
    ['llm.load.llama.flashAttention', flashAttention],
    ['llm.load.llama.kCacheQuantizationType', kCache],
    ['llm.load.llama.vCacheQuantizationType', vCache],
    ['load.gpuSplitConfig', gpuSplitConfig],
  ];

  return {
    modelKey,
    identifier: read(env, 'LMS_IDENTIFIER'),
    // The CLI took seconds; the channel takes milliseconds.
    ttlMs: ttlSeconds === undefined ? undefined : ttlSeconds * 1000,
    kvConfig: {
      fields: candidates
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ({ key, value })),
    },
  };
}

/**
 * Choose the daemon's EXACT model key for a possibly-bare `requested` name.
 *
 * Pure, so the rule that cost a production outage is pinned by a test rather
 * than by a comment. `load.mjs` does the fetch; this decides.
 *
 * `entries` is the `models` array of `GET /api/v1/models`.
 *
 * Returns one of:
 *   { key }                — a unique loadable match
 *   { ambiguous: [keys] }  — several; the caller must refuse, never guess
 *   { none: [keys] }       — no match; `keys` is what WAS on offer, for the error
 */
export function selectModelKey(entries, requested) {
  const llms = (Array.isArray(entries) ? entries : []).filter((entry) => entry?.type === 'llm');

  // An operator who spelled the quantization has said exactly what they mean.
  const exact = llms.find((entry) => entry?.key === requested);
  if (exact) return { key: exact.key };

  // Otherwise `requested` is a prefix over `<key>@<quantization>`. The `@?`
  // entry is the CLIP mmproj projector: it is typed `llm` and carries the same
  // prefix, but loading it serves ~986 MB of projector weights as a chat model.
  const candidates = llms
    .filter(
      (entry) =>
        typeof entry?.key === 'string' &&
        entry.key.startsWith(`${requested}@`) &&
        !entry.key.endsWith('@?'),
    )
    .map((entry) => entry.key);

  if (candidates.length === 1) return { key: candidates[0] };
  if (candidates.length > 1) return { ambiguous: candidates };
  return { none: llms.map((entry) => entry.key) };
}

// =============================================================================
// TASK-1031 — the multi-model PRELOAD PLAN
// =============================================================================
// LMS_LOAD is single-valued, so only one model was ever preloaded and every
// other (granite-guardian, the guardrail judge) was JIT-loaded on daemon
// defaults and dropped by every restart. The pod now loads a PLAN: every entry,
// each with its own context / parallel / flash attention / KV quantization /
// GPU placement, addressed by its AiModel slug and pinned (no TTL).
//
// Where the plan comes from, first usable source wins:
//   1. "gateway"    — GET /api/v1/internal/effective-config?service=lmstudio,
//                     field `lmStudioServing` (governed: lmStudio.serving.*)
//   2. "env-plan"   — LMS_PRELOAD_PLAN, a JSON array of the same entry shape
//                     (the manifest's cold-start floor, same values)
//   3. "env-legacy" — the single-model LMS_LOAD/LMS_CONTEXT/LMS_PARALLEL/
//                     LMS_GPU_* path, unchanged
//
// A gateway plan that is absent, empty or fails validation falls through to
// the env (reason in `rejected`) — the control plane being wrong or down must
// not keep the pod from serving its floor. An env plan that fails validation
// THROWS: that is a manifest someone got wrong, the same posture as every
// other LMS_* variable.

/**
 * Count the GPUs listed by `nvidia-smi --query-gpu=index --format=csv,noheader`.
 * Anything that is not purely index lines is "unknown" — the caller must then
 * refuse a `gpu` pin rather than invent a device list.
 */
export function parseGpuCount(text) {
  if (typeof text !== 'string') return undefined;
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length === 0 || !lines.every((l) => /^\d+$/.test(l))) return undefined;
  return lines.length;
}

const isAbsent = (value) => value === undefined || value === null;

const planInt = (value, path) => {
  if (isAbsent(value)) return undefined;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new KvConfigError(path, `expected a positive integer, got ${JSON.stringify(value)}`);
  }
  return value;
};

const planBool = (value, path) => {
  if (isAbsent(value)) return undefined;
  if (typeof value !== 'boolean') {
    throw new KvConfigError(path, `expected true, false or null, got ${JSON.stringify(value)}`);
  }
  return value;
};

/** Same checkbox shape and vocabulary as LMS_KV_CACHE_K/V. */
const planQuant = (value, path) => {
  if (isAbsent(value)) return undefined;
  if (value === false || (typeof value === 'string' && FALSE_WORDS.has(value.toLowerCase()))) {
    return { checked: false, value: 'f16' };
  }
  if (!CACHE_QUANTIZATION_TYPES.includes(value)) {
    throw new KvConfigError(
      path,
      `expected one of ${CACHE_QUANTIZATION_TYPES.join(', ')} (or "off" to disable), got ${JSON.stringify(value)}`,
    );
  }
  return { checked: true, value };
};

const planList = (value, path, { indices }) => {
  if (isAbsent(value)) return undefined;
  const ok =
    Array.isArray(value) &&
    value.every((v) => (indices ? Number.isSafeInteger(v) && v >= 0 : Number.isFinite(v) && v >= 0));
  if (!ok) {
    throw new KvConfigError(
      path,
      `expected an array of ${indices ? 'GPU indices (0-based)' : 'non-negative numbers'}, got ${JSON.stringify(value)}`,
    );
  }
  if (indices && new Set(value).size !== value.length) {
    throw new KvConfigError(path, `repeats a GPU index: ${JSON.stringify(value)}`);
  }
  return value;
};

const planGpuIndex = (value, path) => {
  if (isAbsent(value)) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new KvConfigError(path, `expected a GPU index (0-based integer), got ${JSON.stringify(value)}`);
  }
  return value;
};

/** Insertion order IS the wire order (same order as assembleLoadRequest). */
const toKvConfig = (candidates) => ({
  fields: candidates.filter(([, value]) => value !== undefined).map(([key, value]) => ({ key, value })),
});

/**
 * One plan entry -> one load request. `defaults` (the served
 * `lmStudioServing.defaults`) fills any knob the entry leaves null.
 * `path` (e.g. `LMS_PRELOAD_PLAN[1]`) names the culprit in every error.
 *
 * Exported for the residency agent (TASK-1055, ../agent/loadspec.mjs): a
 * console load builds its kvConfig through THIS function, so it obeys exactly
 * the rules a boot-plan entry does — which is what makes a reload identical to
 * a boot load.
 */
export function assemblePlanRequest(entry, path, { env, defaults, gpuCount }) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new KvConfigError(path, 'expected an object');
  }
  const slug = typeof entry.slug === 'string' ? entry.slug.trim() : '';
  if (slug === '') {
    throw new KvConfigError(`${path}.slug`, 'is required — it is the model to load and the identifier it is served under');
  }

  const pick = (field) => (isAbsent(entry[field]) ? defaults?.[field] : entry[field]);

  const flashAttention = planBool(pick('flashAttention'), `${path}.flashAttention`);
  const quant = pick('kvCacheQuant');
  if (!isAbsent(quant) && (typeof quant !== 'object' || Array.isArray(quant))) {
    throw new KvConfigError(`${path}.kvCacheQuant`, `expected {k?, v?} or null, got ${JSON.stringify(quant)}`);
  }
  const kCache = planQuant(quant?.k, `${path}.kvCacheQuant.k`);
  const vCache = planQuant(quant?.v, `${path}.kvCacheQuant.v`);
  // Same rule as the env path — see assembleLoadRequest.
  for (const [name, q] of [[`${path}.kvCacheQuant.k`, kCache], [`${path}.kvCacheQuant.v`, vCache]]) {
    if (q?.checked && flashAttention !== true) {
      throw new KvConfigError(
        name,
        `KV cache quantization ("${q.value}") requires flash attention — set flashAttention: true, ` +
          'or drop the quantization. llama.cpp cannot serve this combination',
      );
    }
  }

  let gpuSplitConfig;
  const split = entry.gpuSplit;
  if (!isAbsent(split)) {
    if (typeof split !== 'object' || Array.isArray(split)) {
      throw new KvConfigError(`${path}.gpuSplit`, `expected an object or null, got ${JSON.stringify(split)}`);
    }
    gpuSplitConfig = completeGpuSplit(
      {
        strategy: split.strategy,
        priority: planList(split.priority, `${path}.gpuSplit.priority`, { indices: true }),
        disabledGpus: planList(split.disabledGpus, `${path}.gpuSplit.disabledGpus`, { indices: true }),
        customRatio: planList(split.customRatio, `${path}.gpuSplit.customRatio`, { indices: false }),
      },
      {
        strategy: `${path}.gpuSplit.strategy`,
        priority: `${path}.gpuSplit.priority`,
        customRatio: `${path}.gpuSplit.customRatio`,
        disabledGpus: `${path}.gpuSplit.disabledGpus`,
      },
    );
  } else {
    // `gpu: n` = this model on card n and NOTHING else: priority [n] alone lets
    // the daemon spill onto another card, so every other detected index is
    // disabled explicitly. That needs the real device count.
    const gpu = planGpuIndex(pick('gpu'), `${path}.gpu`);
    if (gpu !== undefined) {
      if (!Number.isSafeInteger(gpuCount) || gpuCount < 1) {
        throw new KvConfigError(
          `${path}.gpu`,
          `pins GPU ${gpu} but the GPU count is unknown (nvidia-smi gave nothing usable; set LMS_GPU_COUNT) — ` +
            'refusing to guess which cards to disable',
        );
      }
      if (gpu >= gpuCount) {
        throw new KvConfigError(`${path}.gpu`, `GPU ${gpu} does not exist — ${gpuCount} GPU(s) detected (0..${gpuCount - 1})`);
      }
      gpuSplitConfig = {
        strategy: 'priorityOrder',
        priority: [gpu],
        disabledGpus: [...Array(gpuCount).keys()].filter((i) => i !== gpu),
        customRatio: [],
      };
    }
  }

  return {
    modelKey: slug,
    identifier: slug,
    // Pinned: a plan model must stay resident for the readiness probe and for
    // every judge/summary call; a TTL would hand it back to JIT on idle.
    ttlMs: undefined,
    kvConfig: toKvConfig([
      ['llm.load.contextLength', planInt(pick('contextLength'), `${path}.contextLength`)],
      ['llm.load.numParallelSessions', planInt(pick('parallel'), `${path}.parallel`)],
      ['llm.load.llama.acceleration.offloadRatio', parseOffloadRatio(env, 'LMS_GPU', 'max')],
      ['llm.load.llama.flashAttention', flashAttention],
      ['llm.load.llama.kCacheQuantizationType', kCache],
      ['llm.load.llama.vCacheQuantizationType', vCache],
      ['load.gpuSplitConfig', gpuSplitConfig],
    ]),
  };
}

function assemblePlan(entries, label, ctx) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new KvConfigError(label, 'expected a non-empty array of preload entries');
  }
  const requests = entries.map((entry, i) => assemblePlanRequest(entry, `${label}[${i}]`, ctx));
  const seen = new Set();
  for (const [i, request] of requests.entries()) {
    if (seen.has(request.identifier)) {
      throw new KvConfigError(`${label}[${i}].slug`, `"${request.identifier}" appears twice — one instance per slug`);
    }
    seen.add(request.identifier);
  }
  return requests;
}

/**
 * Decide what to preload. Pure: the caller has already fetched the effective
 * config (or got nothing) and detected the GPU count.
 *
 * @param {{ effectiveConfig: object|null, env: object, gpuCount?: number }} input
 * @returns {{ source: 'gateway'|'env-plan'|'env-legacy', requests: object[], rejected?: string }}
 * @throws {KvConfigError} for a malformed env plan or legacy env.
 */
export function resolvePreloadRequests({ effectiveConfig, env, gpuCount }) {
  let rejected;
  const serving = effectiveConfig?.lmStudioServing;
  if (Array.isArray(serving?.preload) && serving.preload.length > 0) {
    try {
      return {
        source: 'gateway',
        requests: assemblePlan(serving.preload, 'lmStudioServing.preload', { env, defaults: serving.defaults, gpuCount }),
      };
    } catch (error) {
      if (!(error instanceof KvConfigError)) throw error;
      rejected = error.message;
    }
  }

  const raw = read(env, 'LMS_PRELOAD_PLAN');
  if (raw !== undefined) {
    let entries;
    try {
      entries = JSON.parse(raw);
    } catch {
      throw new KvConfigError('LMS_PRELOAD_PLAN', 'is not valid JSON');
    }
    // The env plan has no separate defaults block: each entry states its values.
    return { source: 'env-plan', requests: assemblePlan(entries, 'LMS_PRELOAD_PLAN', { env, gpuCount }), rejected };
  }

  return { source: 'env-legacy', requests: [assembleLoadRequest(env)], rejected };
}

// =============================================================================
// TASK-1055 — the read-back comparison, shared by load.mjs and the agent
// =============================================================================

/** Key-sorted JSON, so two structurally equal values compare equal regardless of key order. */
export const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

/**
 * Compare what was SENT with what the daemon reports it APPLIED
 * (`getLoadConfig`), field by field. An unknown kvConfig key is dropped by the
 * daemon, not rejected, so an absent key is a problem in its own right.
 *
 * @param {Array<{key: string, value: unknown}>} sentFields
 * @param {Array<{key: string, value: unknown}>} appliedFields
 * @returns {Array<{key: string, requested: unknown, applied: unknown, message: string}>}
 */
export function diffAppliedConfig(sentFields, appliedFields) {
  const appliedByKey = new Map((appliedFields ?? []).map((field) => [field.key, field.value]));
  const problems = [];
  for (const { key, value } of sentFields ?? []) {
    if (!appliedByKey.has(key)) {
      problems.push({
        key,
        requested: value,
        applied: undefined,
        message: `${key}: NOT APPLIED — the daemon ignored this key (an unknown kvConfig key is dropped, not rejected)`,
      });
      continue;
    }
    const actual = appliedByKey.get(key);
    if (stableStringify(actual) !== stableStringify(value)) {
      problems.push({
        key,
        requested: value,
        applied: actual,
        message: `${key}: requested ${JSON.stringify(value)} but the daemon applied ${JSON.stringify(actual)}`,
      });
    }
  }
  return problems;
}

// =============================================================================
// TASK-1055 R2-F7 — boot resilience: one retry on the env placement
// =============================================================================
// The gateway plan carries the admin's "make default" placement (OD-4). A bad
// one — a card that is full, a split the engine refuses — used to be fatal at
// A-6 (`node load.mjs || die`), so the pod crash-looped and took ALL LLM
// traffic down with it, the very outcome the env floor exists to prevent.
//
// So a failed entry is retried EXACTLY ONCE with only its PLACEMENT reset: to
// the env plan's (LMS_PRELOAD_PLAN) placement for the same slug, else to no
// `load.gpuSplitConfig` at all (the daemon's default split). Every other knob
// — context, parallel, flash attention, KV quantization — is the governed
// value, unchanged: only the placement is suspected. If the fallback fails too
// the pod still dies; if there is no DIFFERENT placement to try there is no
// retry. A read-back drift (ReadBackError) is never retried: it is the daemon
// ignoring a key, not a placement fault, and the strict posture stands.

/** The applied configuration differs from what was sent. Never retried. */
export class ReadBackError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadBackError';
  }
}

const GPU_SPLIT_KEY = 'load.gpuSplitConfig';

const splitFieldOf = (request) => request.kvConfig.fields.find((field) => field.key === GPU_SPLIT_KEY)?.value;

/**
 * The fallback request for a failed preload entry, or `null` when the fallback
 * placement is the one that just failed.
 *
 * @param {{ identifier?: string, modelKey: string, kvConfig: {fields: Array} }} request
 * @param {{ env: object, gpuCount?: number }} ctx
 * @returns {{ request: object, placementSource: 'env-plan'|'daemon-default', note?: string } | null}
 */
export function preloadFallbackRequest(request, { env, gpuCount }) {
  const slug = request.identifier ?? request.modelKey;
  let split;
  let placementSource = 'daemon-default';
  let note;

  const raw = read(env, 'LMS_PRELOAD_PLAN');
  if (raw !== undefined) {
    let entries;
    try {
      entries = JSON.parse(raw);
    } catch {
      note = 'LMS_PRELOAD_PLAN is not valid JSON';
    }
    if (Array.isArray(entries)) {
      const at = entries.findIndex((entry) => typeof entry?.slug === 'string' && entry.slug.trim() === slug);
      if (at >= 0) {
        try {
          split = splitFieldOf(assemblePlanRequest(entries[at], `LMS_PRELOAD_PLAN[${at}]`, { env, gpuCount }));
          placementSource = 'env-plan';
        } catch (error) {
          if (!(error instanceof KvConfigError)) throw error;
          note = error.message;
        }
      }
    } else if (note === undefined) {
      note = 'LMS_PRELOAD_PLAN is not an array';
    }
  }

  if (stableStringify(split ?? null) === stableStringify(splitFieldOf(request) ?? null)) return null;

  const fields = request.kvConfig.fields.filter((field) => field.key !== GPU_SPLIT_KEY);
  if (split !== undefined) fields.push({ key: GPU_SPLIT_KEY, value: split });
  return {
    request: { ...request, kvConfig: { ...request.kvConfig, fields } },
    placementSource,
    ...(note === undefined ? {} : { note }),
  };
}

const causeOf = (error) => String(error?.message ?? error);

/**
 * Preload one entry: `attempt(request)`, and on a load failure ONE retry with
 * `fallbackFor(request)` (normally preloadFallbackRequest). I/O is injected.
 *
 * @returns {Promise<{ info: unknown, request: object, fellBack: boolean }>}
 * @throws the original error (drift, or nothing different to try), or one naming both causes.
 */
export async function preloadEntryWithFallback({ request, attempt, fallbackFor, log }) {
  try {
    return { info: await attempt(request), request, fellBack: false };
  } catch (error) {
    if (error instanceof ReadBackError) throw error;
    const slug = request.identifier ?? request.modelKey;
    const fallback = fallbackFor(request);
    if (!fallback) {
      log(`loader.preload_fallback slug=${slug}: no different placement to try — not retrying. Cause: ${causeOf(error)}`);
      throw error;
    }
    log(
      `WARNING loader.preload_fallback slug=${slug}: preload FAILED on the planned placement ` +
        `${JSON.stringify(splitFieldOf(request) ?? null)} (${causeOf(error)}); retrying ONCE on the ` +
        `${fallback.placementSource} placement ${JSON.stringify(splitFieldOf(fallback.request) ?? null)}` +
        `${fallback.note ? ` (${fallback.note})` : ''}. Fix the model's default placement in the console.`,
    );
    try {
      return { info: await attempt(fallback.request), request: fallback.request, fellBack: true };
    } catch (second) {
      if (second instanceof ReadBackError) throw second;
      throw new Error(
        `${slug} failed to preload on the planned placement (${causeOf(error)}) AND on the ` +
          `${fallback.placementSource} fallback placement (${causeOf(second)})`,
        { cause: second },
      );
    }
  }
}
