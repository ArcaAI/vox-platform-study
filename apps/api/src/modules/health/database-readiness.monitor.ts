import type { CoreDatabaseService } from '@arcaai/domains';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';

/**
 * TASK-1184 W11a (F-E14-1, OD-W7-54, lab E-14) — database-aware readiness, with a grace.
 *
 * When the node under the Postgres primary was lost, the gateway's pool sat on dead sockets for ~17
 * minutes while `/health/ready` stayed 200, so nothing took the pod out of rotation. This monitor runs
 * one `SELECT 1` per interval through the SAME pool requests use (`CoreDatabaseService.client`) — a
 * fresh side connection would reach the new primary and report ready while every request still failed
 * on the dead pool. Each probe is bounded client-side, and at most one probe query is in flight, so a
 * dead socket can hold at most one pool slot for the probe. Once the database has been unreachable
 * for longer than {@link DB_READINESS_GRACE_MS} it is unready; the FIRST success makes it ready again.
 * Readiness only, like the Redis probes next door: liveness never consults it, so a database outage
 * takes pods out of rotation and never restarts them. Accepted cost (as for Redis): in a full database
 * outage every gateway is unready — but every route that needs the database fails anyway.
 *
 * WHY THE GRACE IS A CODE CONSTANT (not a `global-kv` descriptor like the ticket store's grace):
 * the governed settings live in the database, so a grace that needs the database to be read is
 * circular exactly when it matters, and it is not bootstrap configuration either, so it is no env var.
 * Like the Redis probe constants these are probe mechanics. Sane range: {@link DB_READINESS_GRACE_MS_MIN}
 * to {@link DB_READINESS_GRACE_MS_MAX}. Below ~5 s a single slow probe or GC pause flaps the pod; above
 * ~60 s the pod keeps taking traffic it cannot serve for longer than a CNPG node-loss failover (102 s
 * measured) is worth hiding. The 15 s default hides a short blip but drops the pod ~15 s into a real
 * outage — on a pod kill (24.5 s failover) that means ~10 s unready.
 */

/** One `SELECT 1` every 2 s. */
export const DB_READINESS_PROBE_INTERVAL_MS = 2_000;
/** A probe unanswered after one interval is a failure, so probes never overlap on the clock. */
export const DB_READINESS_PROBE_TIMEOUT_MS = 2_000;
/** How long the database must stay unreachable before the pod is unready. */
export const DB_READINESS_GRACE_MS = 15_000;
/** Documented lower bound of a sane grace (see the class comment). */
export const DB_READINESS_GRACE_MS_MIN = 5_000;
/** Documented upper bound of a sane grace (see the class comment). */
export const DB_READINESS_GRACE_MS_MAX = 60_000;

/** The one thing the probe needs: the request-path Prisma client. */
type DatabaseProbeTarget = { readonly client: { $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => PromiseLike<unknown> } };

@Injectable()
export class DatabaseReadinessMonitor implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseReadinessMonitor.name);
  private timer: NodeJS.Timeout | null = null;
  /** When the current outage began (ms epoch), `null` while the database answers. */
  private downSince: number | null = null;
  private ready = true;
  /** The probe query still pending on the pool, if any — never more than one. */
  private inFlight: Promise<boolean> | null = null;

  constructor(
    @Optional()
    @Inject('CORE_DATABASE_SERVICE')
    private readonly database?: Pick<CoreDatabaseService, 'client'> | DatabaseProbeTarget,
  ) {}

  /** False only once the database has been unreachable beyond the grace; true without one (no opinion). */
  get isDatabaseReady(): boolean {
    return this.ready;
  }

  onModuleInit(): void {
    if (!this.database) return;
    this.timer = setInterval(() => void this.probe(), DB_READINESS_PROBE_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async probe(): Promise<void> {
    // The previous probe is still waiting on the pool: the database is not answering. Do not queue a
    // second query behind it — that would take another slot from the requests.
    if (this.inFlight) {
      this.record(false);
      return;
    }
    const query = this.selectOne();
    this.inFlight = query;
    void query.finally(() => {
      if (this.inFlight === query) this.inFlight = null;
    });
    this.record(await this.within(query, DB_READINESS_PROBE_TIMEOUT_MS));
  }

  private selectOne(): Promise<boolean> {
    try {
      const client = (this.database as DatabaseProbeTarget).client;
      return Promise.resolve(client.$queryRaw`SELECT 1`).then(
        () => true,
        () => false,
      );
    } catch {
      // Vault mode before init, or a client torn down: a failed probe, not a crash.
      return Promise.resolve(false);
    }
  }

  private async within(answer: Promise<boolean>, timeoutMs: number): Promise<boolean> {
    let deadline: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      deadline = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([answer, timedOut]);
    } finally {
      clearTimeout(deadline);
    }
  }

  private record(ok: boolean): void {
    if (ok) {
      this.downSince = null;
      if (!this.ready) this.logger.log({ message: 'Database reachable again — readiness restored' });
      this.ready = true;
      return;
    }
    const now = Date.now();
    this.downSince ??= now;
    const downForMs = now - this.downSince;
    if (this.ready && downForMs >= DB_READINESS_GRACE_MS) {
      this.ready = false;
      this.logger.warn({ message: 'Database unreachable beyond the grace — reporting not ready', downForMs });
    }
  }
}
