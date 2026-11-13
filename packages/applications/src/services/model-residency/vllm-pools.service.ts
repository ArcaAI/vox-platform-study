import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AiModelRepository, ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../common/base.service';
import { isSuperAdmin } from '../../common/tenant-guards';
import type { IActiveUserContext } from '../../interfaces';
import { buildResolvedServingSpec } from '../ai-model/serving-spec/build-resolved-serving-spec';
import type { VllmPlacementConfig } from '../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../settings-registry/descriptors/vllm.descriptors';
import { SettingsRegistryWriteService } from '../settings-registry/settings-registry-write.service';
import { IVllmAutoscaleService } from './autoscale/IVllmAutoscaleService';
import type { VllmCapacityCheck, VllmPoolChangeResponse, VllmPoolConfigResponse, VllmPoolUpsertRequest } from './dto/vllm-pools.dto';
import type { IVllmPoolsService, VllmServingFacts } from './IVllmPoolsService';
import { refuseOverCapacity, VllmFleetReader } from './vllm-fleet.reader';
import { assessGpuCapacity } from './vllm-gpu-capacity';
import type { VllmPoolConfig, VllmPoolsConfig } from './vllm-residency';

const POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The GPUs `pool` occupies: its placed instances with at least one replica. */
const placedGpus = (placement: VllmPlacementConfig, pool: string): number[] =>
  (placement[pool]?.instances ?? []).filter((i) => i.replicas > 0).map((i) => i.gpu);

/**
 * TASK-1165 (work item 4, AC-2, AC-4) — `vllm.pools` edited per field, and the reservation save
 * checks. Every write is ONE `vllm.pools` write through the settings lane (descriptor validation,
 * CAS on the row version, `arca:config:invalidate`), exactly like `VllmResidencyService`.
 *
 * Capacity is checked only where the change puts MORE GiB on a card: a new pool, or a higher budget,
 * on the cards the pool is placed on. A lower budget or an unplaced pool needs no inventory (so a
 * missing DCGM never blocks freeing memory). See `vllm-gpu-capacity.ts` for how a card is measured.
 */
@Injectable()
export class VllmPoolsService extends BaseService implements IVllmPoolsService {
  private readonly logger = new Logger(VllmPoolsService.name);

  constructor(
    private readonly aiModels: AiModelRepository,
    private readonly fleet: VllmFleetReader,
    private readonly settingsWrite: SettingsRegistryWriteService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IVllmAutoscaleService) private readonly autoscale?: IVllmAutoscaleService,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async putPool(pool: string, request: VllmPoolUpsertRequest): Promise<VllmPoolChangeResponse> {
    this.assertPlatformAdmin('edit a vLLM pool');
    if (!POOL_NAME.test(pool))
      throw new BadRequestException({ code: 'POOL_NAME_INVALID', message: 'A pool name is lowercase letters, digits and hyphens.', pool });
    const force = request.force === true;
    const version = await this.readPoolsVersion();
    const [pools, placement] = await Promise.all([this.fleet.readPools(), this.fleet.readPlacement()]);
    const existing = pools[pool];
    const nextPool: VllmPoolConfig = {
      ...(existing ?? { pins: [] }),
      acceptedKinds: [...request.acceptedKinds],
      vramBudgetGiB: request.vramBudgetGiB,
      maxResidentEngines: request.maxResidentEngines,
    };
    const next: VllmPoolsConfig = { ...pools, [pool]: nextPool };

    await this.assertPinsFit(pool, nextPool);

    let capacity: VllmCapacityCheck = 'not_required';
    let checkedGpus: number[] = [];
    let unavailableGpus: number[] = [];
    const gpus = placedGpus(placement, pool);
    const growsOnCard = gpus.length > 0 && (!existing || request.vramBudgetGiB > existing.vramBudgetGiB);
    if (growsOnCard) {
      const scoped: VllmPlacementConfig = this.placementOnCards(placement, gpus);
      const { assessment } = await this.fleet.assess(next, scoped);
      refuseOverCapacity(assessment, force);
      checkedGpus = assessment.checkedGpus;
      unavailableGpus = assessment.unavailable.map((u) => u.gpu);
      capacity = unavailableGpus.length > 0 ? 'forced' : 'checked';
    }

    await this.writePools(next, version);
    this.audit('vllm.pool.upsert', {
      pool,
      created: !existing,
      acceptedKinds: nextPool.acceptedKinds,
      vramBudgetGiB: nextPool.vramBudgetGiB,
      maxResidentEngines: nextPool.maxResidentEngines,
      previousVramBudgetGiB: existing?.vramBudgetGiB ?? null,
      force,
      unavailableGpus,
      reason: request.reason?.trim() || null,
    });
    return { outcome: existing ? 'updated' : 'created', pool, config: toConfig(nextPool), capacity, checkedGpus, unavailableGpus };
  }

  async deletePool(pool: string): Promise<VllmPoolChangeResponse> {
    this.assertPlatformAdmin('delete a vLLM pool');
    const version = await this.readPoolsVersion();
    const [pools, placement] = await Promise.all([this.fleet.readPools(), this.fleet.readPlacement()]);
    const existing = pools[pool];
    if (!existing) throw new NotFoundException({ code: 'POOL_UNKNOWN', message: `vllm.pools declares no pool '${pool}'.`, pool });
    const placed = (placement[pool]?.instances ?? []).length > 0;
    if (placed || existing.pins.length > 0) {
      throw new ConflictException({
        code: 'POOL_IN_USE',
        message: `Pool ${pool} is ${placed ? 'placed on a GPU' : 'pinning models'}; remove its placement and pins first.`,
        pool,
        placed,
        pins: [...existing.pins],
      });
    }
    const { [pool]: _removed, ...next } = pools;
    await this.writePools(next, version);
    this.audit('vllm.pool.delete', { pool, vramBudgetGiB: existing.vramBudgetGiB });
    await this.pruneAutoscale(next);
    return { outcome: 'deleted', pool, config: null, capacity: 'not_required', checkedGpus: [], unavailableGpus: [] };
  }

  async assertServingFits(slug: string, serving: VllmServingFacts): Promise<void> {
    const vramGiB = serving.vramGiB;
    if (typeof vramGiB !== 'number') return;
    const pools = await this.fleet.readPools();
    const pinning = Object.keys(pools)
      .sort()
      .filter((name) => pools[name].pins.includes(slug));
    if (pinning.length === 0) return;
    for (const pool of pinning) {
      const budget = pools[pool].vramBudgetGiB;
      if (vramGiB > budget) {
        throw new ConflictException({
          code: 'VRAM_BUDGET_EXCEEDED',
          message: `'${slug}' would need ${vramGiB} GiB; pool ${pool} pins it with a budget of ${budget} GiB.`,
          pool,
          modelRef: slug,
          vramGiB,
          vramBudgetGiB: budget,
        });
      }
    }
    // The engine ALONE against each card a pinning pool is placed on (one replica, budget = the engine).
    const placement = await this.fleet.readPlacement();
    const enginePools: VllmPoolsConfig = {};
    const enginePlacement: VllmPlacementConfig = {};
    for (const pool of pinning) {
      const gpus = placedGpus(placement, pool);
      if (gpus.length === 0) continue;
      enginePools[pool] = { ...pools[pool], vramBudgetGiB: vramGiB };
      enginePlacement[pool] = { instances: gpus.map((gpu) => ({ gpu, replicas: 1 })) };
    }
    if (Object.keys(enginePlacement).length === 0) return;
    const [snapshot, headroomGiB] = await Promise.all([this.fleet.snapshot(pools, placement), this.fleet.readHeadroomGiB()]);
    const assessment = assessGpuCapacity({
      pools: enginePools,
      placement: enginePlacement,
      cards: snapshot.cards,
      headroomGiB,
      heartbeat: snapshot.heartbeat,
    });
    if (assessment.unavailable.length > 0) {
      this.logger.warn({ message: 'vllm.serving.card_check_skipped', modelRef: slug, gpus: assessment.unavailable });
    }
    // A save has no `force`: a card that cannot be measured is skipped (logged); the budget check above still held.
    refuseOverCapacity({ ...assessment, unavailable: [] }, false);
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** VRAM_BUDGET_EXCEEDED when a lower budget no longer fits a model the pool pins (its SYSTEM row's `vramGiB`). */
  private async assertPinsFit(pool: string, config: VllmPoolConfig): Promise<void> {
    if (config.pins.length === 0) return;
    const rows = await this.aiModels.findBySlugs(SYSTEM_TENANT_ID, config.pins);
    for (const row of rows) {
      const built = buildResolvedServingSpec(row);
      if (built.ok && built.spec.engine.vramGiB > config.vramBudgetGiB) {
        throw new ConflictException({
          code: 'VRAM_BUDGET_EXCEEDED',
          message: `Pool ${pool} pins '${row.slug}', which needs ${built.spec.engine.vramGiB} GiB; a budget of ${config.vramBudgetGiB} GiB cannot hold it.`,
          pool,
          modelRef: row.slug,
          vramGiB: built.spec.engine.vramGiB,
          vramBudgetGiB: config.vramBudgetGiB,
        });
      }
    }
  }

  /** Every pool's instances on `gpus` only — the cards a change touches. */
  private placementOnCards(placement: VllmPlacementConfig, gpus: number[]): VllmPlacementConfig {
    return Object.fromEntries(Object.entries(placement).map(([name, p]) => [name, { instances: p.instances.filter((i) => gpus.includes(i.gpu)) }]));
  }

  /**
   * TASK-1178 F-1 — read BEFORE the `vllm.pools` value a write edits: a save landing in between then
   * fails the CAS (412) instead of being silently overwritten by this request's stale copy of the other pools.
   */
  private readPoolsVersion(): Promise<number> {
    return this.settingsWrite.getBackingRowVersion(VLLM_POOLS_KEY, 'system');
  }

  private async writePools(next: VllmPoolsConfig, version: number): Promise<void> {
    await this.settingsWrite.write(VLLM_POOLS_KEY, next, {
      scope: 'system',
      expectedVersion: version > 0 ? version : undefined,
      managedBy: 'vllm-pools',
    });
  }

  /**
   * TASK-1178 wave 3 — a deleted pool's autoscale policy goes with it (and any left by an earlier delete). The pool is
   * already gone, so a failure here is logged, not raised: a stale policy names no pool and nothing reads it.
   */
  private async pruneAutoscale(pools: VllmPoolsConfig): Promise<void> {
    if (!this.autoscale) return;
    try {
      await this.autoscale.prune(pools);
    } catch (error) {
      this.logger.warn({ message: 'vllm.pool.autoscale_prune_failed', error: error instanceof Error ? error.message : String(error) });
    }
  }

  private audit(action: string, data: Record<string, unknown>): void {
    this.broadcastSysEvent(SysEventType.ResourceUpdated, { data: { action, service: 'vllm', ...data } });
  }

  /** The same platform-admin rule as `VllmResidencyService.assertPlatformAdmin` (SUPER_ADMIN, tenant-less). Runs FIRST. */
  private assertPlatformAdmin(action: string): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException(`Only platform administrators may ${action}.`);
    if (this.tenantId) throw new ForbiddenException(`vLLM pools are platform-wide; clear the working tenant to ${action}.`);
  }
}

function toConfig(p: VllmPoolConfig): VllmPoolConfigResponse {
  return {
    acceptedKinds: [...p.acceptedKinds],
    vramBudgetGiB: p.vramBudgetGiB,
    maxResidentEngines: p.maxResidentEngines,
    pins: [...p.pins],
    evict: [...(p.evict ?? [])],
    inflightFactor: p.inflightFactor ?? null,
  };
}
