import { ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AiInferenceAttemptRepository, type InferenceConnectionAggregateRow, ResourceType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common/base.service';
import { warnAndFallback } from '../../../common/swallow-policy';
import { isSuperAdmin } from '../../../common/tenant-guards';
import type { IActiveUserContext } from '../../../interfaces';
import { providerTypeOfLegacyProvider } from '../../ai-provider-connection/constants';
import type { AiProviderConnectionResponse } from '../../ai-provider-connection/dto';
import { IProviderConnectionService } from '../../ai-provider-connection/IProviderConnectionService';
import { AI_TASK_KEYS } from '../../ai-routing-policy/constants';
import { IAiRoutingPolicyService, type ResolvedTaskDefault } from '../../ai-routing-policy/IAiRoutingPolicyService';
import type { HopeServiceResponse, HopeServicesResponse, HopeServiceStatus } from '../../ai-readiness/dto/hope-services.response';
import { IHopeServicesService } from '../../ai-readiness/IHopeServicesService';
import { IInferenceReadinessService } from '../../ai-readiness/IInferenceReadinessService';
import type { InferenceReadinessSnapshot, ModelReadiness, ReadinessEngineEntry } from '../../ai-readiness/inference-readiness.types';
import { IPrometheusQueryService, type PrometheusSample } from '../../platform-metrics/prometheus-query.service';
import {
  VLLM_PLACEMENT_STATUS_KEY,
  type VllmPlacementConfig,
  type VllmPlacementRequestRecord,
} from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { IVllmAutoscaleService, type VllmAutoscaleView } from '../autoscale/IVllmAutoscaleService';
import type { ModelResidencyViewResponse } from '../dto/model-residency.responses';
import type { VllmPoolResidencyResponse, VllmResidencyViewResponse } from '../dto/vllm-residency.dto';
import { IModelResidencyService } from '../IModelResidencyService';
import { IVllmResidencyService } from '../IVllmResidencyService';
import { VllmFleetReader } from '../vllm-fleet.reader';
import type {
  ModelResidencyServiceLoad,
  ModelResidencyServiceModel,
  ModelResidencyServiceReplicas,
  ModelResidencyServiceResources,
  ModelResidencyServiceConcurrency,
  ModelResidencyServiceRow,
  ModelResidencyServicesResponse,
  ServiceOverviewHealth,
  ServiceOverviewModelState,
} from './dto/services-overview.dto';
import type { IModelResidencyServicesOverviewService } from './IModelResidencyServicesOverviewService';

const MiB = 1024 * 1024;

/**
 * Load and replica PromQL, per SERVICE (static Service scrapes; `job` names the service). vLLM series
 * carry the per-card instance (`hope-vllm-<pool>-gpu<N>`) in `service`, summed per pool here.
 * Replicas and CPU requests are kube-state-metrics' per Deployment.
 */
export const SERVICES_OVERVIEW_PROMQL = {
  vllmRps: 'sum by (service) (rate(vllm:request_success_total{service=~"hope-vllm-.*"}[5m]))',
  /** F-2 — per-instance gauges (`service` = `hope-vllm-<pool>-gpu<n>`), summed per pool here. */
  vllmInflight: 'sum by (service) (hope_vllm_inflight{service=~"hope-vllm-.*"})',
  vllmInflightLimit: 'sum by (service) (hope_vllm_inflight_limit{service=~"hope-vllm-.*"})',
  /**
   * TASK-1178 w3 — a pool instance being scraped at all. `hope_vllm_resident_gib` is set at startup; the in-flight
   * gauges exist only once an engine has loaded, so a scraped pool without them has nothing in flight and no limit.
   */
  vllmScraped: 'count by (service) (hope_vllm_resident_gib{service=~"hope-vllm-.*"})',
  /**
   * API requests per minute per service. `model_inference_latency_seconds` is exported by stt only, so the
   * HTTP services are measured on `http_requests_total` (dev Prometheus, 2026-11-12), leaving out health,
   * metrics and internal probes, which would otherwise be the whole figure on an idle service. The `or … * 0`
   * arm reports a scraped-but-idle service as 0 rather than absent.
   */
  reqPerMin:
    'sum by (job) (rate(http_requests_total{job=~"text|tts|nlp|guardrail|harness",handler!~".*(health|metrics|internal|probe|policy-version).*"}[5m])) * 60' +
    ' or sum by (job) (rate(http_requests_total{job=~"text|tts|nlp|guardrail|harness"}[5m])) * 0',
  sttSessions: 'sum(stt_streaming_sessions_active)',
  workerJobs: 'sum(stt_worker_jobs_in_progress)',
  replicasReady: 'max by (deployment) (kube_deployment_status_replicas_available{deployment=~"hope-.*"})',
  replicasDesired: 'max by (deployment) (kube_deployment_spec_replicas{deployment=~"hope-.*"})',
  cpuRequests: 'sum by (pod) (kube_pod_container_resource_requests{resource="cpu",pod=~"hope-.*"})',
} as const;

type HopeServiceKey = 'tts' | 'stt' | 'stt-worker' | 'nlp' | 'guardrail' | 'text' | 'harness';
type ResidencyName = 'stt' | 'stt-worker' | 'nlp' | 'tts' | 'lm-studio';

interface ServiceSpec {
  key: HopeServiceKey;
  kind: 'model-server' | 'service';
  name: string;
  deployment: string;
  /** Where health comes from: `GET admin/ai-services/hope-services`, or the readiness snapshot's heartbeat entry. */
  health: 'hope-services' | 'snapshot';
  /** The residency view's service name, when the service reports to the residency controller (models, staleness). */
  residency: ResidencyName | null;
  load: { kind: 'reqPerMin'; job: string } | { kind: 'sttSessions' } | { kind: 'workerJobs' };
  /** Model rows from the residency view, or the service's catalogue rows (hope-services) with their readiness. */
  models: 'residency' | 'catalogue' | 'none';
  usesKinds: string[];
  controls: { attach: boolean; load: boolean };
}

/** Row order and names as C-2 (tts is a model server, OD-9). */
const SERVICES: ServiceSpec[] = [
  {
    key: 'tts',
    kind: 'model-server',
    name: 'Text-to-speech',
    deployment: 'hope-tts',
    health: 'hope-services',
    residency: 'tts',
    load: { kind: 'reqPerMin', job: 'tts' },
    models: 'residency',
    usesKinds: [],
    controls: { attach: true, load: true },
  },
  {
    key: 'stt',
    kind: 'service',
    name: 'Speech-to-text',
    deployment: 'hope-stt',
    health: 'hope-services',
    residency: 'stt',
    load: { kind: 'sttSessions' },
    models: 'none',
    usesKinds: ['asr'],
    controls: { attach: false, load: false },
  },
  {
    key: 'stt-worker',
    kind: 'service',
    name: 'STT worker',
    deployment: 'hope-stt-worker',
    health: 'hope-services',
    residency: 'stt-worker',
    load: { kind: 'workerJobs' },
    models: 'none',
    usesKinds: ['asr'],
    controls: { attach: false, load: false },
  },
  {
    key: 'nlp',
    kind: 'service',
    name: 'NLP',
    deployment: 'hope-nlp',
    health: 'hope-services',
    residency: 'nlp',
    load: { kind: 'reqPerMin', job: 'nlp' },
    models: 'residency',
    usesKinds: [],
    controls: { attach: true, load: false },
  },
  {
    key: 'guardrail',
    kind: 'service',
    name: 'Guardrail',
    deployment: 'hope-guardrail',
    health: 'hope-services',
    residency: null,
    load: { kind: 'reqPerMin', job: 'guardrail' },
    models: 'catalogue',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
  {
    key: 'text',
    kind: 'service',
    name: 'Text',
    deployment: 'hope-text',
    health: 'snapshot',
    residency: null,
    load: { kind: 'reqPerMin', job: 'text' },
    models: 'none',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
  {
    key: 'harness',
    kind: 'service',
    name: 'Harness',
    deployment: 'hope-harness',
    health: 'snapshot',
    residency: null,
    load: { kind: 'reqPerMin', job: 'harness' },
    models: 'none',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
];

/** F-3 — the provider TYPE (`providerType`, or a legacy engine row's own provider id) of each engine server. */
const ENGINE_SERVERS = [
  {
    provider: 'lm-studio',
    prefix: 'lmstudio',
    label: 'LM Studio',
    residency: 'lm-studio' as const,
    deployment: 'hope-lmstudio',
  },
  { provider: 'ollama', prefix: 'ollama', label: 'Ollama', residency: null, deployment: null },
] as const;

const HOPE_HEALTH: Record<HopeServiceStatus, ServiceOverviewHealth> = {
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
  NOT_CHECKED: 'unknown',
};
const ENGINE_HEALTH: Record<ReadinessEngineEntry['status'], ServiceOverviewHealth> = { up: 'healthy', down: 'unreachable', unknown: 'unknown' };
const READINESS_STATE: Partial<Record<ModelReadiness, ServiceOverviewModelState>> = { ready: 'loaded', loadable: 'not_loaded' };
const IN_FLIGHT = new Set(['requested', 'committed', 'merged', 'synced']);
const NO_SCALING = { mode: 'manual' as const, enforced: false as const, recommendation: null };

/** F-2 — the guardrail's task keys; their SYSTEM elections name the models (and engines) it depends on. */
const GUARDRAIL_TASK_KEYS = AI_TASK_KEYS.filter((k) => k.startsWith('guardrail.'));

/** One LM Studio / Ollama server row's source: a SYSTEM connection (or, if that read failed, a snapshot engine). */
interface EngineConnection {
  id: string | null;
  key: string;
  type: (typeof ENGINE_SERVERS)[number]['provider'];
  slug: string;
  label: string;
  /** The pre-TASK-1166 engine row (`ollama`, `lm-studio`/`lmstudio`): the readiness sweep probes it by provider name. */
  legacy: boolean;
  host: string | null;
}

const hostOf = (url: string | null | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
/** `hope-vllm-<pool>` or `hope-vllm-<pool>-gpu<N>` → `<pool>`. */
const poolOfService = (service: string | undefined) => /^hope-vllm-(.+?)(?:-gpu\d+)?$/.exec(service ?? '')?.[1] ?? null;
/** A Deployment's pod is `<deployment>-<replicaset hash>-<suffix>`. */
const deploymentOfPod = (pod: string | undefined) => (pod ?? '').replace(/-[^-]+-[^-]+$/, '');
const cardIndex = (device: string) => (/^gpu(\d+)$/.exec(device) ? Number(device.slice(3)) : null);
/** Per-pool sums of a per-instance series. */
function sumByPool(samples: PrometheusSample[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of samples) {
    const pool = poolOfService(s.metric.service);
    if (pool && Number.isFinite(s.value)) out.set(pool, (out.get(pool) ?? 0) + s.value);
  }
  return out;
}

/** One vLLM pool's per-replica model statuses → one state. */
function poolModelState(statuses: string[]): ServiceOverviewModelState {
  if (statuses.length === 0) return 'unknown';
  if (statuses.some((s) => s === 'loading' || s === 'reloading')) return 'loading';
  if (statuses.some((s) => s === 'unloading')) return 'unloading';
  if (statuses.some((s) => s === 'loaded')) return 'loaded';
  return 'not_loaded';
}

interface Reads {
  observedAt: string;
  vllm: VllmResidencyViewResponse | null;
  placement: VllmPlacementConfig;
  placementStatus: VllmPlacementRequestRecord | null;
  residency: ModelResidencyViewResponse | null;
  hope: HopeServicesResponse | null;
  snapshot: InferenceReadinessSnapshot | null;
  autoscale: VllmAutoscaleView[];
  /** SYSTEM-tier `llm` connections; `null` when the read failed or no connection service is wired. */
  connections: AiProviderConnectionResponse[] | null;
  /** The guardrail's SYSTEM task elections (failed reads dropped). */
  guardrailDefaults: ResolvedTaskDefault[];
  prom: Record<keyof typeof SERVICES_OVERVIEW_PROMQL, PrometheusSample[]>;
  /** Attempts per connection over the last `ENGINE_LOAD_WINDOW_MS`; `null` when the ledger read failed or is not wired. */
  ledger: InferenceConnectionAggregateRow[] | null;
}

/**
 * TASK-1178 w3 — LM Studio and Ollama load comes from the inference-attempt ledger, which records every call the
 * platform makes to them; neither server exports a request metric. Requests per minute over the last five minutes.
 */
const ENGINE_LOAD_WINDOW_MS = 5 * 60_000;
/** Connections the ledger read returns at most (busiest first); the platform holds a handful. */
const ENGINE_LOAD_MAX_CONNECTIONS = 200;

/**
 * TASK-1178 C-2 — the Services tab: one row per built-in inference service, composed from reads that
 * already exist (vLLM fleet view + placement, the residency view, `hope-services` health, the readiness
 * snapshot, the C-4 autoscale views) plus per-service load from Prometheus. Every source degrades on
 * its own: a failing read leaves its fields unknown and never fails the response.
 * PLATFORM ADMIN ONLY (SUPER_ADMIN, tenant-less), checked first — the residency gate.
 */
@Injectable()
export class ModelResidencyServicesOverviewService extends BaseService implements IModelResidencyServicesOverviewService {
  private readonly logger = new Logger(ModelResidencyServicesOverviewService.name);

  constructor(
    @Inject(IVllmResidencyService) private readonly vllm: IVllmResidencyService,
    private readonly fleet: VllmFleetReader,
    @Inject(IModelResidencyService) private readonly residency: IModelResidencyService,
    @Inject(IHopeServicesService) private readonly hopeServices: IHopeServicesService,
    @Inject(IInferenceReadinessService) private readonly readiness: IInferenceReadinessService,
    @Inject(IPrometheusQueryService) private readonly prometheus: IPrometheusQueryService,
    private readonly effectiveSettings: EffectiveSettingsService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IVllmAutoscaleService) private readonly autoscale?: IVllmAutoscaleService,
    @Optional() @Inject(IProviderConnectionService) private readonly connections?: IProviderConnectionService,
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routing?: IAiRoutingPolicyService,
    @Optional() private readonly attempts?: AiInferenceAttemptRepository,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async getOverview(): Promise<ModelResidencyServicesResponse> {
    this.assertPlatformAdmin();
    const reads = await this.read();
    const engines = this.engineConnections(reads);
    return {
      observedAt: reads.observedAt,
      data: [...this.vllmRows(reads), ...this.engineRows(reads, engines), ...SERVICES.map((spec) => this.serviceRow(spec, reads, engines))],
    };
  }

  // ── reads (independent, concurrent, each degrading on its own) ──

  private async read(): Promise<Reads> {
    const observedAt = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const soft = <T>(value: T, message: string) => warnAndFallback(value, { logger: this.logger, message });
    const promKeys = Object.keys(SERVICES_OVERVIEW_PROMQL) as Array<keyof typeof SERVICES_OVERVIEW_PROMQL>;
    const now = Date.now();
    const [vllm, placement, placementStatus, residency, hope, snapshot, autoscale, connections, guardrailDefaults, ledger, ...samples] =
      await Promise.all([
        this.vllm.getView().catch(soft(null, 'services overview: vLLM view failed')),
        this.fleet.readPlacement().catch(soft({} as VllmPlacementConfig, 'services overview: vLLM placement read failed')),
        this.effectiveSettings
          .resolveEffective(VLLM_PLACEMENT_STATUS_KEY, { tenantId: SYSTEM_TENANT_ID })
          .then((r) => (r?.value as VllmPlacementRequestRecord | undefined) ?? null)
          .catch(soft(null, 'services overview: placement status read failed')),
        this.residency.getView().catch(soft(null, 'services overview: residency view failed')),
        this.hopeServices.get().catch(soft(null, 'services overview: hope-services read failed')),
        this.readiness.getSnapshot().catch(soft(null, 'services overview: readiness snapshot read failed')),
        // A failing autoscale read leaves every recommendation null; it never fails this read.
        this.autoscale
          ? this.autoscale.listViews().catch(soft([] as VllmAutoscaleView[], 'services overview: autoscale views failed'))
          : Promise.resolve([]),
        // F-3 — the PLATFORM's connections only (SYSTEM tier, explicit): a tenant's endpoints are never servers here.
        this.connections
          ? this.connections.list('llm', SYSTEM_TENANT_ID).catch(soft(null, 'services overview: SYSTEM connections read failed'))
          : Promise.resolve(null),
        // F-2 — guardrail.* keys are SUPER_ADMIN-only: tenant rows never win at runtime, so SYSTEM is the answer.
        Promise.all(
          GUARDRAIL_TASK_KEYS.map((key) =>
            this.routing
              ? this.routing
                  .resolveDefault(SYSTEM_TENANT_ID, key, { systemOnly: true })
                  .catch(soft(null, `services overview: ${key} election failed`))
              : Promise.resolve(null),
          ),
        ),
        // Platform-wide (no tenant filter): the load on a server is every tenant's calls to it.
        this.attempts
          ? this.attempts
              .aggregateByConnection({ from: new Date(now - ENGINE_LOAD_WINDOW_MS), to: new Date(now) }, ENGINE_LOAD_MAX_CONNECTIONS)
              .catch(soft(null, 'services overview: inference ledger read failed'))
          : Promise.resolve(null),
        ...promKeys.map((k) =>
          this.prometheus.instantVector(SERVICES_OVERVIEW_PROMQL[k]).catch(soft([] as PrometheusSample[], `services overview: ${k} failed`)),
        ),
      ]);
    const prom = Object.fromEntries(promKeys.map((k, i) => [k, samples[i]])) as Reads['prom'];
    return {
      observedAt,
      vllm,
      placement: placement ?? {},
      placementStatus,
      residency,
      hope,
      snapshot,
      autoscale: autoscale ?? [],
      connections,
      guardrailDefaults: guardrailDefaults.filter((d): d is ResolvedTaskDefault => d !== null),
      prom,
      ledger,
    };
  }

  // ── vLLM pools ──

  private vllmRows(r: Reads): ModelResidencyServiceRow[] {
    const live = r.vllm && r.vllm.heartbeat === 'live' ? r.vllm : null;
    const pools = r.vllm ? r.vllm.pools.map((p) => p.pool) : Object.keys(r.placement);
    const rps = sumByPool(r.prom.vllmRps);
    const inflight = sumByPool(r.prom.vllmInflight);
    const inflightLimit = sumByPool(r.prom.vllmInflightLimit);
    const scraped = sumByPool(r.prom.vllmScraped);
    return [...new Set(pools)].sort().map((pool) => {
      const view = live?.pools.find((p) => p.pool === pool) ?? null;
      const budgetGiB = view?.vramBudgetGiB ?? r.vllm?.pools.find((p) => p.pool === pool)?.vramBudgetGiB ?? null;
      const instances = (r.placement[pool]?.instances ?? []).filter((i) => i.replicas > 0);
      const cards = instances.map((i) => ({ index: i.gpu, reservedMiB: budgetGiB === null ? null : budgetGiB * 1024 * i.replicas }));
      const reserved = cards.map((c) => c.reservedMiB).filter((v): v is number => v !== null);
      const desired = instances.reduce((sum, i) => sum + i.replicas, 0);
      const ready = view ? view.replicas.filter((x) => x.loading.length === 0 && x.reloading.length === 0).length : null;
      const autoscale = r.autoscale.find((v) => v.pool === pool && v.policy);
      const load = rps.get(pool);
      const inUse = inflight.get(pool);
      const limit = inflightLimit.get(pool);
      // Scraped but no gauges: no engine has loaded on any instance, so nothing is in flight and nothing is admitted.
      const concurrency: ModelResidencyServiceConcurrency | null =
        inUse !== undefined && limit !== undefined
          ? { inflight: Math.round(inUse), limit: Math.round(limit) }
          : scraped.has(pool)
            ? { inflight: Math.round(inUse ?? 0), limit: Math.round(limit ?? 0) }
            : null;
      return {
        key: `vllm:${pool}`,
        kind: 'model-server',
        name: `vLLM · ${pool}`,
        health: this.vllmHealth(view, ready, desired, r.placementStatus, pool),
        lastReportAt: view ? r.observedAt : null,
        replicas: view && ready !== null ? { ready, desired } : null,
        resources: { cards, vramReservedMiB: reserved.length > 0 ? reserved.reduce((a, b) => a + b, 0) : null, cpuCores: null },
        models: view ? view.models.map((m) => ({ modelKey: m.modelRef, state: poolModelState(m.replicas.map((x) => x.status)) })) : [],
        uses: [],
        load: load === undefined ? null : { value: round(load, 2), unit: 'req/s', limit: null },
        scaling: autoscale ? { mode: autoscale.policy!.mode, enforced: false, recommendation: { ...autoscale.recommendation } } : { ...NO_SCALING },
        controls: { placement: true, attach: true, load: true },
        concurrency,
      };
    });
  }

  private vllmHealth(
    view: VllmPoolResidencyResponse | null,
    ready: number | null,
    desired: number,
    status: VllmPlacementRequestRecord | null,
    pool: string,
  ): ServiceOverviewHealth {
    if (!view || ready === null) return 'unknown';
    if (desired === 0) return view.replicas.length > 0 ? 'healthy' : 'unknown';
    if (ready >= desired) return 'healthy';
    const warming = view.replicas.some((x) => x.loading.length > 0 || x.reloading.length > 0);
    const placing = status !== null && IN_FLIGHT.has(status.status) && (!status.placement || pool in status.placement);
    if (warming || placing) return 'starting';
    return ready > 0 ? 'degraded' : 'unreachable';
  }

  // ── LM Studio / Ollama (the platform's self-hosted provider connections, F-3) ──

  /**
   * One entry per ENABLED SYSTEM `llm` connection whose provider type is LM Studio or Ollama, keyed by
   * the CONNECTION slug. The `lmstudio` spelling alias is folded when the canonical row exists. When the
   * connection read failed, the snapshot's engines stand in under their provider id (the legacy row's slug).
   */
  private engineConnections(r: Reads): EngineConnection[] {
    const servers = new Map(ENGINE_SERVERS.map((s) => [s.provider as string, s]));
    if (r.connections === null) {
      return ENGINE_SERVERS.flatMap((server) =>
        (r.snapshot?.engines ?? [])
          .filter((e) => e.provider === server.provider)
          .slice(0, 1)
          .map((e) => ({
            id: null,
            key: `${server.prefix}:${server.provider}`,
            type: server.provider,
            slug: server.provider,
            label: server.provider,
            legacy: true,
            host: e.baseUrlHost,
          })),
      );
    }
    const rows = r.connections.filter((c) => c.enabled);
    const hasCanonicalLmStudio = rows.some((c) => c.provider === 'lm-studio');
    const out: EngineConnection[] = [];
    for (const c of rows) {
      if (hasCanonicalLmStudio && c.provider === 'lmstudio') continue;
      const legacyType = providerTypeOfLegacyProvider(c.provider);
      const server = servers.get((legacyType ?? c.providerType ?? '') as string);
      if (!server) continue;
      out.push({
        id: c.id,
        key: `${server.prefix}:${c.slug}`,
        type: server.provider,
        slug: c.slug,
        label: c.name ?? c.slug,
        legacy: legacyType !== null,
        host: hostOf(c.baseUrl),
      });
    }
    // Per server: the legacy row first (the sweep probes it, the residency agent reports it), then by slug.
    const order = ENGINE_SERVERS.map((s) => s.provider as string);
    return out.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || Number(b.legacy) - Number(a.legacy) || a.slug.localeCompare(b.slug));
  }

  private engineRows(r: Reads, engines: EngineConnection[]): ModelResidencyServiceRow[] {
    const stale = new Set(r.residency?.freshness.staleServices ?? []);
    return ENGINE_SERVERS.flatMap((server) =>
      engines
        .filter((c) => c.type === server.provider)
        .map((c, i): ModelResidencyServiceRow => {
          // The sweep probes one address per provider: the legacy row's, or a typed row at the same host.
          const engine = (r.snapshot?.engines ?? []).find(
            (e) => e.provider === server.provider && (c.legacy || (c.host !== null && c.host === e.baseUrlHost)),
          );
          // The residency agent and the in-cluster deployment are ONE LM Studio: the first row of the server.
          const primary = i === 0;
          const residencyModels = server.residency && primary ? this.residencyModels(r, server.residency) : null;
          const catalogueModels = engine
            ? Object.values(r.snapshot?.models ?? {})
                .filter((m) => m.provider === server.provider)
                .map((m) => ({ modelKey: m.slug, state: READINESS_STATE[m.readiness] ?? 'unknown' }))
            : [];
          let health: ServiceOverviewHealth = engine ? (ENGINE_HEALTH[engine.status] ?? 'unknown') : 'unknown';
          if (server.residency && stale.has(server.residency) && (health === 'healthy' || health === 'degraded')) health = 'stale';
          const replicas = server.deployment && primary ? this.replicas(r, server.deployment) : null;
          const load = this.engineLoad(r, c);
          return {
            key: c.key,
            kind: 'model-server',
            name: `${server.label} (${c.label})`,
            health: this.starting(health, replicas),
            lastReportAt: engine ? (r.snapshot?.checkedAt ?? null) : null,
            replicas,
            resources: residencyModels ? residencyModels.resources : { cards: [], vramReservedMiB: null, cpuCores: null },
            models: residencyModels ? residencyModels.models : catalogueModels,
            uses: [],
            load,
            scaling: { ...NO_SCALING },
            controls: { placement: false, attach: true, load: true },
            concurrency: null,
          };
        }),
    );
  }

  /**
   * F-2 — the engine rows the guardrail's elected models run on: the election's own connection, else the
   * model's `sourceConnectionId`, else (a legacy engine provider id) that provider's legacy row.
   */
  private guardrailUses(r: Reads, engines: EngineConnection[]): string[] {
    const keys = new Set<string>();
    for (const { policy, model } of r.guardrailDefaults) {
      const connectionId = policy?.providerConnectionId ?? model?.sourceConnectionId ?? null;
      const byId = connectionId ? engines.find((c) => c.id === connectionId) : undefined;
      const legacyType = model?.provider ? providerTypeOfLegacyProvider(model.provider) : null;
      const byProvider = !connectionId && legacyType ? engines.find((c) => c.type === legacyType && c.legacy) : undefined;
      const hit = byId ?? byProvider;
      if (hit) keys.add(hit.key);
    }
    return [...keys].sort();
  }

  // ── the HOPE services (tts is a model server) ──

  private serviceRow(spec: ServiceSpec, r: Reads, engines: EngineConnection[]): ModelResidencyServiceRow {
    let health: ServiceOverviewHealth;
    let lastReportAt: string | null;
    let hopeEntry: HopeServiceResponse | undefined;
    if (spec.health === 'hope-services') {
      hopeEntry = r.hope?.services.find((s) => s.id === spec.key);
      health = hopeEntry ? HOPE_HEALTH[hopeEntry.status] : 'unknown';
      lastReportAt = hopeEntry?.checkedAt ?? null;
    } else {
      const entry = r.snapshot?.services.find((s) => s.key === spec.key);
      health = !entry || !entry.lastSeenAt ? 'unknown' : entry.healthy ? 'healthy' : 'unreachable';
      lastReportAt = entry?.lastSeenAt ?? null;
    }
    if (spec.residency && r.residency?.freshness.staleServices.includes(spec.residency) && (health === 'healthy' || health === 'degraded')) {
      health = 'stale';
    }
    const replicas = this.replicas(r, spec.deployment);
    const fromResidency = spec.models === 'residency' && spec.residency ? this.residencyModels(r, spec.residency) : null;
    const models: ModelResidencyServiceModel[] =
      spec.models === 'residency'
        ? (fromResidency?.models ?? [])
        : spec.models === 'catalogue'
          ? (hopeEntry?.models ?? []).map((m) => ({
              modelKey: m.slug,
              state: READINESS_STATE[r.snapshot?.models[m.id]?.readiness ?? 'unknown'] ?? 'unknown',
            }))
          : [];
    const uses =
      spec.key === 'guardrail'
        ? this.guardrailUses(r, engines)
        : spec.usesKinds.length > 0
          ? (r.vllm?.pools ?? [])
              .filter((p) => p.acceptedKinds.some((k) => spec.usesKinds.includes(k)))
              .map((p) => `vllm:${p.pool}`)
              .sort()
          : [];
    return {
      key: spec.key,
      kind: spec.kind,
      name: spec.name,
      health: this.starting(health, replicas),
      lastReportAt,
      replicas,
      resources: { ...(fromResidency?.resources ?? { cards: [], vramReservedMiB: null }), cpuCores: this.cpuCores(r, spec.deployment) },
      models,
      uses,
      load: this.serviceLoad(spec, r),
      scaling: { ...NO_SCALING },
      controls: { placement: false, ...spec.controls },
      concurrency: null,
    };
  }

  // ── shared helpers ──

  /** A service's resident models and the cards they sit on (bytes are MEASURED; `null` when none is known). */
  private residencyModels(r: Reads, service: ResidencyName): { models: ModelResidencyServiceModel[]; resources: ModelResidencyServiceResources } {
    const entries = (r.residency?.models ?? []).filter((m) => m.service === service);
    const models = new Map<string, ServiceOverviewModelState>();
    for (const m of entries) if (models.get(m.modelRef) !== 'loaded') models.set(m.modelRef, m.state);
    const cards = [...new Set(entries.map((m) => cardIndex(m.device)).filter((i): i is number => i !== null))].sort((a, b) => a - b);
    const bytes = entries.filter((m) => cardIndex(m.device) !== null && m.bytes !== null).map((m) => m.bytes as number);
    return {
      models: [...models].map(([modelKey, state]) => ({ modelKey, state })),
      resources: {
        cards: cards.map((index) => ({ index, reservedMiB: null })),
        vramReservedMiB: bytes.length > 0 ? Math.round(bytes.reduce((a, b) => a + b, 0) / MiB) : null,
        cpuCores: null,
      },
    };
  }

  private replicas(r: Reads, deployment: string): ModelResidencyServiceReplicas | null {
    const ready = r.prom.replicasReady.find((s) => s.metric.deployment === deployment)?.value;
    const desired = r.prom.replicasDesired.find((s) => s.metric.deployment === deployment)?.value;
    return ready === undefined || desired === undefined ? null : { ready, desired };
  }

  private cpuCores(r: Reads, deployment: string): number | null {
    const pods = r.prom.cpuRequests.filter((s) => deploymentOfPod(s.metric.pod) === deployment);
    return pods.length > 0
      ? round(
          pods.reduce((a, s) => a + s.value, 0),
          2,
        )
      : null;
  }

  /** 'starting' while fewer replicas are ready than desired on an otherwise healthy service. */
  private starting(health: ServiceOverviewHealth, replicas: ModelResidencyServiceReplicas | null): ServiceOverviewHealth {
    return health === 'healthy' && replicas && replicas.ready < replicas.desired ? 'starting' : health;
  }

  /**
   * TASK-1178 w3 — requests per minute to one LM Studio / Ollama connection, from the ledger: its own attempts, plus,
   * for the legacy row, the engine calls that named no connection (grouped under the provider). `null` = ledger unread.
   */
  private engineLoad(r: Reads, c: EngineConnection): ModelResidencyServiceLoad | null {
    if (r.ledger === null) return null;
    const attempts = r.ledger
      .filter(
        (row) =>
          (c.id !== null && row.connectionId === c.id) ||
          (c.legacy && row.connectionId === null && (providerTypeOfLegacyProvider(row.provider) ?? row.provider) === c.type),
      )
      .reduce((sum, row) => sum + row.attempts, 0);
    return { value: round(attempts / (ENGINE_LOAD_WINDOW_MS / 60_000), 1), unit: 'req/min', limit: null };
  }

  private reqPerMin(r: Reads, job: string): ModelResidencyServiceLoad | null {
    const value = r.prom.reqPerMin.find((s) => s.metric.job === job)?.value;
    return value === undefined ? null : { value: round(value, 1), unit: 'req/min', limit: null };
  }

  private serviceLoad(spec: ServiceSpec, r: Reads): ModelResidencyServiceLoad | null {
    if (spec.load.kind === 'reqPerMin') return this.reqPerMin(r, spec.load.job);
    const sample = spec.load.kind === 'sttSessions' ? r.prom.sttSessions[0] : r.prom.workerJobs[0];
    return sample ? { value: Math.round(sample.value), unit: spec.load.kind === 'sttSessions' ? 'sessions' : 'jobs', limit: null } : null;
  }

  /** Row-independent, so it runs first: residency is platform administration (SUPER_ADMIN, tenant-less). */
  private assertPlatformAdmin(): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException('Only platform administrators may read the inference services overview.');
    if (this.tenantId) throw new ForbiddenException('The services overview is platform-wide; clear the working tenant to read it.');
  }
}
