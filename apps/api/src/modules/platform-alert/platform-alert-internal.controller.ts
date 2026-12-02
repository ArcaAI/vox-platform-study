import { AlertmanagerWebhookRequest, IPlatformAlertService, PlatformAlertIngestResponse } from '@arcaai/applications';
import { Body, Controller, HttpCode, HttpStatus, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Public } from '../../decorators';
import { InternalTenantLockGuard } from '../../guards/internal-tenant-lock.guard';
import { AlertmanagerWebhookTokenGuard } from './alertmanager-webhook-token.guard';

/**
 * `POST /internal/alerts/alertmanager` — TASK-1188 G1 (P1-OD-3, P1-OD-4). Alertmanager's webhook
 * receiver for `page` and `ticket` alerts: each becomes (or resolves) one inbox item per platform admin.
 *
 * `@Public()` only exempts it from the user-JWT/permission chain; it is authenticated by
 * `AlertmanagerWebhookTokenGuard` (a dedicated vault-kv bearer token) and then checks the restore lock.
 * Tenant-less by declaration: an alert concerns the platform, not a tenant, so no `X-Tenant-Id` is read
 * and the writes land in the SYSTEM tier. Excluded from the published API document — an operator
 * integration contract, not a client surface.
 */
@ApiExcludeController()
@ApiTags('internal-alerts')
@Public()
@UseGuards(AlertmanagerWebhookTokenGuard, InternalTenantLockGuard)
@Controller('internal/alerts')
export class PlatformAlertInternalController {
  constructor(@Inject(IPlatformAlertService) private readonly platformAlerts: IPlatformAlertService) {}

  @Post('alertmanager')
  @HttpCode(HttpStatus.OK)
  async alertmanager(@Body() body: AlertmanagerWebhookRequest): Promise<PlatformAlertIngestResponse> {
    return this.platformAlerts.ingestAlertmanager(body);
  }
}
