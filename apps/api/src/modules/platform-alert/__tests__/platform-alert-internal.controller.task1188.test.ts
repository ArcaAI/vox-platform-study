/**
 * TASK-1188 G1 (P1-OD-3) — `POST /internal/alerts/alertmanager`.
 *
 * Authenticated by a DEDICATED bearer token, the vault-kv secret `alertmanager-webhook`, compared in
 * constant time. A missing or wrong token is 401, and so is the shared `INTERNAL_ACCESS_TOKEN` (in the
 * Authorization header or as `X-Service-Token`): the route accepts nothing else. It is `@Public()` only to
 * leave the user-JWT chain, and checks the restore lock after authenticating (TASK-1043).
 *
 * @vitest-environment node
 */
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { SKIP_AUTH_KEY } from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';
import { InternalTenantLockGuard } from '../../../guards/internal-tenant-lock.guard';
import { AlertmanagerWebhookTokenGuard, ALERTMANAGER_WEBHOOK_SECRET } from '../alertmanager-webhook-token.guard';
import { PlatformAlertInternalController } from '../platform-alert-internal.controller';

const WEBHOOK_TOKEN = 'alertmanager-dedicated-token';
const SHARED_TOKEN = 'shared-internal-token';

function guardWith(secrets: Record<string, string | undefined>) {
  const secretsService = { getSecretOptional: vi.fn(async (name: string) => secrets[name]) };
  return { guard: new AlertmanagerWebhookTokenGuard(secretsService as never), secretsService };
}

function ctx(headers: Record<string, string | string[] | undefined>): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ headers }) }) } as unknown as ExecutionContext;
}

const configured = { [ALERTMANAGER_WEBHOOK_SECRET]: WEBHOOK_TOKEN, INTERNAL_ACCESS_TOKEN: SHARED_TOKEN };

describe('AlertmanagerWebhookTokenGuard', () => {
  it('reads the vault-kv secret `alertmanager-webhook`', async () => {
    expect(ALERTMANAGER_WEBHOOK_SECRET).toBe('alertmanager-webhook');
    const { guard, secretsService } = guardWith(configured);
    await guard.canActivate(ctx({ authorization: `Bearer ${WEBHOOK_TOKEN}` }));
    expect(secretsService.getSecretOptional.mock.calls.map((c) => c[0])).toEqual(['alertmanager-webhook']);
  });

  it('accepts the dedicated bearer token', async () => {
    const { guard } = guardWith(configured);
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${WEBHOOK_TOKEN}` }))).resolves.toBe(true);
  });

  it('401: no Authorization header', async () => {
    const { guard } = guardWith(configured);
    await expect(guard.canActivate(ctx({}))).rejects.toThrow(UnauthorizedException);
  });

  it('401: a non-Bearer scheme', async () => {
    const { guard } = guardWith(configured);
    await expect(guard.canActivate(ctx({ authorization: `Basic ${WEBHOOK_TOKEN}` }))).rejects.toThrow(UnauthorizedException);
  });

  it('401: a wrong token (including a prefix of the right one)', async () => {
    const { guard } = guardWith(configured);
    await expect(guard.canActivate(ctx({ authorization: 'Bearer nope' }))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${WEBHOOK_TOKEN.slice(0, 8)}` }))).rejects.toThrow(UnauthorizedException);
  });

  it('401: INTERNAL_ACCESS_TOKEN is NOT accepted, as a bearer or as X-Service-Token', async () => {
    const { guard } = guardWith(configured);
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${SHARED_TOKEN}` }))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx({ 'x-service-token': SHARED_TOKEN }))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(ctx({ 'x-service-token': WEBHOOK_TOKEN }))).rejects.toThrow(UnauthorizedException);
  });

  it('401 (fail closed): the secret is not configured — even INTERNAL_ACCESS_TOKEN does not stand in', async () => {
    const { guard } = guardWith({ INTERNAL_ACCESS_TOKEN: SHARED_TOKEN });
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${SHARED_TOKEN}` }))).rejects.toThrow(UnauthorizedException);
  });

  it('401 (fail closed): no SecretsService', async () => {
    const guard = new AlertmanagerWebhookTokenGuard(undefined);
    await expect(guard.canActivate(ctx({ authorization: `Bearer ${WEBHOOK_TOKEN}` }))).rejects.toThrow(UnauthorizedException);
  });
});

describe('PlatformAlertInternalController', () => {
  it('is POST internal/alerts/alertmanager', () => {
    expect(Reflect.getMetadata(PATH_METADATA, PlatformAlertInternalController)).toBe('internal/alerts');
    expect(Reflect.getMetadata(PATH_METADATA, PlatformAlertInternalController.prototype.alertmanager)).toBe('alertmanager');
    expect(Reflect.getMetadata(METHOD_METADATA, PlatformAlertInternalController.prototype.alertmanager)).toBe(RequestMethod.POST);
  });

  it('leaves the user-JWT chain (@Public) and authenticates with the token guard, then the restore lock', () => {
    expect(Reflect.getMetadata(SKIP_AUTH_KEY, PlatformAlertInternalController)).toBe(true);
    expect(Reflect.getMetadata('__guards__', PlatformAlertInternalController)).toEqual([AlertmanagerWebhookTokenGuard, InternalTenantLockGuard]);
  });

  it('hands the payload to the platform-alert service and returns its counts', async () => {
    const service = { ingestAlertmanager: vi.fn(async () => ({ received: 1, created: 2, resolved: 0, ignored: 0 })) };
    const controller = new PlatformAlertInternalController(service as never);
    const body = { alerts: [] } as never;

    await expect(controller.alertmanager(body)).resolves.toEqual({ received: 1, created: 2, resolved: 0, ignored: 0 });
    expect(service.ingestAlertmanager).toHaveBeenCalledWith(body);
  });
});
