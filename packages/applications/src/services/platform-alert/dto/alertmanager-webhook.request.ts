import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Min, ValidateNested } from 'class-validator';

/**
 * TASK-1188 G1 — one alert of an Alertmanager v4 webhook payload
 * (https://prometheus.io/docs/alerting/latest/configuration/#webhook_config).
 *
 * Every field Alertmanager sends is declared: the global pipe runs `forbidNonWhitelisted`, so an
 * undeclared field would turn a real delivery into a 400. `labels` / `annotations` are free-form maps;
 * the service reads only the few keys it forwards.
 */
export class AlertmanagerAlert {
  @ApiProperty({ enum: ['firing', 'resolved'] })
  @IsIn(['firing', 'resolved'])
  status!: string;

  @ApiProperty({ description: 'Alert labels (free-form string map)', type: 'object', additionalProperties: { type: 'string' } })
  @IsObject()
  labels!: Record<string, string>;

  @ApiPropertyOptional({ description: 'Alert annotations (free-form string map)', type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  annotations?: Record<string, string>;

  @ApiProperty({ description: 'RFC 3339 start of this firing episode; stable across repeats' })
  @IsString()
  startsAt!: string;

  @ApiPropertyOptional({ description: 'RFC 3339 end; the zero time while firing' })
  @IsOptional()
  @IsString()
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  generatorURL?: string;

  @ApiPropertyOptional({ description: 'Alertmanager fingerprint of the label set (the grouping key)' })
  @IsOptional()
  @IsString()
  fingerprint?: string;
}

/** TASK-1188 G1 — the Alertmanager v4 webhook body (`POST /internal/alerts/alertmanager`). */
export class AlertmanagerWebhookRequest {
  @ApiPropertyOptional({ example: '4' })
  @IsOptional()
  @IsString()
  version?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  groupKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  truncatedAlerts?: number;

  @ApiPropertyOptional({ enum: ['firing', 'resolved'] })
  @IsOptional()
  @IsIn(['firing', 'resolved'])
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  receiver?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  groupLabels?: Record<string, string>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  commonLabels?: Record<string, string>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @IsOptional()
  @IsObject()
  commonAnnotations?: Record<string, string>;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  externalURL?: string;

  @ApiProperty({ type: [AlertmanagerAlert] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AlertmanagerAlert)
  alerts!: AlertmanagerAlert[];
}
