import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { CoreUnitOfWorkService } from '../../common/unitsOfWork/core';
import { AiCapability, AiUsageUnit } from '../../enums';

/**
 * TASK-1188 C-4 — the month-to-date PLATFORM-FUNDED usage behind a tenant's provider spend caps, in
 * ONE bounded SQL round trip.
 *
 * Spend = this month's daily rollups (days BEFORE today) + today's raw ledger. The daily rollup for
 * today is deliberately not read: the drainer already increments it, so reading both would count
 * today twice. A connection-scoped cap reads the ledger for the whole month, because the rollup tuple
 * carries no `connectionId`.
 *
 * Platform-funded only:
 *  - every part excludes `deployment = BYOK`, which removes the tenant's own vendor spend
 *    (`BYOK_NOTIONAL`) AND the BYO platform overhead rows (`INTERNAL` CPU / bytes on a BYOK call, the
 *    OVERHEAD invoice line), both excluded from a cap by contract;
 *  - the ledger parts also require `costBasis = INTERNAL` (a non-BYOK row on BYOK_NOTIONAL is a
 *    mis-attributed call, never platform spend).
 *
 * Quantities only: pricing (SELL side) and the billable-unit filter are the caller's, so this
 * returns the `operation` and `unit` dimensions. Every value is a bound parameter.
 */

export interface ProviderSpendKey {
  capability: AiCapability;
  provider: string;
}

export interface ProviderSpendQuery {
  tenantId: string;
  /** First instant of the UTC month. */
  monthStart: Date;
  /** First instant of the UTC day (today). */
  dayStart: Date;
  /** Exclusive upper bound of today's ledger read (now). */
  until: Date;
  /** Provider-wide caps: (capability, provider). */
  providers: readonly ProviderSpendKey[];
  /** Connection-scoped caps: SYSTEM connection ids. */
  connectionIds: readonly string[];
}

export interface ProviderSpendRow {
  /** `rollup` = month before today, every connection; `today` = today's ledger; `month-connection` = month before today, by connection. */
  source: 'rollup' | 'today' | 'month-connection';
  capability: AiCapability;
  provider: string;
  connectionId: string | null;
  operation: string;
  unit: AiUsageUnit;
  /** Decimal quantity, as text (no float rounding). */
  quantity: string;
}

@Injectable()
export class ProviderSpendReadRepository {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {}

  private get client(): { $queryRaw: (query: unknown) => Promise<unknown> } {
    return this.unitOfWorkService.getDatabaseService() as unknown as { $queryRaw: (query: unknown) => Promise<unknown> };
  }

  async monthToDate(query: ProviderSpendQuery): Promise<ProviderSpendRow[]> {
    const parts = providerSpendParts(query);
    if (parts.length === 0) return [];
    const rows = (await this.client.$queryRaw(Prisma.join(parts, ' UNION ALL '))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      source: row.source as ProviderSpendRow['source'],
      capability: row.capability as AiCapability,
      provider: String(row.provider),
      connectionId: row.connectionId === null || row.connectionId === undefined ? null : String(row.connectionId),
      operation: String(row.operation ?? ''),
      unit: row.unit as AiUsageUnit,
      quantity: row.quantity === null || row.quantity === undefined ? '0' : String(row.quantity),
    }));
  }
}

/** The SQL parts, exported for the unit test (which asserts the exclusions without a database). */
export function providerSpendParts(query: ProviderSpendQuery): Prisma.Sql[] {
  const { tenantId, monthStart, dayStart, until, providers, connectionIds } = query;
  const pairs = providers.length > 0 ? Prisma.join(providers.map((key) => Prisma.sql`(${key.capability}, ${key.provider})`)) : null;
  const ids = connectionIds.length > 0 ? Prisma.join(connectionIds.map((id) => Prisma.sql`${id}`)) : null;
  const platformOnly = Prisma.sql`"deployment" <> CAST('BYOK' AS "core"."AiDeploymentKind")`;
  const internalOnly = Prisma.sql`"costBasis" = CAST('INTERNAL' AS "core"."AiCostBasis")`;
  const parts: Prisma.Sql[] = [];

  if (pairs) {
    parts.push(Prisma.sql`
      SELECT 'rollup' AS "source", "capability"::text AS "capability", "provider", NULL::text AS "connectionId",
             "operation", "unit"::text AS "unit", SUM("quantitySum")::text AS "quantity"
      FROM "core"."AiUsageRollupDaily"
      WHERE "tenantId" = ${tenantId}
        AND "bucketStart" >= ${monthStart}
        AND "bucketStart" < ${dayStart}
        AND ${platformOnly}
        AND ("capability"::text, "provider") IN (${pairs})
      GROUP BY 2, 3, 4, 5, 6`);
  }

  if (pairs || ids) {
    const scope =
      pairs && ids
        ? Prisma.sql`(("capability"::text, "provider") IN (${pairs}) OR "connectionId" IN (${ids}))`
        : pairs
          ? Prisma.sql`("capability"::text, "provider") IN (${pairs})`
          : Prisma.sql`"connectionId" IN (${ids!})`;
    parts.push(Prisma.sql`
      SELECT 'today' AS "source", "capability"::text AS "capability", "provider", "connectionId",
             "operation", "unit"::text AS "unit", SUM("quantity")::text AS "quantity"
      FROM "core"."AiUsageEvent"
      WHERE "tenantId" = ${tenantId}
        AND "occurredAt" >= ${dayStart}
        AND "occurredAt" < ${until}
        AND ${platformOnly}
        AND ${internalOnly}
        AND ${scope}
      GROUP BY 2, 3, 4, 5, 6`);
  }

  if (ids) {
    parts.push(Prisma.sql`
      SELECT 'month-connection' AS "source", "capability"::text AS "capability", "provider", "connectionId",
             "operation", "unit"::text AS "unit", SUM("quantity")::text AS "quantity"
      FROM "core"."AiUsageEvent"
      WHERE "tenantId" = ${tenantId}
        AND "occurredAt" >= ${monthStart}
        AND "occurredAt" < ${dayStart}
        AND ${platformOnly}
        AND ${internalOnly}
        AND "connectionId" IN (${ids})
      GROUP BY 2, 3, 4, 5, 6`);
  }

  return parts;
}
