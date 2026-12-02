import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { CoreUnitOfWorkService } from '../../common/unitsOfWork/core';

/**
 * TASK-1188 G3 / H6 — two bounded reads over the per-call `AiInferenceAttempt` record (P3-OD-6:
 * latency and errors come from the attempt rows, already per call and indexed `(tenantId,
 * startedAt)`; no Loki query, and tenant is never a Prometheus label, OD-14).
 *
 *  - `latencyByProvider`: attempts, errors and p50/p95 of total and first-token latency per
 *    (tenant, provider) over a window, ONE grouped query. With a tenant it is that tenant's usage
 *    view; without one it is the platform admin's per-tenant table (offset-paginated).
 *  - `listByoActivity`: one tenant's TENANT-FUNDED attempts (its own key or its own endpoint) with
 *    the guardrail inbound/outbound verdicts and evaluation ids of the same request, joined in the
 *    same statement (a LATERAL read on `GuardrailEvaluation_requestId_idx`), keyset-paginated.
 *
 * Raw SQL bypasses the tenant-scope extension, so the tenant predicate is EXPLICIT: omitting it on
 * `latencyByProvider` is the deliberate cross-tenant read the service gates to a platform admin;
 * `listByoActivity` always takes one. Every value is a bound parameter, never interpolated.
 */

/** One (tenant, provider) group. Latencies are milliseconds; `null` when no attempt reported one. */
export interface InferenceProviderLatencyRow {
  tenantId: string;
  provider: string;
  attempts: number;
  errors: number;
  p50TotalMs: number | null;
  p95TotalMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
}

/** One guardrail evaluation of the attempt's request. Ids and enums only — never content. */
export interface ByoActivityVerdictRow {
  id: string;
  direction: string;
  decision: string;
  at: Date;
}

/** One tenant-funded attempt and the verdicts of its request. Ids, tokens and numbers only (the attempt PHI rule). */
export interface ByoActivityRow {
  id: string;
  requestId: string;
  startedAt: Date;
  service: string;
  operation: string;
  provider: string;
  connectionId: string | null;
  model: string | null;
  agentSlug: string | null;
  deployment: string | null;
  locality: string | null;
  status: string;
  errorClass: string | null;
  totalMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  requestBytes: number | null;
  responseBytes: number | null;
  cpuSeconds: number | null;
  verdicts: ByoActivityVerdictRow[];
}

export interface InferenceQualityWindow {
  /** Omitted ⇒ every tenant (latency only; the service gates it to a platform admin). */
  tenantId?: string;
  from: Date;
  to: Date;
}

export interface ByoActivityKeyset {
  startedAt: Date;
  id: string;
}

/** The statuses that count as a failure — the activity plane's own set. */
const FAILURE_STATUSES = Prisma.sql`('error', 'timeout')`;

type Raw = Record<string, unknown>;
const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

@Injectable()
export class InferenceQualityReadRepository {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {}

  // The extended client (or in-flight tx) — carries `$queryRaw`.
  private get client(): { $queryRaw: (query: unknown) => Promise<unknown> } {
    return this.unitOfWorkService.getDatabaseService() as unknown as { $queryRaw: (query: unknown) => Promise<unknown> };
  }

  /**
   * Per (tenant, provider) over `[from, to)`: busiest first, at most `limit + 1` rows from `offset`
   * (the extra row tells the caller there is a next page). `percentile_cont` skips NULLs, so an
   * attempt that never reached a first token does not drag the TTFT percentiles to zero.
   */
  async latencyByProvider(window: InferenceQualityWindow, page: { limit: number; offset: number }): Promise<InferenceProviderLatencyRow[]> {
    const tenant = window.tenantId ? Prisma.sql`AND "tenantId" = ${window.tenantId}` : Prisma.empty;
    const rows = (await this.client.$queryRaw(Prisma.sql`
      SELECT "tenantId", "provider",
             COUNT(*)::int AS "attempts",
             COUNT(*) FILTER (WHERE "status" IN ${FAILURE_STATUSES})::int AS "errors",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY "totalMs")::float8 AS "p50TotalMs",
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalMs")::float8 AS "p95TotalMs",
             percentile_cont(0.5) WITHIN GROUP (ORDER BY "ttftMs")::float8 AS "p50TtftMs",
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "ttftMs")::float8 AS "p95TtftMs"
      FROM "core"."AiInferenceAttempt"
      WHERE "startedAt" >= ${window.from} AND "startedAt" < ${window.to} ${tenant}
      GROUP BY "tenantId", "provider"
      ORDER BY "attempts" DESC, "tenantId", "provider"
      LIMIT ${page.limit + 1} OFFSET ${page.offset}
    `)) as Raw[];

    return rows.map((row) => ({
      tenantId: String(row.tenantId),
      provider: String(row.provider),
      attempts: num(row.attempts),
      errors: num(row.errors),
      p50TotalMs: numOrNull(row.p50TotalMs),
      p95TotalMs: numOrNull(row.p95TotalMs),
      p50TtftMs: numOrNull(row.p50TtftMs),
      p95TtftMs: numOrNull(row.p95TtftMs),
    }));
  }

  /**
   * One tenant's tenant-funded attempts over `[from, to)`, newest first, at most `limit + 1` rows
   * after `cursor`. "Tenant-funded" is `fundingTier = 'tenant'` (a tenant credential or endpoint
   * served it) or `deployment = BYOK`. The verdicts are every `GuardrailEvaluation` of the same
   * tenant and request id, oldest first — one per direction normally, more when a request was
   * re-screened.
   *
   * `at` is rendered as a UTC ISO string IN SQL: the column is a zone-less `timestamp` holding UTC,
   * and `JSON_BUILD_OBJECT` would emit it without a zone, which `new Date()` reads as LOCAL time
   * (caught by the live-SQL test, off by the host's offset).
   */
  async listByoActivity(
    window: Required<InferenceQualityWindow>,
    page: { limit: number; cursor: ByoActivityKeyset | null },
  ): Promise<ByoActivityRow[]> {
    const keyset = page.cursor ? Prisma.sql`AND (a."startedAt", a."id") < (${page.cursor.startedAt}, ${page.cursor.id})` : Prisma.empty;
    const rows = (await this.client.$queryRaw(Prisma.sql`
      SELECT a."id", a."requestId", a."startedAt", a."service", a."operation", a."provider", a."connectionId", a."model",
             a."agentSlug", a."deployment"::text AS "deployment", a."locality", a."status", a."errorClass", a."totalMs",
             a."ttftMs", a."inputTokens", a."outputTokens", a."requestBytes", a."responseBytes", a."cpuSeconds",
             v."verdicts"
      FROM "core"."AiInferenceAttempt" a
      LEFT JOIN LATERAL (
        SELECT COALESCE(
                 JSON_AGG(JSON_BUILD_OBJECT('id', g."id", 'direction', g."direction"::text, 'decision', g."decision"::text,
                                            'at', to_char(g."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                          ORDER BY g."at"),
                 '[]'::json) AS "verdicts"
        FROM "core"."GuardrailEvaluation" g
        WHERE g."tenantId" = a."tenantId" AND g."requestId" = a."requestId"
      ) v ON TRUE
      WHERE a."tenantId" = ${window.tenantId}
        AND a."startedAt" >= ${window.from} AND a."startedAt" < ${window.to}
        AND (a."fundingTier" = 'tenant' OR a."deployment" = CAST('BYOK' AS "core"."AiDeploymentKind"))
        ${keyset}
      ORDER BY a."startedAt" DESC, a."id" DESC
      LIMIT ${page.limit + 1}
    `)) as Raw[];

    return rows.map((row) => ({
      id: String(row.id),
      requestId: String(row.requestId),
      startedAt: row.startedAt as Date,
      service: String(row.service),
      operation: String(row.operation),
      provider: String(row.provider),
      connectionId: strOrNull(row.connectionId),
      model: strOrNull(row.model),
      agentSlug: strOrNull(row.agentSlug),
      deployment: strOrNull(row.deployment),
      locality: strOrNull(row.locality),
      status: String(row.status),
      errorClass: strOrNull(row.errorClass),
      totalMs: numOrNull(row.totalMs),
      ttftMs: numOrNull(row.ttftMs),
      inputTokens: numOrNull(row.inputTokens),
      outputTokens: numOrNull(row.outputTokens),
      requestBytes: numOrNull(row.requestBytes),
      responseBytes: numOrNull(row.responseBytes),
      cpuSeconds: numOrNull(row.cpuSeconds),
      verdicts: (Array.isArray(row.verdicts) ? (row.verdicts as Raw[]) : []).map((verdict) => ({
        id: String(verdict.id),
        direction: String(verdict.direction),
        decision: String(verdict.decision),
        at: verdict.at instanceof Date ? verdict.at : new Date(String(verdict.at)),
      })),
    }));
  }
}
