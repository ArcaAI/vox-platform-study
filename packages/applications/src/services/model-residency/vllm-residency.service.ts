import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AiModelRepository, ResourceType, SYSTEM_TENANT_ID, SysEventType, type AiModelEntity } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../common/base.service';
import { isSuperAdmin } from '../../common/tenant-guards';
import type { IActiveUserContext } from '../../interfaces';
import { buildResolvedServingSpec } from '../ai-model/serving-spec/build-resolved-serving-spec';
import { IRedisCacheService } from '../baseServices/redis';
import { VLLM_POOLS_KEY } from '../settings-registry/descriptors/vllm.descriptors';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { SettingsRegistryWriteService } from '../settings-registry/settings-registry-write.service';
import type {
  VllmPoolModelResponse,
  VllmPoolResidencyResponse,
  VllmReplicaModelStatus,
  VllmReplicaResponse,
  VllmResidencyChangeResponse,
  VllmResidencyLoadRequest,
  VllmResidencyOutcome,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyViewResponse,
} from './dto/vllm-residency.dto';
import type { IVllmResidencyService } from './IVllmResidencyService';
import {
  VLLM_HEARTBEAT_TTL_SECONDS,
  parseVllmHeartbeat,
  podFromHeartbeatKey,
  replicaStatusFor,
  vllmEvict,
  vllmHeartbeatScanPattern,
  vllmPin,
  vllmUnpin,
  type VllmHeartbeat,
  type VllmPoolsConfig,
} from './vllm-residency';

type Replica = { pod: string; heartbeat: VllmHeartbeat };
type Replicas = { heartbeat: 'live' | 'unavailable'; replicas: Replica[] };
type Target = { row: AiModelEntity; pool: string; pools: VllmPoolsConfig; vramGiB: number };

/**
 * TASK-1164 lane A (AC-3 Load, AC-4 Unload) — the GATEWAY half of declarative vllm residency
 * (OD-2). Nothing here calls a vllm replica: residency is per POD, and a call through the Service
 * lands on a random one (the TASK-1055 lesson). A change is ONE write of `vllm.pools` through the
 * settings write lane — which enforces the platform-only descriptor, validates the map (a slug is
 * never both pinned and evicted), compares-and-sets on the row version and publishes
 * `arca:config:invalidate` — and every replica converges on it. Residency is read back from each
 * replica's Redis heartbeat (`vllm:residency:<pool>:<pod>`, SCAN only).
 *
 * The model is the SYSTEM catalogue row of the slug: this surface is tenant-less, and a request
 * with no tenant context resolves SYSTEM only. `pins` / `evict` name slugs, and the vllm side
 * applies them to the SYSTEM row (a tenant's own row of the slug is untouched).
 */
@Injectable()
export class VllmResidencyService extends BaseService implements IVllmResidencyService {
  private readonly logger = new Logger(VllmResidencyService.name);

  constructor(
    private readonly aiModels: AiModelRepository,
    private readonly effectiveSettings: EffectiveSettingsService,
    private readonly settingsWrite: SettingsRegistryWriteService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: IRedisCacheService,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async getView(): Promise<VllmResidencyViewResponse> {
    this.assertPlatformAdmin('read vLLM residency');
    const pools = await this.readPools();
    const names = Object.keys(pools).sort();
    const redisUp = this.redisUp();
    const perPool = await Promise.all(names.map((pool) => this.readReplicas(pool, redisUp)));
    const slugs = [
      ...new Set(
        names.flatMap((name, i) => [
          ...pools[name].pins,
          ...(pools[name].evict ?? []),
          ...perPool[i].replicas.flatMap((r) => r.heartbeat.loaded.map((e) => e.slug)),
        ]),
      ),
    ];
    const rows = slugs.length > 0 ? await this.aiModels.findBySlugs(SYSTEM_TENANT_ID, slugs) : [];
    const rowBySlug = new Map(rows.map((r) => [r.slug, r]));

    return {
      heartbeat: redisUp ? 'live' : 'unavailable',
      heartbeatTtlSeconds: VLLM_HEARTBEAT_TTL_SECONDS,
      pools: names.map((pool, i): VllmPoolResidencyResponse => {
        const config = pools[pool];
        const { replicas } = perPool[i];
        const evict = config.evict ?? [];
        const poolSlugs = [...new Set([...config.pins, ...evict, ...replicas.flatMap((r) => r.heartbeat.loaded.map((e) => e.slug))])].sort();
        return {
          pool,
          acceptedKinds: [...config.acceptedKinds],
          vramBudgetGiB: config.vramBudgetGiB,
          maxResidentEngines: config.maxResidentEngines,
          pins: [...config.pins],
          evict: [...evict],
          replicas: replicas.map(toReplicaResponse),
          models: poolSlugs.map((slug): VllmPoolModelResponse => {
            const row = rowBySlug.get(slug);
            return {
              modelRef: slug,
              aiModelId: row?.id ?? null,
              pinned: config.pins.includes(slug),
              evicted: evict.includes(slug),
              replicas: replicas.map((r) => ({
                pod: r.pod,
                // No SYSTEM row: fall back to the slug the replica reports (a row deleted since it loaded).
                status: row ? replicaStatusFor(r.heartbeat, row) : r.heartbeat.loaded.some((e) => e.slug === slug) ? 'loaded' : 'absent',
              })),
            };
          }),
        };
      }),
    };
  }

  async load(request: VllmResidencyLoadRequest): Promise<VllmResidencyChangeResponse> {
    this.assertPlatformAdmin('load a vLLM model');
    return this.keepResident(request.modelRef, request.pool, 'model-residency.load', request.reason?.trim() || null);
  }

  async pin(request: VllmResidencyPinRequest): Promise<VllmResidencyChangeResponse> {
    this.assertPlatformAdmin('pin a vLLM model');
    if (request.pinned) return this.keepResident(request.modelRef, request.pool, 'model-residency.pin', null);

    const target = await this.resolveTarget(request.modelRef, request.pool);
    const { pool, pools, row } = target;
    if (!pools[pool].pins.includes(row.slug)) return this.respond('not_pinned', target, pools);
    const next = vllmUnpin(pools, pool, row.slug);
    await this.writePools(next);
    this.audit('model-residency.unpin', { pool, modelRef: row.slug });
    return this.respond('unpinned', target, next);
  }

  async unload(request: VllmResidencyUnloadRequest): Promise<VllmResidencyChangeResponse> {
    this.assertPlatformAdmin('unload a vLLM model');
    const force = request.force === true;
    const reason = request.reason?.trim() || null;
    const target = await this.resolveTarget(request.modelRef, request.pool);
    const { pool, pools, row } = target;
    const config = pools[pool];
    const pinned = config.pins.includes(row.slug);
    if (pinned && !force) {
      throw new ConflictException({
        code: 'ENGINE_PINNED',
        message: `'${row.slug}' is pinned on pool ${pool}; pass force=true to unpin and unload it.`,
        pool,
      });
    }
    if (!pinned && (config.evict ?? []).includes(row.slug)) return this.respond('already_evicted', target, pools);
    const next = vllmEvict(pools, pool, row.slug);
    await this.writePools(next);
    this.audit('model-residency.unload', { pool, modelRef: row.slug, force, reason, wasPinned: pinned });
    return this.respond('evicted', target, next);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async keepResident(
    modelRef: string,
    requestedPool: string | null | undefined,
    action: 'model-residency.load' | 'model-residency.pin',
    reason: string | null,
  ): Promise<VllmResidencyChangeResponse> {
    const target = await this.resolveTarget(modelRef, requestedPool);
    const { pool, pools, row, vramGiB } = target;
    const config = pools[pool];
    // AC-3 — refused before ANY replica tries (and before anything is written): a model that can
    // never fit the pool's budget would only fail on every replica at admission.
    if (vramGiB > config.vramBudgetGiB) {
      throw new ConflictException({
        code: 'VRAM_BUDGET_EXCEEDED',
        message: `'${row.slug}' needs ${vramGiB} GiB; pool ${pool} has a budget of ${config.vramBudgetGiB} GiB.`,
        pool,
        vramGiB,
        vramBudgetGiB: config.vramBudgetGiB,
      });
    }
    if (config.pins.includes(row.slug) && !(config.evict ?? []).includes(row.slug)) return this.respond('already_pinned', target, pools);
    const next = vllmPin(pools, pool, row.slug);
    await this.writePools(next);
    this.audit(action, { pool, modelRef: row.slug, vramGiB, reason });
    return this.respond('pinned', target, next);
  }

  /** The SYSTEM row of the slug, the pool that serves it, and the engine size — 404 / 400 / 409 named. */
  private async resolveTarget(modelRef: string, requestedPool: string | null | undefined): Promise<Target> {
    const row = await this.aiModels.findBySlug(SYSTEM_TENANT_ID, modelRef);
    if (!row) throw new NotFoundException({ code: 'MODEL_UNKNOWN', message: `No platform catalogue model '${modelRef}'.` });
    const built = buildResolvedServingSpec(row);
    if (built.ok === false) {
      throw new ConflictException({
        code: 'MODEL_NOT_SERVABLE',
        message: `vLLM cannot serve '${modelRef}' (${built.reason}).`,
        reason: built.reason,
      });
    }
    const { kind, engine } = built.spec;
    const pools = await this.readPools();

    if (requestedPool) {
      const config = pools[requestedPool];
      if (!config)
        throw new NotFoundException({ code: 'POOL_UNKNOWN', message: `vllm.pools declares no pool '${requestedPool}'.`, pool: requestedPool });
      if (!config.acceptedKinds.includes(kind)) {
        throw new ConflictException({
          code: 'KIND_NOT_ACCEPTED',
          message: `Pool ${requestedPool} accepts ${config.acceptedKinds.join(', ')}; '${modelRef}' is ${kind}.`,
          pool: requestedPool,
          kind,
        });
      }
      return { row, pool: requestedPool, pools, vramGiB: engine.vramGiB };
    }
    const candidates = Object.keys(pools)
      .filter((name) => pools[name].acceptedKinds.includes(kind))
      .sort();
    if (candidates.length === 0) {
      throw new ConflictException({ code: 'POOL_UNAVAILABLE', message: `No vLLM pool accepts ${kind} models.`, kind });
    }
    if (candidates.length > 1) {
      throw new BadRequestException({ code: 'POOL_REQUIRED', message: `Several pools accept ${kind}; name one.`, pools: candidates });
    }
    return { row, pool: candidates[0], pools, vramGiB: engine.vramGiB };
  }

  private async readPools(): Promise<VllmPoolsConfig> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_POOLS_KEY, { tenantId: SYSTEM_TENANT_ID });
    return structuredClone(value as VllmPoolsConfig);
  }

  /**
   * ONE write through the settings lane, compared-and-set on the row version read just before it
   * (a concurrent edit is a 412, never a silent overwrite). The lane publishes the invalidate.
   */
  private async writePools(next: VllmPoolsConfig): Promise<void> {
    const version = await this.settingsWrite.getBackingRowVersion(VLLM_POOLS_KEY, 'system');
    await this.settingsWrite.write(VLLM_POOLS_KEY, next, { scope: 'system', expectedVersion: version > 0 ? version : undefined });
  }

  private redisUp(): boolean {
    return this.redis?.isConnected() === true;
  }

  /** Every live replica of `pool`. An expired key (gone between SCAN and GET) is a replica that is gone. */
  private async readReplicas(pool: string, redisUp = this.redisUp()): Promise<Replicas> {
    if (!redisUp || !this.redis) return { heartbeat: 'unavailable', replicas: [] };
    const redis = this.redis;
    const keyed = (await redis.scan(vllmHeartbeatScanPattern(pool), { count: 200 }))
      .sort()
      .map((key) => ({ key, pod: podFromHeartbeatKey(pool, key) }))
      .filter((k): k is { key: string; pod: string } => Boolean(k.pod));
    const raws = await Promise.all(keyed.map(({ key }) => redis.get(key)));
    const replicas: Replica[] = [];
    for (const [i, { pod }] of keyed.entries()) {
      const raw = raws[i];
      if (raw === null) continue;
      const heartbeat = parseVllmHeartbeat(raw);
      if (!heartbeat) {
        this.logger.warn({ message: 'vllm.residency.heartbeat_malformed', pool, pod });
        continue;
      }
      replicas.push({ pod, heartbeat });
    }
    return { heartbeat: 'live', replicas };
  }

  private async respond(outcome: VllmResidencyOutcome, target: Target, pools: VllmPoolsConfig): Promise<VllmResidencyChangeResponse> {
    const { pool, row } = target;
    const { heartbeat, replicas } = await this.readReplicas(pool);
    return {
      outcome,
      pool,
      modelRef: row.slug,
      pins: [...pools[pool].pins],
      evict: [...(pools[pool].evict ?? [])],
      heartbeat,
      replicas: replicas.map((r): VllmReplicaModelStatus => ({ pod: r.pod, status: replicaStatusFor(r.heartbeat, row) })),
    };
  }

  /** The same audit actions as the per-agent residency routes, with `service: 'vllm'`, so the residency history shows them. */
  private audit(action: string, data: Record<string, unknown>): void {
    this.broadcastSysEvent(SysEventType.ResourceUpdated, { data: { action, service: 'vllm', ...data } });
  }

  /**
   * AUTH-NOTE: the routes' `@CanManage('ModelResidencyPolicy')` UNDERSTATES this gate — the same
   * platform-admin rule as `ModelResidencyService.assertPlatformAdmin` (D-11): SUPER_ADMIN in a
   * tenant-LESS context. Row-independent, so it runs FIRST.
   */
  private assertPlatformAdmin(action: string): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException(`Only platform administrators may ${action}.`);
    if (this.tenantId) throw new ForbiddenException(`vLLM residency is platform-wide; clear the working tenant to ${action}.`);
  }
}

function toReplicaResponse({ pod, heartbeat }: Replica): VllmReplicaResponse {
  return {
    pod,
    acceptedKinds: [...heartbeat.acceptedKinds],
    maxResident: heartbeat.maxResident,
    vramBudgetGiB: heartbeat.vramBudgetGiB,
    residentGiB: heartbeat.residentGiB,
    loaded: heartbeat.loaded.map((e) => ({ ...e })),
    loading: [...heartbeat.loading],
    unloading: [...heartbeat.unloading],
  };
}
