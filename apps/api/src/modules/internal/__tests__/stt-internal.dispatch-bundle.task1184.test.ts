/**
 * TASK-1184 W5 — `GET /internal/stt/jobs/:id/dispatch`, the Temporal worker's claim-check pull.
 *
 * The bundle carries a storage credential and biometric voice profiles, so the route is stricter
 * than the other job callbacks: the platform internal credential AND an `X-Internal-Tenant-Id`
 * are both required, and the read runs pinned to that tenant (another tenant's job is not found).
 */
import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttInternalController } from '../stt-internal.controller';

const GATEWAY_KEY = 'internal-gateway-secret';
const TENANT = '50000000-0000-0000-0000-000000000001';

const requestWith = (internalKey?: string) =>
  ({ apiKey: { id: 'key-1' }, headers: internalKey ? { 'x-internal-service-key': internalKey } : {} }) as never;

describe('SttInternalController.getJobDispatch', () => {
  let realtime: { getDispatchBundle: ReturnType<typeof vi.fn> };
  let cls: { run: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };
  let controller: SttInternalController;

  beforeEach(() => {
    realtime = { getDispatchBundle: vi.fn().mockResolvedValue({ audio_uri: 's3://a/b.wav' }) };
    cls = { run: vi.fn((fn: () => unknown) => fn()), set: vi.fn() };
    const secrets = { getSecretOptional: vi.fn().mockResolvedValue(GATEWAY_KEY) };
    controller = new SttInternalController({} as never, undefined, cls as never, secrets as never, undefined, undefined, undefined, realtime as never);
  });

  it('returns the bundle read pinned to the forwarded tenant', async () => {
    await expect(controller.getJobDispatch(requestWith(GATEWAY_KEY), 'job-1', TENANT)).resolves.toEqual({ audio_uri: 's3://a/b.wav' });
    expect(cls.set).toHaveBeenCalledWith('tenantId', TENANT);
    expect(realtime.getDispatchBundle).toHaveBeenCalledWith('job-1');
  });

  it('requires an API key', async () => {
    await expect(controller.getJobDispatch({} as never, 'job-1', TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('requires X-Internal-Tenant-Id (no unpinned read of a credential-bearing bundle)', async () => {
    await expect(controller.getJobDispatch(requestWith(GATEWAY_KEY), 'job-1', undefined)).rejects.toBeInstanceOf(BadRequestException);
    expect(realtime.getDispatchBundle).not.toHaveBeenCalled();
  });

  it('refuses a caller without the platform internal credential', async () => {
    await expect(controller.getJobDispatch(requestWith('wrong-key'), 'job-1', TENANT)).rejects.toThrow();
    expect(realtime.getDispatchBundle).not.toHaveBeenCalled();
  });

  it('answers 503 when the realtime service is not wired', async () => {
    const unwired = new SttInternalController({} as never, undefined, cls as never);
    await expect(unwired.getJobDispatch(requestWith(GATEWAY_KEY), 'job-1', TENANT)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
