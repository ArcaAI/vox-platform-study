import { ProviderSpendCapEntity, ResourceStatusType } from '@arcaai/domains';
import type { ProviderSpendCapResponse } from './dto';
import type { CapSpend } from './provider-spend-meter';

export class ProviderSpendCapDtoMapper {
  /** `spend` absent (a disabled or just-written cap): no spend figures, not reached. */
  static toResponse(entity: ProviderSpendCapEntity, period: string, spend?: CapSpend): ProviderSpendCapResponse {
    const live = entity.resourceStatus === ResourceStatusType.ENABLED && !!spend;
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      service: entity.service,
      provider: entity.provider,
      connectionId: entity.connectionId ?? null,
      monthlyCapMicros: Number(entity.monthlyCapMicros),
      notifyAtPct: [...entity.notifyAtPct],
      resourceStatus: entity.resourceStatus,
      period,
      spentMicros: live ? Number(spend!.spentMicros) : null,
      spentPct: live ? spend!.pct : null,
      reached: live ? spend!.reached : false,
      lastNotifiedPct: entity.lastNotifiedPct ?? null,
      lastNotifiedPeriod: entity.lastNotifiedPeriod ?? null,
      version: entity.version,
      createdAt: toIso(entity.createdAt),
      updatedAt: toIso(entity.updatedAt),
    };
  }
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
