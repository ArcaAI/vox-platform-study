import type { AlertmanagerWebhookRequest, PlatformAlertIngestResponse } from './dto';

export interface IPlatformAlertService {
  /**
   * TASK-1188 G1 (P1-OD-4) — one Alertmanager delivery: `page` / `ticket` alerts become (or resolve) one
   * PLATFORM_ALERT inbox item per platform admin; `info` and unknown severities create nothing.
   */
  ingestAlertmanager(payload: AlertmanagerWebhookRequest): Promise<PlatformAlertIngestResponse>;
}

export const IPlatformAlertService = Symbol('IPlatformAlertService');
