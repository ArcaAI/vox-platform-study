/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';

/**
 * TASK-1188 C-4 (P3-OD-3) — a monthly money cap on ONE tenant's PLATFORM-FUNDED spend at one
 * provider of one service, or at one SYSTEM connection of it (`connectionId`; null = every platform
 * connection of `(service, provider)`). Configuration, platform-governed: a platform admin writes
 * it, the capped tenant owns the row (`tenantId`) and may read it.
 *
 * `(service, provider, connectionId)` is the cap's identity and never changes after create; only the
 * cap and its thresholds are edited. `lastNotifiedPct` / `lastNotifiedPeriod` are notice bookkeeping,
 * written only by the repository's guarded claim (`ProviderSpendCapRepository.claimNotice`).
 */
export interface IProviderSpendCapEntity extends IBaseTenantEntity {
  service: string;
  provider: string;
  connectionId?: string | null;
  /** Integer micros of the tenant's billing currency, SELL side. Strictly positive. */
  monthlyCapMicros: bigint;
  /** Percent thresholds (1–100) that notify the tenant's admins. */
  notifyAtPct?: number[];
  lastNotifiedPct?: number | null;
  /** `YYYY-MM` (UTC) the `lastNotifiedPct` belongs to. */
  lastNotifiedPeriod?: string | null;
}

export const PROVIDER_SPEND_CAP_DEFAULT_NOTIFY_AT_PCT: readonly number[] = Object.freeze([80, 100]);

/** Sorted, de-duplicated thresholds. */
export function normaliseNotifyAtPct(values: readonly number[] | null | undefined): number[] {
  return [...new Set(values ?? PROVIDER_SPEND_CAP_DEFAULT_NOTIFY_AT_PCT)].sort((a, b) => a - b);
}

export class ProviderSpendCapEntity extends BaseTenantEntity {
  private _metaData?: IProviderSpendCapEntity['metaData'];
  private _service: IProviderSpendCapEntity['service'];
  private _provider: IProviderSpendCapEntity['provider'];
  private _connectionId: string | null;
  private _monthlyCapMicros: IProviderSpendCapEntity['monthlyCapMicros'];
  private _notifyAtPct: number[];
  private _lastNotifiedPct: number | null;
  private _lastNotifiedPeriod: string | null;

  constructor(init: IProviderSpendCapEntity) {
    super(init);
    this._metaData = init.metaData;
    this._service = init.service;
    this._provider = init.provider;
    this._connectionId = init.connectionId ?? null;
    this._monthlyCapMicros = init.monthlyCapMicros;
    this._notifyAtPct = normaliseNotifyAtPct(init.notifyAtPct);
    this._lastNotifiedPct = init.lastNotifiedPct ?? null;
    this._lastNotifiedPeriod = init.lastNotifiedPeriod ?? null;
  }

  get metaData(): IProviderSpendCapEntity['metaData'] {
    return this._metaData;
  }

  set metaData(value: IProviderSpendCapEntity['metaData']) {
    this.setProperty('metaData', value);
  }

  get service(): string {
    return this._service;
  }

  get provider(): string {
    return this._provider;
  }

  get connectionId(): string | null {
    return this._connectionId;
  }

  get monthlyCapMicros(): bigint {
    return this._monthlyCapMicros;
  }

  set monthlyCapMicros(value: bigint) {
    this.setProperty('monthlyCapMicros', value);
  }

  get notifyAtPct(): number[] {
    return this._notifyAtPct;
  }

  set notifyAtPct(value: number[]) {
    this.setProperty('notifyAtPct', normaliseNotifyAtPct(value));
  }

  get lastNotifiedPct(): number | null {
    return this._lastNotifiedPct;
  }

  get lastNotifiedPeriod(): string | null {
    return this._lastNotifiedPeriod;
  }

  public override validate(): void {
    super.validate();
    if (!this._service) throw new BusinessException('A spend cap needs a service');
    if (!this._provider) throw new BusinessException('A spend cap needs a provider');
    if (typeof this._monthlyCapMicros !== 'bigint' || this._monthlyCapMicros <= 0n) {
      throw new BusinessException('monthlyCapMicros must be a positive integer of micros');
    }
    for (const pct of this._notifyAtPct) {
      if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw new BusinessException('notifyAtPct holds whole percents from 1 to 100');
    }
  }
}
