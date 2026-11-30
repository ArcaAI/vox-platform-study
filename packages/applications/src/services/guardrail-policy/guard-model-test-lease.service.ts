import { ConflictException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { BaseService } from '../../common/base.service';
import type { IActiveUserContext } from '../../interfaces';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import { IRedisCacheService } from '../baseServices/redis/redis-cache.service';
import { IModelResidencyService } from '../model-residency/IModelResidencyService';
import type { ResidencyControlledService } from '../model-residency/model-residency.types';
import { GUARDRAIL_JUDGE_DEFAULTS, GUARDRAIL_MODEL_TEST_IDLE_SECONDS_KEY } from '../settings-registry/descriptors/guardrail-judge.descriptors';
import { TenantSettingsService } from '../settings-registry/tenant-settings.service';
import { GUARD_TASK_KEYS } from './guard-model-capability';

export const GUARD_TEST_LEASE_PREFIX = 'guardrail:model-test-lease:';
/**
 * TASK-1184 (lab F-A7-2) — the SET of leased `aiModelId`s the sweep reads, so it never walks the keyspace (a SCAN every
 * 5 s on every gateway pod cost DBSIZE/200 calls). Outside the lease prefix, so a lease SCAN never returns it.
 */
export const GUARD_TEST_LEASE_INDEX_KEY = 'guardrail:model-test-leases';
const SWEEP_INTERVAL_MS = 5_000;
const LOAD_POLL_MS = 1_000;
/** How long a test waits on a load (an API bound: the load itself carries on, and its lease still ends it). */
const LOAD_WAIT_MS = 180_000;

/** A model the test may load: its catalogue row and how residency names it. */
export interface GuardTestTarget {
  readonly aiModelId: string;
  readonly slug: string;
  readonly service: ResidencyControlledService;
  readonly modelRef: string;
}

/** `actor` is who confirmed the load; `expiresAt` is absolute, so the timer needs no process to keep it. */
interface GuardTestLease extends GuardTestTarget {
  readonly actor: { readonly id: string; readonly roles: readonly string[] };
  readonly expiresAt: number;
}

const leaseKey = (aiModelId: string): string => `${GUARD_TEST_LEASE_PREFIX}${aiModelId}`;
const codeOf = (error: unknown): unknown => ((error as { getResponse?: () => { code?: unknown } }).getResponse?.() ?? {}).code;

/**
 * TASK-1161 — the only owner of a model a guard test loaded.
 *
 * A lease is written BEFORE the load, so a crash cannot leave a loaded model nobody will unload, and it lives in Redis
 * with NO key expiry: the sweeper in any gateway process reads `expiresAt`, so the timer survives a restart and does not
 * depend on `residency.enforce`. Only a model this service loaded has a lease, which is what keeps it off every model
 * that was already resident (AC-8); a lease then re-checks at expiry, because a leased model may since have been elected,
 * pinned or put on the live path.
 *
 * Residency gates every public method on a platform admin in CLS and has no system lane, so the sweep runs as the admin
 * who confirmed the load. It never passes a `reason` or `force`: that is what keeps residency's own refusal of a
 * live-path or serving model in force.
 */
@Injectable()
export class GuardModelTestLeaseService extends BaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GuardModelTestLeaseService.name);
  /** Clock and wait seams for tests. */
  now: () => number = () => Date.now();
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(
    @Inject(IRedisCacheService) private readonly redis: IRedisCacheService,
    @Inject(IModelResidencyService) private readonly residency: IModelResidencyService,
    @Inject(IAiRoutingPolicyService) private readonly routing: IAiRoutingPolicyService,
    private readonly settings: TenantSettingsService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.GuardrailPolicyRevision);
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref?.();
    // A lease that expired while no gateway was running ends now, not a tick later. The boot sweep is the one SCAN: it
    // adopts leases written before the index existed (or whose index write was lost), then every sweep reads the index.
    void this.adoptUnindexed().then(() => this.sweep());
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Load through residency's capacity check (no force, no eviction), holding a lease. Settles once the model is resident. */
  async load(target: GuardTestTarget): Promise<void> {
    const key = leaseKey(target.aiModelId);
    // A second test of a model already leased shares that lease; only the one that wrote it may take it back.
    const owner = !(await this.redis.exists(key));
    if (owner) await this.open(target);
    const { status, body } = await this.residency.load({ service: target.service, modelRef: target.modelRef }).catch(async (error: unknown) => {
      if (owner) await this.drop(target.aiModelId);
      throw error;
    });
    if (status === 200 || !body.operationId) {
      if (owner) await this.drop(target.aiModelId);
      return;
    }
    await this.settle(target, body.operationId);
  }

  /** Test activity: restart the idle timer of any of these models that holds a lease. */
  async touch(aiModelIds: readonly string[]): Promise<void> {
    await Promise.all(
      aiModelIds.map(async (aiModelId) => {
        const lease = await this.read(leaseKey(aiModelId));
        if (lease) await this.write({ ...lease, expiresAt: this.expiry() });
      }),
    );
  }

  /** One pass over every lease, whoever wrote it. Never throws and never overlaps itself. */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const leases = await this.leases();
      for (const lease of leases.filter((candidate) => candidate.expiresAt <= this.now())) await this.end(lease);
    } catch (error) {
      this.logger.warn({ message: 'guardrail.model_test.sweep_failed', error: error instanceof Error ? error.name : 'unknown' });
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * AC-7 — a test model yields to a real load on its service. Residency reports a load it accepted, that failed, or
   * that admission refused (`model-residency.load`, `.replace`, their `.succeeded` / `.failed`, and `.load.refused`); a
   * load of a leased model is a test's own. Only a leased model is touched, and `end` still re-checks it (AC-8).
   */
  @OnEvent(SysEventType.ResourceUpdated)
  async onResidencyEvent(event: { data?: Record<string, unknown> }): Promise<void> {
    const { action, service, modelRef } = event.data ?? {};
    if (typeof action !== 'string' || !/^model-residency\.(load|replace)/.test(action)) return;
    const leases = await this.leases();
    if (leases.some((lease) => lease.modelRef === modelRef)) return;
    const yielding = leases.filter((lease) => lease.service === service);
    await Promise.all(yielding.map((lease) => this.write({ ...lease, expiresAt: 0 })));
    if (yielding.length > 0) await this.sweep();
  }

  private expiry(): number {
    return this.now() + this.idleSeconds() * 1_000;
  }

  /** OD-4 — the platform setting. Open-to-default: a settings outage must not leave a model on the GPU with no timer. */
  private idleSeconds(): number {
    try {
      const value = this.settings.resolvePlatform<number>(GUARDRAIL_MODEL_TEST_IDLE_SECONDS_KEY).value;
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value;
    } catch {
      // swallow-ok: open-to-default, a settings outage must not leave a model with no idle timer
    }
    return GUARDRAIL_JUDGE_DEFAULTS[GUARDRAIL_MODEL_TEST_IDLE_SECONDS_KEY];
  }

  private async open(target: GuardTestTarget): Promise<void> {
    const user = this.requestUser;
    await this.write({ ...target, actor: { id: user?.id ?? 'unknown', roles: user?.roles ?? [] }, expiresAt: this.expiry() });
    // `set` is silent when Redis is away, and a load with no lease would never be unloaded.
    if (!(await this.redis.exists(leaseKey(target.aiModelId)))) {
      throw new ServiceUnavailableException({
        code: 'GUARD_TEST_LEASE_UNAVAILABLE',
        message: 'The test lease store is unavailable, so nothing was loaded.',
      });
    }
  }

  /** A running load keeps its lease alive; one that outlasts the wait stays leased, so the sweeper still ends it. */
  private async settle(target: GuardTestTarget, operationId: string): Promise<void> {
    const deadline = this.now() + LOAD_WAIT_MS;
    for (;;) {
      const operation = await this.residency.getOperation(operationId);
      if (operation.status === 'succeeded') return;
      if (operation.status === 'failed') {
        await this.drop(target.aiModelId);
        throw new ConflictException({
          code: operation.error?.code ?? 'LOAD_FAILED',
          message: operation.error?.message ?? `'${target.slug}' did not load.`,
        });
      }
      if (this.now() >= deadline) {
        throw new ConflictException({ code: 'LOAD_IN_PROGRESS', message: `'${target.slug}' is still loading; run the test again shortly.` });
      }
      await this.touch([target.aiModelId]);
      await this.sleep(LOAD_POLL_MS);
    }
  }

  private async leases(): Promise<GuardTestLease[]> {
    const ids = await this.redis.smembers(GUARD_TEST_LEASE_INDEX_KEY);
    const leases = await Promise.all(ids.map((aiModelId) => this.read(leaseKey(aiModelId))));
    return leases.filter((lease): lease is GuardTestLease => lease !== null);
  }

  /** Index every lease key the index does not list. Never throws: the next boot tries again. */
  private async adoptUnindexed(): Promise<void> {
    try {
      const keys = await this.redis.scan(`${GUARD_TEST_LEASE_PREFIX}*`);
      await Promise.all(keys.map((key) => this.redis.sadd(GUARD_TEST_LEASE_INDEX_KEY, key.slice(GUARD_TEST_LEASE_PREFIX.length))));
    } catch (error) {
      this.logger.warn({ message: 'guardrail.model_test.adopt_failed', error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /** The lease key and its index entry go together; the index entry last, so a reader never misses a live lease. */
  private async drop(aiModelId: string): Promise<void> {
    await this.redis.del(leaseKey(aiModelId));
    await this.redis.srem(GUARD_TEST_LEASE_INDEX_KEY, aiModelId);
  }

  private async read(key: string): Promise<GuardTestLease | null> {
    const raw = await this.redis.get(key);
    return raw ? (JSON.parse(raw) as GuardTestLease) : null;
  }

  /** The index entry first, so a sweep that reads the index can never miss a lease that exists. */
  private async write(lease: GuardTestLease): Promise<void> {
    await this.redis.sadd(GUARD_TEST_LEASE_INDEX_KEY, lease.aiModelId);
    await this.redis.set(leaseKey(lease.aiModelId), JSON.stringify(lease));
  }

  /** A failure leaves the lease in place, so the next sweep retries: it is never read as "safe to forget". */
  private end(lease: GuardTestLease): Promise<void> {
    return this.clsService.run(async () => {
      this.clsService.set('user', lease.actor as never);
      this.clsService.set('tenantId', undefined as never);
      try {
        const held = await this.heldElsewhere(lease);
        if (!held) await this.residency.unload({ service: lease.service, modelRef: lease.modelRef });
        await this.finish(lease, held ?? 'unloaded');
      } catch (error) {
        if (codeOf(error) === 'LIVE_PATH_REASON_REQUIRED') return this.finish(lease, 'live_path');
        this.logger.warn({
          message: 'guardrail.model_test.unload_deferred',
          modelSlug: lease.slug,
          code: codeOf(error) ?? null,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    });
  }

  private async finish(lease: GuardTestLease, outcome: string): Promise<void> {
    await this.drop(lease.aiModelId);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: lease.aiModelId,
      data: { surface: 'guardrail.model-test', modelSlug: lease.slug, service: lease.service, openedBy: lease.actor.id, outcome },
    });
  }

  /** Why the model must stay loaded, or is already gone; `null` when the test still owns it. */
  private async heldElsewhere(lease: GuardTestLease): Promise<string | null> {
    const elections = await Promise.all(
      GUARD_TASK_KEYS.map((taskKey) => this.routing.resolveDefault(SYSTEM_TENANT_ID, taskKey, { systemOnly: true })),
    );
    if (elections.some((election) => election.policy?.modelId === lease.aiModelId)) return 'elected';
    const catalogue = await this.residency.getCatalogue();
    const model = catalogue.services.flatMap((group) => group.models).find((entry) => entry.aiModelId === lease.aiModelId);
    if (!model || model.status === 'not_loaded') return 'not_loaded';
    return model.keepPolicy.kind === 'always' || model.residency?.adminPinned ? 'kept' : null;
  }
}
