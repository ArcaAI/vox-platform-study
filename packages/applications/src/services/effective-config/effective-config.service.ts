// The read side of the config plane.
//
// Resolves the per-service SERVICE-LEVEL subset that the Python pull clients
// consume. It is a thin composition over the existing resolvers — the
// settings-registry effective facade (`global-kv` override lane), the
// `AiProviderConnection` ceilings (TASK-862) and the `AiRoutingPolicy` election/`AiModel` pair — and
// deliberately owns no data access of its own.
//
// TWO HOUSE CONSTRAINTS, both load-bearing:
//
//  1. SERVICE-LEVEL knobs ONLY, never per-request model choice. TEXT remains a
//     stateless gateway; the gateway injects `{provider, model}` per request.
//  2. PLATFORM SCOPE ONLY (owner decision D-1). This route is pinned to the
//     SYSTEM tenant and stays that way: one cached snapshot per service
//     process, forever. A per-tenant pull would scale cache-stampede and memory
//     with customer count. Anything that can vary by tenant travels the PUSH
//     channel — per-request gateway injection — instead. The registry enforces
//     the split by convention: a `maxScope: 'tenant'` descriptor does not
//     declare `consumedBy`.
//
// WHAT CHANGED, and why it is the whole point: the per-service payload used to
// be a hand-written `switch` over a `number | null` value type, so (a) adding
// one key meant four coordinated edits and (b) a non-number was SILENTLY
// coerced to the code default, which made strings, enums, URLs, booleans and
// label taxonomies impossible to serve at all. Both are gone: the payload is a
// registry QUERY on `SettingDescriptor.consumedBy`, and values are carried as
// `unknown`, validated against the DECLARED `dataType` and refused — never
// substituted — when they do not match.

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { IConfigService } from '../baseServices/_meta/config';
import { type AiModelEntity, AiModelRepository, ResourceStatusType } from '@arcaai/domains';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import type { AiModelServingProfile } from '@arcaai/types';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type { AiProviderConnectionResponse } from '../ai-provider-connection/dto';
import { AI_TASK_KEYS, type AiTaskKey } from '../ai-routing-policy/constants';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import type { AiModelService } from '../ai-model/aiModel.service';
import { derivedLocalPath } from '../ai-model/constants';
import { declaredContextLengthOf, platformServingProfileFrom, resolveServingProfile, servingProfileOf } from '../ai-model/serving-profile.util';
import {
  LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT,
  LM_STUDIO_FINALIZE_KV_FRACTION_KEY,
  LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT,
  LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_KEY,
  LM_STUDIO_LIVE_LANE_QUEUE_TIMEOUT_DEFAULT,
  LM_STUDIO_LIVE_LANE_QUEUE_TIMEOUT_KEY,
  LM_STUDIO_LIVE_LANE_SLOTS_DEFAULT,
  LM_STUDIO_LIVE_LANE_SLOTS_KEY,
  LM_STUDIO_SERVING_DEFAULTS,
  lmStudioKvBudgets,
  type LmStudioServingKey,
} from '../settings-registry/descriptors/lmstudio-serving.descriptors';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { MODEL_WEIGHT_SERVICES } from '../settings-registry/descriptors/service-runtime.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../settings-registry/registry';
import { isLogLevel } from '../baseServices/logging/transports/types';
import type { SettingDataType, SettingDescriptor } from '../settings-registry/registry.types';
import {
  EFFECTIVE_CONFIG_SERVICES,
  EffectiveConcurrency,
  EffectiveConfigResponse,
  EffectiveConfigServiceName,
  EffectiveConfigSource,
  EffectiveExternalGuardrail,
  EffectiveGeneration,
  EffectiveLmStudioPreload,
  EffectiveLmStudioServingConcurrency,
  EffectiveLmStudioServingPlan,
  EffectiveModelWeight,
  EffectiveObservability,
  EffectiveRedaction,
  EffectiveRetention,
  EffectiveRuntimeProfile,
  EffectiveSetting,
  IEffectiveConfigService,
} from './IEffectiveConfigService';

/** These keys are platform-owned; the cascade context is always the SYSTEM tenant (D-1). */
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Cascade tiers that are NOT a database answer, and therefore report as
 * `env-fallback` on the wire. Everything else means a stored row won.
 */
const NON_DB_SOURCE_SCOPES = new Set(['code-default', 'env-bootstrap']);

/** The `AiModel.provider` of the rows LM Studio serves (TASK-1031 preload). */
const LM_STUDIO_PROVIDER = 'lm-studio';

/**
 * The services served `runtimeProfiles`, and the `AiProviderConnection`
 * SERVICE whose SYSTEM rows supply them. TASK-862: a "runtime profile" on this
 * wire is now the platform's CONNECTION CEILINGS (`maxConcurrent` / `rpmLimit`
 * / `tpmLimit` / `timeoutS` on the SYSTEM `llm:<provider>` row), keyed
 * `modelSlug: ''` (provider-level) — the shape `apps/text`'s pool policy and
 * lane budgets already read. Hyper-parameters are ALWAYS null here: they moved
 * to the Agent (TASK-863). `nlp` is served an empty list (no connection plane).
 */
const RUNTIME_PROFILE_SERVICES: Partial<Record<EffectiveConfigServiceName, 'llm' | null>> = { text: 'llm', nlp: null };

/**
 * Task keys whose selected model a service materialises LOCALLY even though the
 * key lives under another service's prefix.
 *
 * One entry, and it is real: harness runs the MiniCheck entailer inside a
 * Temporal activity, but MiniCheck's selection lives under
 * `guardrail.groundedness` (harness has no task key of its own for it — see
 * `apps/harness/src/harness/models/source_resolver.py`). Without this the slug
 * harness looks up could never appear in its own `modelWeights` map.
 */
const CROSS_SERVICE_MODEL_WEIGHT_KEYS: Partial<Record<EffectiveConfigServiceName, readonly AiTaskKey[]>> = {
  harness: ['guardrail.groundedness'],
};

/**
 * One resolved registry key: its value plus which lane supplied it.
 *
 * `value: unknown` is the change that admits every data class. `null` means
 * UNRESOLVED (read failed, or the stored value did not match the declared
 * `dataType`) — the client keeps its bootstrap value. It is NEVER a stand-in
 * for the code default.
 */
interface ResolvedKey {
  value: unknown;
  source: EffectiveConfigSource;
}

function isKnownService(service: string): service is EffectiveConfigServiceName {
  return (EFFECTIVE_CONFIG_SERVICES as readonly string[]).includes(service);
}

/**
 * Does `value` match the type its descriptor DECLARES?
 *
 * The gate that replaced `typeof result.value === 'number' ? … : default`.
 * A mismatch is a control-plane defect (a hand-written row, a migration that
 * stored the wrong shape), and the safe response is to refuse the value so the
 * client keeps its own — never to quietly swap in a different one.
 */
export function matchesDataType(value: unknown, dataType: SettingDataType): boolean {
  switch (dataType satisfies SettingDataType) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      // `Number.isFinite` excludes NaN/Infinity, neither of which any consumer
      // can act on; `typeof` alone would let both through.
      return typeof value === 'number' && Number.isFinite(value);
    case 'string':
    case 'enum':
      return typeof value === 'string';
    case 'string[]':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    case 'json':
      return typeof value === 'object' && value !== null;
    case 'secret':
      // Unreachable: secrets are filtered out before resolution. Kept so the
      // switch stays exhaustive, and answering `false` means that if the filter
      // ever regressed, the value would be refused rather than served.
      return false;
  }
}

/** A connection with no opinion on any ceiling leaves the service on its own env values. */
function hasOpinion(row: AiProviderConnectionResponse): boolean {
  return row.maxConcurrent !== null || row.tpmLimit !== null || row.rpmLimit !== null || row.timeoutS !== null;
}

@Injectable()
export class EffectiveConfigService implements IEffectiveConfigService {
  private readonly logger = new Logger(EffectiveConfigService.name);
  /**
   * key → the degradation last reported for it. Every service re-pulls this config on its
   * readiness probe, so an unchanged degradation is reported once, not on every pull (log-line
   * contract §4.1). Bounded by the number of declared descriptors.
   */
  private readonly degradedKeys = new Map<string, string>();

  constructor(
    private readonly effectiveSettings: EffectiveSettingsService,
    // Optional so graphs that never serve text profiles (and unit tests) keep
    // working; an unwired service yields an empty profile list rather than a 500.
    @Optional() @Inject(IProviderConnectionService) private readonly connections?: IProviderConnectionService,
    // Optional for the same reason: an unwired pair yields NO `modelWeights`
    // block, which is exactly the state every consumer already handles (it is
    // what they saw before the block existed).
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routingPolicies?: IAiRoutingPolicyService,
    @Optional() private readonly aiModels?: AiModelService,
    // TASK-1031 — the SYSTEM `AiModel` rows behind `lmStudio.serving.preload`. Read through the
    // repository, not `AiModelService`, whose reads are super-admin-gated and this route has no
    // human caller. Optional: unwired = an empty preload, never a failed pull.
    @Optional() private readonly aiModelRepository?: AiModelRepository,
    // TASK-1055 wave 3 — the gateway's own `LMSTUDIO_AGENT_URL`, served to text as
    // `lmStudioServing.agentUrl` so text needs no env var for it. Optional: unwired = omitted.
    @Optional() @Inject(IConfigService) private readonly config?: IConfigService,
  ) {}

  async resolveForService(service: string): Promise<EffectiveConfigResponse> {
    if (!isKnownService(service)) {
      throw new ArgumentInvalidException(`Unknown service '${service}'. Expected one of: ${EFFECTIVE_CONFIG_SERVICES.join(', ')}.`);
    }

    // ONE registry query, ONE resolution pass. Every group below is a VIEW over
    // this map — nothing resolves a key twice, and nothing is reachable that the
    // descriptors did not declare for this service.
    const resolved = await this.resolveDeclaredKeys(service);

    const profileSource = RUNTIME_PROFILE_SERVICES[service];
    const [runtimeProfiles, modelWeights, lmStudioServing, observability] = await Promise.all([
      profileSource === undefined ? Promise.resolve(undefined) : this.listProfiles(profileSource),
      this.resolveModelWeights(service),
      this.lmStudioServingView(service),
      this.observabilityView(),
    ]);

    return {
      service,
      generatedAt: new Date().toISOString(),
      ...(runtimeProfiles ? { runtimeProfiles } : {}),
      ...this.retentionView(service, resolved),
      ...this.concurrencyView(resolved),
      ...this.redactionView(resolved),
      ...this.externalGuardrailView(resolved),
      ...this.generationView(resolved),
      ...(modelWeights ? { modelWeights } : {}),
      ...(lmStudioServing ? { lmStudioServing } : {}),
      settings: toWire(resolved),
      observability,
    };
  }

  /**
   * TASK-1180 — `observability`, for every service: the `logLevel` and
   * `logLevels` platform settings, the same values `PlatformKnobsBinder`
   * applies to the gateway. Never null and never invalid: an unresolved or
   * invalid level is served as the descriptor default, and an invalid map
   * entry is dropped (`resolveKey` already warned on a read failure).
   */
  private async observabilityView(): Promise<EffectiveObservability> {
    const levelDescriptor = HOPE_SETTINGS_REGISTRY.getOrThrow('logLevel');
    const [level, levels] = await Promise.all([this.resolveKey(levelDescriptor), this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow('logLevels'))]);

    const logLevel = isLogLevel(level.value) ? level.value : String(levelDescriptor.default ?? 'info');
    const logLevels: Record<string, string> = {};
    if (levels.value !== null && typeof levels.value === 'object' && !Array.isArray(levels.value)) {
      for (const [prefix, value] of Object.entries(levels.value as Record<string, unknown>)) {
        if (prefix.length > 0 && isLogLevel(value)) logLevels[prefix] = value;
      }
    }
    return { logLevel, logLevels };
  }

  /**
   * The registry query that replaced the `switch`: every non-secret descriptor
   * naming this service in `consumedBy`, resolved once.
   *
   * Secrets are filtered UNCONDITIONALLY, before resolution — a secret must not
   * traverse a config read surface even if a descriptor mistakenly declares
   * `consumedBy` (the settings facade refuses them too; this is the belt).
   */
  private async resolveDeclaredKeys(service: EffectiveConfigServiceName): Promise<Map<string, ResolvedKey>> {
    const descriptors = HOPE_SETTINGS_REGISTRY.list().filter((d) => d.sensitivity !== 'secret' && d.consumedBy?.includes(service));

    const entries = await Promise.all(descriptors.map(async (descriptor) => [descriptor.key, await this.resolveKey(descriptor)] as const));
    return new Map(entries);
  }

  /**
   * The platform's ENABLED `AiProviderConnection` rows for one service,
   * projected onto the runtime-profile wire shape (TASK-862). SYSTEM rows only:
   * this is a platform-level pull with no tenant in CLS (the controller pins
   * SYSTEM), and the ceilings on the platform account are what the shared
   * provider pool must respect. A tenant's own BYO ceilings ride the request
   * fold instead.
   */
  private async listProfiles(service: 'llm' | null): Promise<EffectiveRuntimeProfile[]> {
    if (service === null || !this.connections) {
      return [];
    }

    const rows = await this.connections.list(service, SYSTEM_TENANT_ID);
    return rows
      .filter((row) => row.enabled)
      .map((row) => ({
        provider: row.provider,
        modelSlug: '',
        temperature: null,
        topP: null,
        maxTokens: null,
        contextLength: null,
        maxConcurrent: row.maxConcurrent,
        tpmLimit: row.tpmLimit,
        rpmLimit: row.rpmLimit,
        timeoutS: row.timeoutS,
        keepAliveSeconds: null,
        extraJson: null,
        source: hasOpinion(row) ? 'db' : 'env-fallback',
      }));
  }

  /**
   * The frozen `retention` view over the already-resolved map.
   *
   * `text` gets ttlSeconds ONLY: it owns no cache, so `maxModels`/`maxMemoryMb`
   * are meaningless there and stay null rather than being invented.
   * `maxMemoryMb` remains stt-only (its historical MB budget).
   *
   * A service with no `modelCache.ttlSeconds` descriptor gets NO `retention`
   * group at all, which every client reads as "leave your own values alone".
   * Since TASK-872 that is guardrail's case: its three cache keys were removed
   * for having no reader, so the group is simply absent for it.
   */
  private retentionView(service: EffectiveConfigServiceName, resolved: Map<string, ResolvedKey>): { retention?: EffectiveRetention } {
    const ttl = resolved.get(`${service}.modelCache.ttlSeconds`);
    if (!ttl) return {};

    if (service === 'text') {
      return { retention: { ttlSeconds: numberOrNull(ttl), maxModels: null, maxMemoryMb: null, source: ttl.source } };
    }

    const maxModels = resolved.get(`${service}.modelCache.maxModels`);
    const maxMemoryMb = resolved.get(`${service}.modelCache.maxMemoryMb`);

    return {
      retention: {
        ttlSeconds: numberOrNull(ttl),
        maxModels: numberOrNull(maxModels),
        maxMemoryMb: numberOrNull(maxMemoryMb),
        source: groupSource([ttl, maxModels, maxMemoryMb]),
      },
    };
  }

  /**
   * The frozen `concurrency` view. Each field names the ONE key that feeds it;
   * a service whose descriptors declare none of them gets no group at all,
   * which is what a client reads as "leave my own values alone".
   */
  private concurrencyView(resolved: Map<string, ResolvedKey>): { concurrency?: EffectiveConcurrency } {
    const maxConcurrent = resolved.get('nlp.inference.maxConcurrent');
    const workerConcurrency = resolved.get('stt.workers.concurrency');
    const streamingMaxConcurrent = resolved.get('stt.streaming.maxConcurrent');
    const peerCallMaxConcurrent = resolved.get('nlp.peerCall.maxConcurrent');

    const present = [maxConcurrent, workerConcurrency, streamingMaxConcurrent, peerCallMaxConcurrent].filter(isPresent);
    if (present.length === 0) return {};

    return {
      concurrency: {
        maxConcurrent: numberOrNull(maxConcurrent),
        workerConcurrency: numberOrNull(workerConcurrency),
        streamingMaxConcurrent: numberOrNull(streamingMaxConcurrent),
        peerCallMaxConcurrent: numberOrNull(peerCallMaxConcurrent),
        source: groupSource(present),
      },
    };
  }

  /**
   * guardrail's PHI-redaction view. Same degradation contract as retention: an
   * unresolved value yields null and guardrail keeps its own built-in chunk
   * bound, which is a real bound — never "unbounded".
   */
  private redactionView(resolved: Map<string, ResolvedKey>): { redaction?: EffectiveRedaction } {
    const chunkChars = resolved.get('guardrail.redact.chunkChars');
    if (!chunkChars) return {};
    return { redaction: { chunkChars: numberOrNull(chunkChars), source: chunkChars.source } };
  }

  /**
   * TEXT's `externalGuardrail` view — the PLATFORM half of the input-moderation
   * posture.
   *
   * Hand-shaped, like every group above it, and for the same reason: the field
   * names on the wire are `enabled` / `timeoutS` / … while the registry keys are
   * `text.externalGuardrail.enabled` / `.timeoutS` / …, and `apps/text` reads
   * the FORMER (`core/effective_config.py::external_guardrail`). A generic
   * dotted-key fold would serve `{"text.externalGuardrail.enabled": …}`, which
   * that consumer does not read — the generic `settings` map already carries
   * exactly that, and carrying it is what proved insufficient.
   *
   * Presence is keyed on the timeout (the platform switch and `requireMedical` were removed —
   * screening and the medical judge always run): a service whose descriptors declare none
   * of these keys gets NO group, which every client reads as "leave my own
   * values alone".
   */
  private externalGuardrailView(resolved: Map<string, ResolvedKey>): { externalGuardrail?: EffectiveExternalGuardrail } {
    const timeoutS = resolved.get('text.externalGuardrail.timeoutS');
    if (!timeoutS) return {};

    const maxRetries = resolved.get('text.externalGuardrail.maxRetries');
    const retryBackoffMs = resolved.get('text.externalGuardrail.retryBackoffMs');
    const includeReasoning = resolved.get('text.externalGuardrail.includeReasoning');

    return {
      externalGuardrail: {
        timeoutS: numberOrNull(timeoutS),
        maxRetries: numberOrNull(maxRetries),
        retryBackoffMs: numberOrNull(retryBackoffMs),
        includeReasoning: booleanOrNull(includeReasoning),
        source: groupSource([timeoutS, maxRetries, retryBackoffMs, includeReasoning]),
      },
    };
  }

  /**
   * TEXT's `generation` view — the platform hyperparameter profile.
   *
   * Same shape contract as above: `apps/text` reads `temperature` / `topP` /
   * `maxTokens` off `raw["generation"]`, and treats an omitted key as "keep the
   * in-code floor" rather than as a zero.
   *
   * TASK-1001 OD-10 — `frequencyPenalty` / `presencePenalty` ride the SAME group
   * under those names: the platform default decode-time repetition pressure,
   * applied by `apps/text` only to a request that states none of its own.
   */
  private generationView(resolved: Map<string, ResolvedKey>): { generation?: EffectiveGeneration } {
    const temperature = resolved.get('text.generation.temperature');
    const topP = resolved.get('text.generation.topP');
    const maxTokens = resolved.get('text.generation.maxTokens');
    const frequencyPenalty = resolved.get('text.generation.frequencyPenalty');
    const presencePenalty = resolved.get('text.generation.presencePenalty');

    const present = [temperature, topP, maxTokens, frequencyPenalty, presencePenalty].filter(isPresent);
    if (present.length === 0) return {};

    return {
      generation: {
        temperature: numberOrNull(temperature),
        topP: numberOrNull(topP),
        maxTokens: numberOrNull(maxTokens),
        frequencyPenalty: numberOrNull(frequencyPenalty),
        presencePenalty: numberOrNull(presencePenalty),
        source: groupSource(present),
      },
    };
  }

  /**
   * `modelWeights`: slug → where the weights come from, for the models this
   * service's SYSTEM routing elections select.
   *
   * Served only to services that hold weights in their OWN process
   * (`MODEL_WEIGHT_SERVICES`) — `text` is excluded because it holds none, its
   * models being served by remote engines. Resolution is SYSTEM-tenant, like
   * everything else on this route (D-1): these are the platform's selections.
   *
   * That list is deliberately NOT `MODEL_CACHE_SERVICES` (TASK-872): guardrail
   * declares no cache-retention knobs any more and still needs to be told where
   * its weights live.
   *
   * Fail-SAFE throughout. A task with no selection, a slug with no registry row,
   * or a resolver that throws each contributes nothing rather than failing the
   * pull — every consumer already treats an absent entry as "use my bootstrap
   * path", so a degraded control plane leaves them exactly where they are.
   */
  private async resolveModelWeights(service: EffectiveConfigServiceName): Promise<Record<string, EffectiveModelWeight> | undefined> {
    if (!this.routingPolicies || !this.aiModels) return undefined;
    if (!(MODEL_WEIGHT_SERVICES as readonly string[]).includes(service)) return undefined;

    const taskKeys = [...AI_TASK_KEYS.filter((key) => key.startsWith(`${service}.`)), ...(CROSS_SERVICE_MODEL_WEIGHT_KEYS[service] ?? [])];
    if (taskKeys.length === 0) return undefined;

    const weights: Record<string, EffectiveModelWeight> = {};

    await Promise.all(
      taskKeys.map(async (taskKey) => {
        try {
          const resolved = await this.routingPolicies!.resolveDefault(SYSTEM_TENANT_ID, taskKey, { systemOnly: true });
          const slug = resolved.model?.slug ?? null;
          if (!slug || weights[slug]) return;

          const model = await this.aiModels!.getBySlug(slug);
          if (!model) return;

          weights[slug] = {
            sourceUri: model.sourceUri,
            // TASK-890 §3.11 — DERIVED from the bucket identity, never the column.
            localPath: derivedLocalPath(model),
            checksum: model.checksum ?? null,
          };
        } catch (error) {
          this.logger.warn({
            message: 'Model-weight resolution failed — the key is omitted and the client keeps its bootstrap path',
            service,
            taskKey,
            error,
          });
        }
      }),
    );

    return Object.keys(weights).length > 0 ? weights : undefined;
  }

  /**
   * TASK-1031 — `lmStudioServing`: the ONE governed LM Studio capacity number, and for the
   * LM Studio pod the whole boot plan.
   *
   *  - `text` gets `{ parallel }` — the effective `lmStudio.serving.parallel`, which sizes its
   *    lm-studio user lane AND internal judge lane (D-1/D-3) — and `liveLaneSlots` (TASK-1062 D-2 A),
   *    the live-documentation lane's reserved share of it, clamped to `[1, parallel]`.
   *  - `lmstudio` gets the platform defaults plus every `lmStudio.serving.preload` model, its
   *    profile resolved model `_metadata.serving` -> platform default (D-8/D-9). A model that
   *    declares no `gpuSplit` is placed on `defaults.gpu`; one that does owns its placement.
   *
   * Served as a hand-shaped view, not via `consumedBy`, because the pod needs RESOLVED
   * per-model profiles, which no flat key carries.
   *
   * These keys are `open-to-default`, so an unresolved one (a backend error, a mistyped row)
   * answers with the family's declared default — the pod and TEXT always receive a number.
   * A preload slug with no SYSTEM LM Studio row, or whose lookup throws, is SKIPPED with a
   * warning: one bad entry must not cost the pod the rest of its plan.
   */
  private async lmStudioServingView(
    service: EffectiveConfigServiceName,
  ): Promise<EffectiveLmStudioServingPlan | EffectiveLmStudioServingConcurrency | undefined> {
    if (service === 'text') {
      const parallel = (await this.lmStudioValue('lmStudio.serving.parallel')) as number;
      // TASK-1062 D-2 A — the live lane's reserved share, never served above `parallel`.
      const live = (await this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow(LM_STUDIO_LIVE_LANE_SLOTS_KEY))).value;
      const liveLaneSlots = Math.max(1, Math.min(typeof live === 'number' ? live : LM_STUDIO_LIVE_LANE_SLOTS_DEFAULT, parallel));
      // How long a live generation may wait for a permit before text refuses it.
      const wait = (await this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow(LM_STUDIO_LIVE_LANE_QUEUE_TIMEOUT_KEY))).value;
      const liveLaneQueueTimeoutS = typeof wait === 'number' && wait > 0 ? wait : LM_STUDIO_LIVE_LANE_QUEUE_TIMEOUT_DEFAULT;
      // How much of the shared KV cache the live generations in flight may hold before a live
      // generation stops borrowing user-lane permits.
      const context = (await this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_KEY))).value;
      const liveSetting = typeof context === 'number' && context > 0 ? context : LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT;
      // TASK-1069 S2 — the KV pool is the served context window (kv_unified: one pool, not per slot).
      // The user-lane (finalize) share and the live share are derived from it and always sum within it.
      const pool = (await this.lmStudioValue('lmStudio.serving.contextLength')) as number;
      const fractionValue = (await this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow(LM_STUDIO_FINALIZE_KV_FRACTION_KEY))).value;
      const fraction =
        typeof fractionValue === 'number' && fractionValue >= 0.1 && fractionValue <= 0.9 ? fractionValue : LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT;
      const { finalizeKvBudgetTokens, liveLaneContextTokens } = lmStudioKvBudgets(pool, liveSetting, fraction);
      const agentUrl = this.lmStudioAgentUrl();
      const concurrency = { parallel, liveLaneSlots, liveLaneQueueTimeoutS, liveLaneContextTokens, finalizeKvBudgetTokens };
      return agentUrl ? { ...concurrency, agentUrl } : concurrency;
    }
    if (service !== 'lmstudio') return undefined;

    const keys = Object.keys(LM_STUDIO_SERVING_DEFAULTS).filter((key) => key.startsWith('lmStudio.serving.')) as LmStudioServingKey[];
    const values = Object.fromEntries(await Promise.all(keys.map(async (key) => [key, await this.lmStudioValue(key)] as const))) as Record<
      LmStudioServingKey,
      unknown
    >;

    const context = lmStudioServingContextFrom(values);

    const preload: EffectiveLmStudioPreload[] = [];
    const seen = new Set<string>();
    for (const requested of values['lmStudio.serving.preload'] as string[]) {
      const entry = await this.resolvePreload(requested, context);
      if (entry && !seen.has(entry.slug)) {
        seen.add(entry.slug);
        preload.push(entry);
      }
    }

    return { defaults: context.defaults, preload, profiles: await this.resolveProfiles(context) };
  }

  /**
   * TASK-1055 wave 3 (G1) — a profile for EVERY enabled SYSTEM lm-studio row, resolved with
   * `lmStudioPreloadEntryFor` like `preload`. Unlike `preload` (served as resolved), a row whose
   * profile has problems is SKIPPED: an on-request load must not apply a profile nobody can
   * vouch for, and the agent then answers `MODEL_UNKNOWN` and LM Studio JIT-loads as before.
   * A failed read is an empty list, never a failed pull.
   */
  private async resolveProfiles(context: LmStudioServingContext): Promise<EffectiveLmStudioPreload[]> {
    if (!this.aiModelRepository) return [];
    let rows: AiModelEntity[];
    try {
      rows = await this.aiModelRepository.findAll({
        filters: { tenantId: SYSTEM_TENANT_ID, provider: LM_STUDIO_PROVIDER, resourceStatus: ResourceStatusType.ENABLED } as never,
      });
    } catch (error) {
      this.logger.warn({
        message: 'LM Studio profile rows could not be read — no profiles served',
        error,
      });
      return [];
    }

    const bySlug = new Map<string, EffectiveLmStudioPreload>();
    for (const row of rows) {
      const { entry, problems } = lmStudioPreloadEntryFor(row, context);
      if (problems.length > 0) {
        this.logger.warn({ message: 'LM Studio profile is incoherent — skipped', slug: row.slug, problems });
        continue;
      }
      if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
    }
    return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /** TASK-1055 wave 3 — the LM Studio residency agent text asks to ensure a model is loaded; null when unset. */
  private lmStudioAgentUrl(): string | null {
    // The key set is wider than the shared `IAppConfig` typing knows (same read as residency-agent.client.ts).
    const read = this.config?.getConfigValue as ((key: string) => unknown) | undefined;
    const url = read
      ? String(read.call(this.config, 'LMSTUDIO_AGENT_URL') ?? '')
          .trim()
          .replace(/\/+$/, '')
      : '';
    return url || null;
  }

  /** One `lmStudio.serving.*` key, falling back to its declared default when unresolved. */
  private async lmStudioValue(key: LmStudioServingKey): Promise<unknown> {
    const resolved = await this.resolveKey(HOPE_SETTINGS_REGISTRY.getOrThrow(key));
    const fallback: unknown = LM_STUDIO_SERVING_DEFAULTS[key];
    return resolved.value === null ? (Array.isArray(fallback) ? [...fallback] : fallback) : resolved.value;
  }

  private async resolvePreload(requested: string, context: LmStudioServingContext): Promise<EffectiveLmStudioPreload | null> {
    if (!this.aiModelRepository) return null;
    try {
      // By catalogue slug first, then by LM Studio model key (`sourceUri`) — the two differ
      // for `lms-gemma-4-e2b-it-qat` / `gemma-4-e2b-it-qat`.
      const bySlug = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, requested);
      const row =
        bySlug && bySlug.provider === LM_STUDIO_PROVIDER
          ? bySlug
          : await this.aiModelRepository.findByProviderAndSourceUri(SYSTEM_TENANT_ID, LM_STUDIO_PROVIDER, requested);
      if (!row) {
        this.logger.warn({ message: 'LM Studio preload slug has no SYSTEM lm-studio AiModel row — skipped', slug: requested });
        return null;
      }

      const { entry, problems } = lmStudioPreloadEntryFor(row, context);
      if (problems.length > 0) {
        this.logger.warn({ message: 'LM Studio preload profile is incoherent — served as resolved', slug: requested, problems });
      }
      return entry;
    } catch (error) {
      this.logger.warn({
        message: 'LM Studio preload resolution failed — the entry is skipped',
        slug: requested,
        error,
      });
      return null;
    }
  }

  /**
   * Resolve ONE descriptor, typed.
   *
   * A control-plane read failure is NOT an endpoint failure: it degrades to
   * `env-fallback` with a null value, so the client keeps its bootstrap value
   * and the service behaves exactly as it does today (deterministic
   * degradation). Logged once per read so the condition stays visible.
   *
   * A TYPE mismatch degrades the same way, and for the same reason — but note
   * what it explicitly does NOT do: substitute `descriptor.default`. That
   * substitution is what made this path numeric-only, and it hid the defect
   * from operators by serving a plausible value.
   */
  private async resolveKey(descriptor: SettingDescriptor): Promise<ResolvedKey> {
    const { key, dataType } = descriptor;
    try {
      const result = await this.effectiveSettings.resolveEffective(key, {
        tenantId: SYSTEM_TENANT_ID,
        departmentId: null,
        doctorId: null,
      });

      if (!matchesDataType(result.value, dataType)) {
        this.reportDegraded(key, `type:${typeof result.value}`, {
          message: 'Effective-config value does not match its declared dataType — refusing it (no default is substituted)',
          key,
          dataType,
          received: typeof result.value,
        });
        return { value: null, source: 'env-fallback' };
      }
      this.reportResolved(key);

      // The facade reports the winning cascade tier. Two of them mean "nothing
      // in the DATABASE answered": `code-default` (the descriptor default) and
      // `env-bootstrap` (the pre-SYSTEM-row `MINIO_*` fallback the storage
      // cascade ends in). Both are `env-fallback` on the wire — labelling a
      // bootstrap value `db` would tell an operator the platform row is
      // configured when it is not.
      return { value: result.value, source: NON_DB_SOURCE_SCOPES.has(result.sourceScope) ? 'env-fallback' : 'db' };
    } catch (error) {
      const reason = error instanceof Error ? `error:${error.name}:${error.message}` : `error:${String(error)}`;
      this.reportDegraded(key, reason, {
        message: 'Effective-config key read failed — degrading to env-fallback',
        key,
        error,
      });
      return { value: null, source: 'env-fallback' };
    }
  }

  /** Warn when a key starts degrading or degrades for a different reason; stay quiet on a repeat. */
  private reportDegraded(key: string, reason: string, entry: Record<string, unknown>): void {
    if (this.degradedKeys.get(key) === reason) return;
    this.degradedKeys.set(key, reason);
    this.logger.warn(entry);
  }

  /** One line when a previously degraded key resolves again. */
  private reportResolved(key: string): void {
    if (this.degradedKeys.delete(key)) {
      this.logger.log({ message: 'Effective-config key resolves again', key });
    }
  }
}

/**
 * TASK-1031 — the platform half of the LM Studio boot plan, from the resolved `lmStudio.serving.*`
 * values: the platform profile WITHOUT its gpuSplit strategy (placement for a model that declares
 * none is the single `gpu` index, never a platform-wide split), that strategy, the GPU index and
 * the plan `defaults`.
 *
 * TASK-1055 — exported so the residency controller builds an LM Studio `load_spec` with EXACTLY
 * the resolution the boot plan uses (a console reload must come back as the pod's own boot load did).
 */
export interface LmStudioServingContext {
  platform: AiModelServingProfile;
  platformStrategy: string;
  gpu: number;
  defaults: {
    contextLength: number;
    parallel: number;
    gpu: number;
    flashAttention: boolean | null;
    kvCacheQuant: AiModelServingProfile['kvCacheQuant'] | null;
  };
}

export function lmStudioServingContextFrom(values: Partial<Record<LmStudioServingKey, unknown>>): LmStudioServingContext {
  const { gpuSplit: platformSplit, ...platform } = platformServingProfileFrom(values);
  const platformStrategy = platformSplit?.strategy ?? LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.gpuSplitStrategy'];
  const gpu = (values['lmStudio.serving.gpu'] as number | undefined) ?? LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.gpu'];
  return {
    platform,
    platformStrategy,
    gpu,
    defaults: {
      contextLength: platform.contextLength ?? LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.contextLength'],
      parallel: platform.parallel ?? LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.parallel'],
      gpu,
      flashAttention: platform.flashAttention ?? null,
      kvCacheQuant: platform.kvCacheQuant ?? null,
    },
  };
}

/**
 * TASK-1031 — ONE model's boot-plan entry: its `_metadata.serving` resolved model -> platform
 * (`resolveServingProfile`), a model-declared split taking the platform strategy when it names
 * none, and the platform GPU for a model that declares no split. `problems` are the resolved
 * profile's coherence violations (served as resolved; the caller decides whether to warn).
 *
 * TASK-1055 — shared by the boot plan and the residency controller's LM Studio `load_spec`.
 */
export function lmStudioPreloadEntryFor(
  row: Pick<AiModelEntity, 'metaData' | 'sourceUri'>,
  context: LmStudioServingContext,
): { entry: EffectiveLmStudioPreload; problems: string[] } {
  const model = servingProfileOf(row);
  const { profile, problems } = resolveServingProfile(model, context.platform, { declaredContextLength: declaredContextLengthOf(row) });
  // A model-declared split that names no strategy takes the platform strategy.
  const gpuSplit = model?.gpuSplit ? { ...structuredClone(model.gpuSplit), strategy: model.gpuSplit.strategy ?? context.platformStrategy } : null;
  return {
    entry: {
      slug: row.sourceUri,
      contextLength: profile.contextLength ?? context.defaults.contextLength,
      parallel: profile.parallel ?? context.defaults.parallel,
      flashAttention: profile.flashAttention ?? null,
      gpuSplit,
      gpu: gpuSplit ? null : context.gpu,
      kvCacheQuant: profile.kvCacheQuant ?? null,
    },
    problems,
  };
}

/** The resolved map as it goes on the wire, carrying each key's declared type. */
function toWire(resolved: Map<string, ResolvedKey>): Record<string, EffectiveSetting> {
  const out: Record<string, EffectiveSetting> = {};
  for (const [key, entry] of resolved) {
    out[key] = {
      value: entry.value,
      dataType: HOPE_SETTINGS_REGISTRY.getOrThrow(key).dataType,
      source: entry.source,
    };
  }
  return out;
}

function isPresent(entry: ResolvedKey | undefined): entry is ResolvedKey {
  return entry !== undefined;
}

/**
 * Narrow a resolved value for one of the FROZEN numeric group fields.
 *
 * Every key feeding those fields declares `dataType: 'number'`, so this only
 * ever fires on an unresolved (null) value. It is not the old blanket
 * coercion — that applied to EVERY key regardless of declared type, which is
 * precisely what kept non-numeric values off this route.
 */
function numberOrNull(entry: ResolvedKey | undefined): number | null {
  return typeof entry?.value === 'number' ? entry.value : null;
}

/**
 * The boolean counterpart of `numberOrNull`, for the frozen boolean group
 * fields. Same contract: only ever fires on an unresolved (null) value, because
 * every key feeding those fields declares `dataType: 'boolean'` — and a
 * type-mismatched value was already refused upstream in `resolveKey`.
 *
 * `null`, not `false`. A control plane with no answer must never be read as an
 * answer of "off": `apps/text` keeps its own floor on null, and `false` would
 * override a floor of `true` (`requireMedical`) with an opinion nobody stated.
 */
function booleanOrNull(entry: ResolvedKey | undefined): boolean | null {
  return typeof entry?.value === 'boolean' ? entry.value : null;
}

/** A group reads as `db` only if at least one of its keys was overridden. */
function groupSource(keys: (ResolvedKey | undefined)[]): EffectiveConfigSource {
  return keys.some((k) => k?.source === 'db') ? 'db' : 'env-fallback';
}
