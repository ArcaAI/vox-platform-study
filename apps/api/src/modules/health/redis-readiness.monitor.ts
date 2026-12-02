import {
  GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT,
  GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY,
  IAppSettingsService,
  IConfigService,
  IRedisCacheService,
} from '@arcaai/applications';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { StreamTicketService } from '../auth/stream-ticket.service';

/**
 * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — Redis-aware readiness, with hysteresis.
 *
 * A gateway partitioned from Valkey stayed Ready because `/health/ready` checked only the shutdown
 * flag, so Traefik kept routing resumes and creates to a gateway whose every route needs Redis
 * (sessions, tickets, rate limiter). This monitor PINGs the cache's `command` connection every
 * interval; after {@link REDIS_READINESS_FAILURE_THRESHOLD} consecutive failures Redis is unready,
 * and the FIRST success makes it ready again. Readiness only: liveness never consults it, so an
 * outage takes the pod out of rotation and never restarts it. Accepted cost (owner, 2026-11-24): in
 * a full Valkey outage every gateway is unready.
 *
 * The constants are probe mechanics, not tuning knobs (no env var, no setting).
 *
 * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — the stream-ticket store is a SEPARATE cache connection
 * (every `RedisCacheModule.register()` import builds its own), so the PING above says nothing about
 * it: in E-6 one pod's ticket client stayed dead for minutes while this monitor's PING answered. Each
 * tick therefore also probes the ticket store; once it has been down for longer than the governed
 * grace (`gatewayReadiness.ticketStoreGraceMs`) the ticket store is unready, and its first success
 * makes it ready again. Readiness only, like the PING.
 */

/** One PING per second. */
export const REDIS_READINESS_PROBE_INTERVAL_MS = 1_000;
/** A probe unanswered after one interval is a failure, so probes never overlap. */
export const REDIS_READINESS_PROBE_TIMEOUT_MS = 1_000;
/** Consecutive failures before Redis is unready: ~3 s, which rides out one slow reply. */
export const REDIS_READINESS_FAILURE_THRESHOLD = 3;

@Injectable()
export class RedisReadinessMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisReadinessMonitor.name);
  private timer: NodeJS.Timeout | null = null;
  private consecutiveFailures = 0;
  private ready = true;
  /** When the ticket store's current outage began (ms epoch), `null` while it answers. */
  private ticketStoreDownSince: number | null = null;
  private ticketStoreReady = true;

  constructor(
    @Inject(IRedisCacheService) private readonly cache: Pick<IRedisCacheService, 'ping'>,
    @Optional() @Inject(IConfigService) private readonly config?: Pick<IConfigService, 'isRedisConfigured'>,
    // TASK-1184 W10b — optional and TRAILING: a graph without the ticket store keeps the old probe.
    @Optional() @Inject(StreamTicketService) private readonly ticketStore?: Pick<StreamTicketService, 'pingStore'>,
    @Optional()
    @Inject(IAppSettingsService)
    private readonly settings?: Pick<IAppSettingsService, 'hasSetting' | 'getValueWithDefault'>,
  ) {}

  /** False only after the failure threshold; true without a configured Redis (no opinion). */
  get isRedisReady(): boolean {
    return this.ready;
  }

  /** False only once the ticket store has been down beyond the grace; true without one (no opinion). */
  get isTicketStoreReady(): boolean {
    return this.ticketStoreReady;
  }

  onModuleInit(): void {
    if (!this.config?.isRedisConfigured() || !this.cache.ping) return;
    this.timer = setInterval(() => void this.probe(), REDIS_READINESS_PROBE_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async probe(): Promise<void> {
    const ticketStore = this.ticketStore;
    const [redisOk, ticketStoreOk] = await Promise.all([
      this.pingWithin(() => this.cache.ping?.() ?? Promise.resolve(false), REDIS_READINESS_PROBE_TIMEOUT_MS),
      ticketStore ? this.pingWithin(() => ticketStore.pingStore(), REDIS_READINESS_PROBE_TIMEOUT_MS) : Promise.resolve(true),
    ]);
    this.record(redisOk);
    this.recordTicketStore(ticketStoreOk);
  }

  private async pingWithin(ping: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
    let deadline: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      deadline = setTimeout(() => resolve(false), timeoutMs);
    });
    let answer: Promise<boolean>;
    try {
      answer = ping().catch(() => false);
    } catch {
      answer = Promise.resolve(false);
    }
    try {
      return await Promise.race([answer, timedOut]);
    } finally {
      clearTimeout(deadline);
    }
  }

  private record(ok: boolean): void {
    if (ok) {
      this.consecutiveFailures = 0;
      if (!this.ready) this.logger.log({ message: 'Redis reachable again — readiness restored' });
      this.ready = true;
      return;
    }
    this.consecutiveFailures += 1;
    if (this.ready && this.consecutiveFailures >= REDIS_READINESS_FAILURE_THRESHOLD) {
      this.ready = false;
      this.logger.warn({ message: 'Redis unreachable — reporting not ready', consecutiveFailures: this.consecutiveFailures });
    }
  }

  private recordTicketStore(ok: boolean): void {
    if (ok) {
      this.ticketStoreDownSince = null;
      if (!this.ticketStoreReady) this.logger.log({ message: 'Stream ticket store reachable again — readiness restored' });
      this.ticketStoreReady = true;
      return;
    }
    const now = Date.now();
    this.ticketStoreDownSince ??= now;
    const downForMs = now - this.ticketStoreDownSince;
    if (this.ticketStoreReady && downForMs >= this.ticketStoreGraceMs()) {
      this.ticketStoreReady = false;
      this.logger.warn({ message: 'Stream ticket store unreachable beyond the grace — reporting not ready', downForMs });
    }
  }

  /** The governed grace; unreadable or invalid → the descriptor default. */
  private ticketStoreGraceMs(): number {
    let value: unknown = GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT;
    try {
      if (this.settings?.hasSetting(GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY)) {
        value = this.settings.getValueWithDefault<number>(
          GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY,
          GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT,
        );
      }
    } catch {
      return GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT;
    }
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT;
  }
}
