import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { IRedisCacheService } from '../../baseServices/redis';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import {
  CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
  CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT,
  CONSULTATION_CAPTURE_LEASE_SECONDS_KEY,
  captureLeaseSecondsProblem,
} from '../../settings-registry/descriptors/consultation-lifecycle.descriptors';
import { StreamingSessionService } from '../../stt/streaming/streamingSession.service';
import type { IStreamingSessionService } from '../../stt/streaming/IStreamingSessionService';
import type { ClinicalCredentialClass } from '../summary/clinician-attribution';
import { captureLockRedisKey } from './capture-lock.keys';
import {
  CAPTURE_CLAIM_SCRIPT,
  CAPTURE_PEEK_SCRIPT,
  CAPTURE_RELEASE_ALL_SCRIPT,
  CAPTURE_RELEASE_MEMBERS_SCRIPT,
  CAPTURE_RENEW_SCRIPT,
  CAPTURE_STEAL_SCRIPT,
} from './capture-lock.scripts';
import {
  captureHolderKey,
  type CaptureClaimant,
  type CaptureClaimOptions,
  type CaptureClaimResult,
  type CaptureHolderKey,
  type CaptureLease,
  type CaptureLockPolicy,
  type CaptureLockTarget,
  type CaptureMemberRef,
  type CapturePeekResult,
  type CaptureReleaseResult,
  type CaptureRenewResult,
  type IConsultationCaptureLockService,
} from './consultation-capture-lock.interface';

/** The lease value as stored in Redis (see `capture-lock.scripts.ts`). No PHI. */
interface StoredLease {
  holderKey: CaptureHolderKey;
  captureGroupId?: string;
  sids: string[];
  credentialClass: ClinicalCredentialClass;
  principalId: string;
  since: string;
}

const CREDENTIAL_CLASSES: ReadonlySet<string> = new Set<ClinicalCredentialClass>(['jwt', 'api-key', 'service-account']);

/** A reply the scripts never give: the caller maps it to `unavailable`. */
class UnreadableReply extends Error {}

/**
 * TASK-1105 — the exclusive capture lease (owner OD-1): one Redis key per consultation, written
 * only by the owner-checked Lua scripts in `capture-lock.scripts.ts`. See the contract in
 * `consultation-capture-lock.interface.ts`.
 *
 * Failure posture: no method throws. Redis unwired, down, or answering something unreadable ⇒
 * `unavailable`; the lifecycle then applies the derived live-binding check (AC-10).
 */
@Injectable()
export class ConsultationCaptureLockService implements IConsultationCaptureLockService {
  private readonly logger = new Logger(ConsultationCaptureLockService.name);

  constructor(
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'eval'>,
    // `@Inject` is load-bearing: a `Pick<>` param emits `Object`, and `@Optional` would then inject
    // `undefined` and serve every tenant the code default (exclusive off).
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
    // AC-7 — a held lease none of whose members apps/stt reports `active` is stale. Unwired ⇒ never stale.
    @Optional()
    @Inject(StreamingSessionService)
    private readonly streamingSessions?: Pick<IStreamingSessionService, 'getSessionStatus'>,
  ) {}

  async claim(target: CaptureLockTarget, claimant: CaptureClaimant, options: CaptureClaimOptions = {}): Promise<CaptureClaimResult> {
    if (claimant.sessionIds.length === 0) return { outcome: 'unavailable', reason: 'no session to hold the capture with' };
    const { leaseSeconds } = await this.resolvePolicy(target.tenantId);
    const value = JSON.stringify(this.storedOf(claimant));
    try {
      const { result: first, raw } = await this.claimOnce(target, value, leaseSeconds, options.takeover === true);
      if (first.outcome !== 'held' || options.takeover) return first;
      if (!(await this.isStale(target, first.holder))) return first;
      const stolen = await this.run(CAPTURE_STEAL_SCRIPT, target, raw as string, value, leaseSeconds);
      if (stolen[0] === 'acquired') {
        return { outcome: 'acquired', lease: this.leaseOf(stolen[1], stolen[2]), replaced: first.holder };
      }
      if (stolen[0] !== 'changed') throw new UnreadableReply(String(stolen[0]));
      // The value moved between the read and the steal: answer what the key says now (no second steal).
      return (await this.claimOnce(target, value, leaseSeconds, false)).result;
    } catch (error) {
      return this.unavailable('claim', target, error);
    }
  }

  async renew(target: CaptureLockTarget, member: CaptureMemberRef): Promise<CaptureRenewResult> {
    const { leaseSeconds } = await this.resolvePolicy(target.tenantId);
    try {
      const reply = await this.run(CAPTURE_RENEW_SCRIPT, target, member.sessionId, captureHolderKey(member), leaseSeconds);
      switch (reply[0]) {
        case 'renewed':
          return { outcome: 'renewed', leaseExpiresAt: this.expiresAt(reply[1]) };
        case 'lost':
          return { outcome: 'lost' };
        case 'absent':
          return { outcome: 'absent' };
        default:
          throw new UnreadableReply(String(reply[0]));
      }
    } catch (error) {
      return this.unavailable('renew', target, error);
    }
  }

  async release(target: CaptureLockTarget, scope?: { sessionIds: readonly string[] }): Promise<CaptureReleaseResult> {
    try {
      const reply = scope
        ? await this.run(CAPTURE_RELEASE_MEMBERS_SCRIPT, target, JSON.stringify([...scope.sessionIds]))
        : await this.run(CAPTURE_RELEASE_ALL_SCRIPT, target);
      switch (reply[0]) {
        case 'released':
          return { outcome: 'released' };
        case 'retained':
          return { outcome: 'retained', lease: this.leaseOf(reply[1], reply[2]) };
        case 'not_holder':
          return { outcome: 'not_holder' };
        case 'absent':
          return { outcome: 'absent' };
        default:
          throw new UnreadableReply(String(reply[0]));
      }
    } catch (error) {
      return this.unavailable('release', target, error);
    }
  }

  async peek(target: CaptureLockTarget): Promise<CapturePeekResult> {
    try {
      const reply = await this.run(CAPTURE_PEEK_SCRIPT, target);
      if (reply[0] === 'free') return { outcome: 'free' };
      if (reply[0] === 'held') return { outcome: 'held', lease: this.leaseOf(reply[1], reply[2]) };
      throw new UnreadableReply(String(reply[0]));
    } catch (error) {
      return this.unavailable('peek', target, error);
    }
  }

  /** `open-to-default`: an unreadable or unusable value serves the code default (off, 45 s). */
  async resolvePolicy(tenantId: string): Promise<CaptureLockPolicy> {
    const [exclusive, leaseSeconds] = await Promise.all([
      this.readSetting(CONSULTATION_CAPTURE_EXCLUSIVE_KEY, tenantId),
      this.readSetting(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY, tenantId),
    ]);
    return {
      exclusive: exclusive === true,
      leaseSeconds: captureLeaseSecondsProblem(leaseSeconds) === undefined ? (leaseSeconds as number) : CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT,
    };
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────────

  private async claimOnce(
    target: CaptureLockTarget,
    value: string,
    leaseSeconds: number,
    takeover: boolean,
  ): Promise<{ result: CaptureClaimResult; raw?: string }> {
    const reply = await this.run(CAPTURE_CLAIM_SCRIPT, target, value, leaseSeconds, takeover ? '1' : '0');
    switch (reply[0]) {
      case 'acquired':
        return { result: { outcome: 'acquired', lease: this.leaseOf(reply[1], reply[2]) } };
      case 'joined':
        return { result: { outcome: 'joined', lease: this.leaseOf(reply[1], reply[2]) } };
      case 'taken_over':
        // The replaced holder's TTL is gone with its value; its expiry is reported as "now".
        return { result: { outcome: 'taken_over', lease: this.leaseOf(reply[1], reply[2]), replaced: this.leaseOf(reply[3], 0) } };
      case 'held':
        // `raw` is the exact stored value: the steal compares against it byte for byte.
        return { result: { outcome: 'held', holder: this.leaseOf(reply[1], reply[2]) }, raw: String(reply[1]) };
      default:
        throw new UnreadableReply(String(reply[0]));
    }
  }

  /** AC-7 — stale iff apps/stt ANSWERED for every member and reported none of them active. */
  private async isStale(target: CaptureLockTarget, holder: CaptureLease): Promise<boolean> {
    if (!this.streamingSessions || holder.sessionIds.length === 0) return false;
    const streamingSessions = this.streamingSessions;
    const statuses = await Promise.all(
      holder.sessionIds.map(async (sessionId) => {
        try {
          return (await streamingSessions.getSessionStatus(sessionId, target.tenantId))?.status ?? 'unknown';
        } catch {
          return null; // not verified: never steal on it
        }
      }),
    );
    return statuses.every((status) => status !== null && status !== 'active');
  }

  private async run(script: string, target: CaptureLockTarget, ...args: (string | number)[]): Promise<unknown[]> {
    if (!this.redis) throw new UnreadableReply('Redis is not wired');
    const reply = await this.redis.eval(script, 1, captureLockRedisKey(target), ...args);
    if (!Array.isArray(reply) || reply.length === 0) throw new UnreadableReply('Redis unavailable or the script failed');
    return reply;
  }

  private storedOf(claimant: CaptureClaimant): StoredLease {
    const holderKey = captureHolderKey({ sessionId: claimant.sessionIds[0], captureGroupId: claimant.captureGroupId });
    return {
      holderKey,
      ...(claimant.captureGroupId ? { captureGroupId: claimant.captureGroupId } : {}),
      sids: [...new Set(claimant.sessionIds)],
      credentialClass: claimant.principal.credentialClass,
      principalId: claimant.principal.principalId,
      since: new Date().toISOString(),
    };
  }

  private leaseOf(raw: unknown, pttl: unknown): CaptureLease {
    let stored: StoredLease;
    try {
      stored = JSON.parse(String(raw)) as StoredLease;
    } catch {
      throw new UnreadableReply('lease value is not JSON');
    }
    if (
      !stored ||
      typeof stored.holderKey !== 'string' ||
      !Array.isArray(stored.sids) ||
      !CREDENTIAL_CLASSES.has(stored.credentialClass) ||
      typeof stored.principalId !== 'string' ||
      typeof stored.since !== 'string'
    ) {
      throw new UnreadableReply('lease value has an unexpected shape');
    }
    return {
      holderKey: stored.holderKey,
      ...(typeof stored.captureGroupId === 'string' && stored.captureGroupId ? { captureGroupId: stored.captureGroupId } : {}),
      sessionIds: stored.sids.map(String),
      principal: { credentialClass: stored.credentialClass, principalId: stored.principalId },
      since: stored.since,
      leaseExpiresAt: this.expiresAt(pttl),
    };
  }

  private expiresAt(pttl: unknown): string {
    const ms = typeof pttl === 'number' && pttl > 0 ? pttl : 0;
    return new Date(Date.now() + ms).toISOString();
  }

  private unavailable(operation: string, target: CaptureLockTarget, error: unknown): { outcome: 'unavailable'; reason: string } {
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn({ message: `Capture lease ${operation} unavailable`, consultationId: target.consultationId, reason });
    return { outcome: 'unavailable', reason };
  }

  private async readSetting(key: string, tenantId: string): Promise<unknown> {
    if (!this.effectiveSettings) return undefined;
    try {
      return (await this.effectiveSettings.resolveEffective(key, { tenantId })).value;
    } catch (error) {
      this.logger.warn({
        message: 'Capture lock setting unresolved — using the code default',
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
