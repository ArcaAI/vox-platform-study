import { SecretsService } from '@arcaai/applications';
import { CanActivate, ExecutionContext, Inject, Injectable, Logger, Optional, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';

/**
 * TASK-1188 G1 (P1-OD-3) — the vault-kv secret Alertmanager authenticates with (`bearer_token_file` /
 * `authorization.credentials_file` in its webhook config). A DEDICATED credential: the shared
 * `INTERNAL_ACCESS_TOKEN` and the per-service tokens are never accepted here, so a leaked service token
 * cannot write into the platform-admin inbox, and this one cannot reach any other internal route.
 */
export const ALERTMANAGER_WEBHOOK_SECRET = 'alertmanager-webhook';

const BEARER = /^Bearer\s+(.+)$/i;

/**
 * `Authorization: Bearer <alertmanager-webhook>`, compared in constant time. Fail-closed: no header, a
 * non-Bearer scheme, no SecretsService, an unset secret or a mismatch are all 401.
 */
@Injectable()
export class AlertmanagerWebhookTokenGuard implements CanActivate {
  private readonly logger = new Logger(AlertmanagerWebhookTokenGuard.name);

  constructor(@Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const header = request.headers['authorization'];
    const value = Array.isArray(header) ? header[0] : header;
    const provided = value?.match(BEARER)?.[1]?.trim();
    if (!provided) {
      throw new UnauthorizedException('The Alertmanager webhook requires an Authorization: Bearer token');
    }

    if (!this.secretsService) {
      this.logger.error('SecretsService unavailable — rejecting the Alertmanager webhook (fail-closed)');
      throw new UnauthorizedException('Alertmanager webhook authentication is not configured');
    }
    const expected = await this.secretsService.getSecretOptional(ALERTMANAGER_WEBHOOK_SECRET);
    if (!expected) {
      this.logger.error(`Secret '${ALERTMANAGER_WEBHOOK_SECRET}' is not configured — rejecting the Alertmanager webhook (fail-closed)`);
      throw new UnauthorizedException('Alertmanager webhook authentication is not configured');
    }
    if (!safeEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid Alertmanager webhook token');
    }
    return true;
  }
}

/** Constant-time comparison that short-circuits safely on length mismatch. */
function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
