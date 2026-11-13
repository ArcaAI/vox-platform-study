import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common/base.service';
import { isSuperAdmin } from '../../../common/tenant-guards';
import type { IActiveUserContext } from '../../../interfaces';
import { IPrometheusQueryService, type PrometheusRangeSeries } from '../../platform-metrics/prometheus-query.service';
import type { VllmPlacementConfig } from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { autoscalePolicyProblem, VLLM_AUTOSCALE_KEY } from '../../settings-registry/descriptors/vllm.descriptors';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { SettingsRegistryWriteService } from '../../settings-registry/settings-registry-write.service';
import { VllmFleetReader, type VllmFleetSnapshot } from '../vllm-fleet.reader';
import type { VllmPoolsConfig } from '../vllm-residency';
import type {
  IVllmAutoscaleService,
  VllmAutoscalePolicy,
  VllmAutoscaleSetting,
  VllmAutoscaleSignalName,
  VllmAutoscaleView,
} from './IVllmAutoscaleService';
import { autoscaleFit } from './vllm-autoscale.fit';
import { AUTOSCALE_SIGNAL_UNITS, recommendReplicas, signalWindows, type SignalWindows } from './vllm-autoscale.recommend';

/** Range-query resolution of the signal. */
export const AUTOSCALE_SIGNAL_STEP_SECONDS = 30;

/**
 * The per-CARD instance Services of a pool (`hope-vllm-<pool>-gpu<n>`, one Deployment per placed GPU,
 * TASK-1165 C-4). vLLM series carry the instance in their `service` label, never the pool.
 */
export function vllmInstanceServices(pool: string, placement: VllmPlacementConfig): string[] {
  return (placement[pool]?.instances ?? []).map((i) => `hope-vllm-${pool}-gpu${i.gpu}`);
}

/**
 * The PromQL of each signal over `services` (pool names are `[a-z0-9-]`, so the alternation needs no
 * escaping). `final_text_p95` is the TASK-1174 C-12 final-decode histogram (`decode="final"`, partials
 * and batch excluded), the p95 of the whole pool over a 2-minute rate window.
 *
 * TASK-1178 F-4 — an IDLE pool (its series exist, zero final requests in the window) makes the quantile
 * NaN, which the range client drops, so it used to read as "no series". The NaN is filtered (`>= 0`) and
 * replaced by 0 where the pool's final-request rate is 0; with no series at all both sides are empty, so
 * an ABSENT pool still has no sample. `rps_per_replica` has no NaN path (an idle pool is `0 / n = 0`).
 */
export function autoscaleSignalQuery(signal: VllmAutoscaleSignalName, services: string[]): string {
  const selector = `service=~"${services.join('|')}"`;
  switch (signal) {
    case 'final_text_p95':
      return (
        `(histogram_quantile(0.95, sum by (le) (rate(hope_vllm_decode_request_seconds_bucket{decode="final",${selector}}[2m])))) >= 0` +
        ` or (sum(rate(hope_vllm_decode_request_seconds_count{decode="final",${selector}}[2m])) == 0)`
      );
    case 'rps_per_replica':
      return `sum(rate(hope_vllm_request_seconds_count{${selector}}[2m])) / count(count by (pod) (hope_vllm_request_seconds_count{${selector}}))`;
    case 'queue_depth':
      return `sum(vllm:num_requests_waiting{${selector}})`;
  }
}

const POLICY_FIELDS = ['mode', 'minReplicas', 'maxReplicas', 'signal', 'target', 'scaleUpAfterSeconds', 'scaleDownAfterSeconds'] as const;

/** Only the policy fields of `input`, in a fixed order (a stray `reason` is never stored). */
function pickPolicy(input: VllmAutoscalePolicy): VllmAutoscalePolicy {
  return Object.fromEntries(POLICY_FIELDS.filter((f) => f in input).map((f) => [f, input[f]])) as unknown as VllmAutoscalePolicy;
}

interface FleetState {
  snapshot: VllmFleetSnapshot;
  headroomGiB: number;
}

/**
 * TASK-1178 C-4 (AC-7, AC-8) — the vLLM autoscale POLICY per pool and the recommendation it drives.
 * OD-3: saved configuration only; no scaler is installed, so `enforced` / `scalerInstalled` are
 * always false. Writes go through the settings lane exactly like `VllmPoolsService` (descriptor
 * validation, CAS on the row version, invalidation) and are audited `autoscale.update` on
 * `ResourceType.ModelResidencyPolicy`.
 *
 * `get` / `put` enforce the platform-admin rule themselves (SUPER_ADMIN, tenant-less), FIRST;
 * `listViews` is a read for the services overview and relies on its caller's gate.
 */
@Injectable()
export class VllmAutoscaleService extends BaseService implements IVllmAutoscaleService {
  private readonly logger = new Logger(VllmAutoscaleService.name);

  constructor(
    private readonly fleet: VllmFleetReader,
    private readonly effectiveSettings: EffectiveSettingsService,
    private readonly settingsWrite: SettingsRegistryWriteService,
    @Optional() @Inject(IPrometheusQueryService) private readonly prometheus: IPrometheusQueryService | undefined,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async get(pool: string): Promise<VllmAutoscaleView> {
    this.assertPlatformAdmin('read a vLLM autoscale policy');
    const [pools, placement, setting] = await Promise.all([this.fleet.readPools(), this.fleet.readPlacement(), this.readSetting()]);
    this.assertPoolKnown(pools, pool);
    return this.view(pool, setting[pool] ?? null, pools, placement);
  }

  async put(pool: string, policy: VllmAutoscalePolicy, reason: string): Promise<VllmAutoscaleView> {
    this.assertPlatformAdmin('edit a vLLM autoscale policy');
    const next = pickPolicy(policy);
    const problem = autoscalePolicyProblem(next);
    if (problem) throw new BadRequestException({ code: 'AUTOSCALE_POLICY_INVALID', message: problem.message, field: problem.field });
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (!why) throw new BadRequestException({ code: 'AUTOSCALE_POLICY_INVALID', message: 'A reason is required.', field: 'reason' });

    // The version is read BEFORE the policies this write edits: a save landing in between then fails the CAS (412)
    // instead of being silently overwritten by this request's stale copy of the other pools' policies.
    const version = await this.settingsWrite.getBackingRowVersion(VLLM_AUTOSCALE_KEY, 'system');
    const [pools, placement, setting] = await Promise.all([this.fleet.readPools(), this.fleet.readPlacement(), this.readSetting()]);
    this.assertPoolKnown(pools, pool);
    const before = setting[pool] ?? null;
    const value: VllmAutoscaleSetting = { ...setting, [pool]: next };
    await this.settingsWrite.write(VLLM_AUTOSCALE_KEY, value, {
      scope: 'system',
      expectedVersion: version > 0 ? version : undefined,
      managedBy: 'vllm-autoscale',
    });
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      data: { action: 'autoscale.update', service: 'vllm', pool, before, after: next, reason: why },
    });
    return this.view(pool, next, pools, placement);
  }

  async prune(pools: Readonly<Record<string, unknown>>): Promise<string[]> {
    this.assertPlatformAdmin('remove a vLLM autoscale policy');
    // Version first, as in `put`: a policy saved in between fails the CAS instead of being dropped.
    const version = await this.settingsWrite.getBackingRowVersion(VLLM_AUTOSCALE_KEY, 'system');
    const setting = await this.readSetting();
    const gone = Object.keys(setting)
      .filter((pool) => !(pool in pools))
      .sort();
    if (gone.length === 0) return [];
    const value: VllmAutoscaleSetting = Object.fromEntries(Object.entries(setting).filter(([pool]) => pool in pools));
    await this.settingsWrite.write(VLLM_AUTOSCALE_KEY, value, {
      scope: 'system',
      expectedVersion: version > 0 ? version : undefined,
      managedBy: 'vllm-autoscale',
    });
    for (const pool of gone) {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        data: { action: 'autoscale.update', service: 'vllm', pool, before: setting[pool], after: null, reason: 'Pool deleted' },
      });
    }
    return gone;
  }

  async listViews(): Promise<VllmAutoscaleView[]> {
    const [pools, placement, setting] = await Promise.all([this.fleet.readPools(), this.fleet.readPlacement(), this.readSetting()]);
    const names = Object.keys(setting)
      .filter((pool) => pools[pool])
      .sort();
    if (names.length === 0) return [];
    const fleet = this.readFleet(pools, placement);
    return Promise.all(names.map((pool) => this.view(pool, setting[pool], pools, placement, fleet)));
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private async view(
    pool: string,
    policy: VllmAutoscalePolicy | null,
    pools: VllmPoolsConfig,
    placement: VllmPlacementConfig,
    fleetState?: Promise<FleetState>,
  ): Promise<VllmAutoscaleView> {
    const base = { pool, policy, enforced: false as const, scalerInstalled: false as const };
    if (!policy) {
      const replicas = await this.fleet.readReplicas(pool);
      const running = replicas.heartbeat === 'live' ? replicas.replicas.length : placedReplicas(placement, pool);
      const signal = { value: null, aboveTargetSeconds: null, belowTargetSeconds: null };
      return {
        ...base,
        signal: { name: 'final_text_p95', value: null, unit: AUTOSCALE_SIGNAL_UNITS.final_text_p95, aboveTargetSeconds: null },
        recommendation: recommendReplicas({ policy: null, signal, runningReplicas: running, fitReplicas: running, cardHint: null }),
      };
    }
    const [{ snapshot, headroomGiB }, windows] = await Promise.all([
      fleetState ?? this.readFleet(pools, placement),
      this.readSignal(pool, policy, placement),
    ]);
    const live = snapshot.replicasByPool.get(pool);
    const running = live?.heartbeat === 'live' ? live.replicas.length : placedReplicas(placement, pool);
    const fit = autoscaleFit({ pool, pools, placement, cards: snapshot.cards, headroomGiB, heartbeat: snapshot.heartbeat });
    return {
      ...base,
      signal: {
        name: policy.signal,
        value: windows.value,
        unit: AUTOSCALE_SIGNAL_UNITS[policy.signal],
        aboveTargetSeconds: windows.aboveTargetSeconds,
      },
      recommendation: recommendReplicas({
        policy,
        signal: windows,
        runningReplicas: running,
        fitReplicas: running + fit.extraCopies,
        cardHint: fit.cardHint,
      }),
    };
  }

  private async readFleet(pools: VllmPoolsConfig, placement: VllmPlacementConfig): Promise<FleetState> {
    const [snapshot, headroomGiB] = await Promise.all([this.fleet.snapshot(pools, placement), this.fleet.readHeadroomGiB()]);
    return { snapshot, headroomGiB };
  }

  /** The signal over the longer policy window; no Prometheus, no placed instance or no series → all `null`. */
  private async readSignal(pool: string, policy: VllmAutoscalePolicy, placement: VllmPlacementConfig): Promise<SignalWindows> {
    const services = vllmInstanceServices(pool, placement);
    if (!this.prometheus || services.length === 0) return { value: null, aboveTargetSeconds: null, belowTargetSeconds: null };
    const step = AUTOSCALE_SIGNAL_STEP_SECONDS;
    const end = Math.floor(Date.now() / 1000);
    const start = end - Math.max(policy.scaleUpAfterSeconds, policy.scaleDownAfterSeconds) - step;
    const series = await this.prometheus
      .range(autoscaleSignalQuery(policy.signal, services), start, end, step)
      // swallow-ok: no Prometheus answer = no signal; the view says so (`value: null`, action `none` with the reason).
      .catch((error: unknown): PrometheusRangeSeries[] => {
        this.logger.warn({ message: 'vllm.autoscale.signal_unavailable', pool, error: error instanceof Error ? error.message : String(error) });
        return [];
      });
    return signalWindows(series[0]?.values ?? [], policy.target, step);
  }

  private async readSetting(): Promise<VllmAutoscaleSetting> {
    const { value } = await this.effectiveSettings.resolveEffective(VLLM_AUTOSCALE_KEY, { tenantId: SYSTEM_TENANT_ID });
    const setting = value && typeof value === 'object' && !Array.isArray(value) ? (value as VllmAutoscaleSetting) : {};
    return structuredClone(setting);
  }

  private assertPoolKnown(pools: VllmPoolsConfig, pool: string): void {
    if (!pools[pool]) throw new NotFoundException({ code: 'VLLM_POOL_NOT_FOUND', message: `vllm.pools declares no pool '${pool}'.`, pool });
  }

  /** The same platform-admin rule as `VllmPoolsService.assertPlatformAdmin` (SUPER_ADMIN, tenant-less). Runs FIRST. */
  private assertPlatformAdmin(action: string): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException(`Only platform administrators may ${action}.`);
    if (this.tenantId) throw new ForbiddenException(`vLLM pools are platform-wide; clear the working tenant to ${action}.`);
  }
}

/** The replicas `vllm.placement` asks for — the running count when heartbeats cannot be read. */
function placedReplicas(placement: VllmPlacementConfig, pool: string): number {
  return (placement[pool]?.instances ?? []).reduce((sum, i) => sum + i.replicas, 0);
}
