import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsISO8601, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/**
 * TASK-1188 G3 — `GET tenants/me/usage-latency`. The window defaults to the last 7 days and may span
 * at most 31 (refused, never clamped, by the service).
 */
export class MyProviderLatencyQuery {
  @ApiPropertyOptional({ description: 'Window start (inclusive), ISO 8601. Defaults to `to` minus 7 days.' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'Window end (exclusive), ISO 8601. Defaults to now. At most 31 days after `from`.' })
  @IsOptional()
  @IsISO8601()
  to?: string;
}

/** TASK-1188 G3 — `GET admin/usage/provider-latency`: the per-tenant table, offset-paginated. */
export class ProviderLatencyQuery extends MyProviderLatencyQuery {
  @ApiPropertyOptional({ description: 'Narrow to one tenant. Omitted: every tenant (super admin only).' })
  @IsOptional()
  @IsString()
  tenantId?: string;

  @ApiPropertyOptional({ type: Number, description: 'Rows per page, 1-100 (default 50).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ type: Number, description: 'Rows to skip, 0-10000 (default 0).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10000)
  offset?: number;
}

/** TASK-1188 H6 — `GET tenants/me/byo-activity`: the tenant's BYO calls with their guardrail verdicts. */
export class MyByoActivityQuery extends MyProviderLatencyQuery {
  @ApiPropertyOptional({ type: Number, description: 'Rows per page, 1-100 (default 25).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page’s `nextCursor`.' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

/** TASK-1188 H6 — `GET admin/usage/byo-activity`: as above for a named tenant (platform admin). */
export class ByoActivityQuery extends MyByoActivityQuery {
  @ApiPropertyOptional({ description: 'Platform-admin only: target tenant. Tenant admins are pinned to their own tenant.' })
  @IsOptional()
  @IsString()
  tenantId?: string;
}
