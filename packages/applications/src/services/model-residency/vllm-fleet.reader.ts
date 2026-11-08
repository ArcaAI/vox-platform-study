import { ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { warnAndFallback } from '../../common/swallow-policy';
import { IRedisCacheService } from '../baseServices/redis';
import { IPrometheusQueryService } from '../platform-metrics/prometheus-query.service';
import {
  VLLM_CAPACITY_HEADROOM_KEY,
  VLLM_PLACEMENT_DEFAULTS,
  VLLM_PLACEMENT_KEY,
  type VllmPlacementConfig,
} from '../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../settings-registry/descriptors/vllm.descriptors';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import {
  assessGpuCapacity,
  joinVllmCards,
  readDcgmCards,
  type GpuCapacityAssessment,
  type VllmFleetReplica,
  type VllmGpuCard,
} from './vllm-gpu-capacity';
import { parseVllmHeartbeat, podFromHeartbeatKey, vllmHeartbeatScanPattern, type VllmHeartbeat, type VllmPoolsConfig } from './vllm-residency';

export type VllmHeartbeatState = 'live' | 'unavailable';
export type VllmPoolReplicas = { heartbeat: VllmHeartbeatState; replicas: Array<{ pod: string; heartbeat: VllmHeartbeat }> };

/** Every live replica of every pool, the DCGM cards, and the join of the two (AC-1). */
export interface VllmFleetSnapshot {
  heartbeat: VllmHeartbeatState;
  dcgm: VllmHeartbeatState;
  replicasByPool: Map<string, VllmPoolReplicas>;
  cards: VllmGpuCard[];
}

/**
 * TASK-1165 — the I/O half of vLLM inventory: the SYSTEM-tier vLLM settings, each replica's Redis
 * heartbeat (SCAN only, TASK-1164 C-2) and DCGM's per-card memory through Prometheus. Shared by the
 * residency view, the pool routes, the reservation save checks and the placement service, so every
 * one of them measures a card the same way.
 */
@Injectable()
export class VllmFleetReader {
  private readonly logger = new Logger(VllmFleetReader.name);

  constructor(
    private readonly effectiveSettings: EffectiveSettingsService,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: IRedisCacheService,
    @Optional() @Inject(IPrometheusQueryService) private readonly prometheus?: IPrometheusQueryService,
  ) {}

  async readPools(): Promise<VllmPoolsConfig> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_POOLS_KEY, { tenantId: SYSTEM_TENANT_ID });
    return structuredClone(value as VllmPoolsConfig);
  }

  async readPlacement(): Promise<VllmPlacementConfig> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_PLACEMENT_KEY, { tenantId: SYSTEM_TENANT_ID });
    return structuredClone(value as VllmPlacementConfig);
  }

  /** OD-4 headroom; an unreadable row degrades to the descriptor default (`open-to-default`). */
  async readHeadroomGiB(): Promise<number> {
    const resolved = await this.effectiveSettings
      .resolveEffective(VLLM_CAPACITY_HEADROOM_KEY, { tenantId: SYSTEM_TENANT_ID })
      .catch(warnAndFallback(null, { logger: this.logger, message: 'vLLM headroom read failed', meta: { key: VLLM_CAPACITY_HEADROOM_KEY } }));
    const value = resolved?.value;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : VLLM_PLACEMENT_DEFAULTS[VLLM_CAPACITY_HEADROOM_KEY];
  }

  redisUp(): boolean {
    return this.redis?.isConnected() === true;
  }

  /** Every live replica of `pool`. An expired key (gone between SCAN and GET) is a replica that is gone. */
  async readReplicas(pool: string, redisUp = this.redisUp()): Promise<VllmPoolReplicas> {
    if (!redisUp || !this.redis) return { heartbeat: 'unavailable', replicas: [] };
    const redis = this.redis;
    const keyed = (await redis.scan(vllmHeartbeatScanPattern(pool), { count: 200 }))
      .sort()
      .map((key) => ({ key, pod: podFromHeartbeatKey(pool, key) }))
      .filter((k): k is { key: string; pod: string } => Boolean(k.pod));
    const raws = await Promise.all(keyed.map(({ key }) => redis.get(key)));
    const replicas: VllmPoolReplicas['replicas'] = [];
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

  /** The replicas of every pool in `pools` (∪ `extraPools`), the DCGM cards, and their join. */
  async snapshot(pools: VllmPoolsConfig, placement: VllmPlacementConfig): Promise<VllmFleetSnapshot> {
    const names = [...new Set([...Object.keys(pools), ...Object.keys(placement)])].sort();
    const redisUp = this.redisUp();
    const [perPool, dcgm] = await Promise.all([
      Promise.all(names.map((pool) => this.readReplicas(pool, redisUp))),
      this.prometheus ? readDcgmCards(this.prometheus) : Promise.resolve([]),
    ]);
    const replicasByPool = new Map(names.map((pool, i) => [pool, perPool[i]]));
    const replicas: VllmFleetReplica[] = names.flatMap((pool, i) => perPool[i].replicas.map((r) => ({ pool, ...r })));
    return {
      heartbeat: redisUp ? 'live' : 'unavailable',
      dcgm: dcgm.length > 0 ? 'live' : 'unavailable',
      replicasByPool,
      cards: joinVllmCards({ dcgm, replicas, pools, placement }),
    };
  }

  /** AC-2 — measure the cards `placement` uses, under `pools`, against the live inventory. */
  async assess(
    pools: VllmPoolsConfig,
    placement: VllmPlacementConfig,
  ): Promise<{ snapshot: VllmFleetSnapshot; assessment: GpuCapacityAssessment; headroomGiB: number }> {
    const [snapshot, headroomGiB] = await Promise.all([this.snapshot(pools, placement), this.readHeadroomGiB()]);
    const assessment = assessGpuCapacity({ pools, placement, cards: snapshot.cards, headroomGiB, heartbeat: snapshot.heartbeat });
    return { snapshot, assessment, headroomGiB };
  }
}

/**
 * The AC-2 refusal, shared by every write that can put more GiB on a card: 409
 * `GPU_INVENTORY_UNAVAILABLE` when a placed card cannot be measured (unless `force`), else 409
 * `GPU_CAPACITY_EXCEEDED` naming each card and its numbers. `force` never waives an overrun.
 */
export function refuseOverCapacity(assessment: GpuCapacityAssessment, force: boolean): void {
  if (assessment.unavailable.length > 0 && !force) {
    const gpus = assessment.unavailable.map((u) => `GPU ${u.gpu} (${u.reason === 'dcgm' ? 'no DCGM reading' : 'replica heartbeats unreadable'})`);
    throw new ConflictException({
      code: 'GPU_INVENTORY_UNAVAILABLE',
      message: `Cannot measure ${gpus.join(', ')}; pass force=true to apply without a capacity check (audited).`,
      gpus: assessment.unavailable,
    });
  }
  if (assessment.overruns.length > 0) {
    const first = assessment.overruns[0];
    throw new ConflictException({
      code: 'GPU_CAPACITY_EXCEEDED',
      message:
        `GPU ${first.gpu} (${first.name}) would need ${first.requiredGiB} GiB — pools ${first.poolsGiB} + other workloads ` +
        `${first.otherWorkloadsPeakGiB} (24 h peak) + headroom ${first.headroomGiB} — of ${first.totalGiB} GiB.`,
      cards: assessment.overruns,
    });
  }
}
