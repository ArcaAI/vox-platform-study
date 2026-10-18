/**
 * `POST internal/stt/segments` — tenant attribution of the STT segment outbox.
 *
 * The STT worker presents ONE platform API key whose row is bound to a single tenant, so the
 * request's CLS tenant starts as that key's tenant, not the tenant the batch belongs to. The
 * route therefore requires `X-Internal-Tenant-Id`, requires it to equal the body `tenantId`, and
 * honours it only for the platform internal credential. Once honoured, the REQUEST's own CLS
 * context carries the pinned tenant, so the "Request completed" / "Request failed" lines and any
 * audit read after the handler attribute the write to the tenant it was made for — before this,
 * every segment write of every tenant was logged under the key's tenant.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttInternalController } from '../stt-internal.controller';

const KEY_TENANT = '50000000-0000-0000-0000-000000000000';
const TENANT = '50000000-0000-0000-0000-000000000001';
const GATEWAY_KEY = 'gateway-key';

/** A CLS fake with real context semantics: `run` opens a child store, `set`/`get` hit the active one. */
function makeCls(initial: Record<string, unknown>) {
  const root: Record<string, unknown> = { ...initial };
  let active = root;
  return {
    root,
    get: vi.fn((key: string) => active[key]),
    set: vi.fn((key: string, value: unknown) => {
      active[key] = value;
    }),
    run: vi.fn(async (fn: () => unknown) => {
      const parent = active;
      active = { ...parent };
      try {
        return await fn();
      } finally {
        active = parent;
      }
    }),
  };
}

const batch = (tenantId = TENANT) => ({
  tenantId,
  consultationId: '01a14d1c-8eb8-7265-8920-91ab4f78319a',
  sttSessionId: 'stt-1',
  segments: [{ utteranceIndex: 0, text: 'x', startMs: 0, endMs: 900 }],
});

describe('SttInternalController.ingestSegments — tenant attribution', () => {
  let cls: ReturnType<typeof makeCls>;
  let transcriptRecord: { ingestSegments: ReturnType<typeof vi.fn> };
  let secrets: { getSecretOptional: ReturnType<typeof vi.fn> };
  let controller: SttInternalController;
  let seenTenant: unknown;

  const request = (internalKey: string | null = GATEWAY_KEY) =>
    ({ apiKey: { id: 'k' }, headers: internalKey ? { 'x-internal-service-key': internalKey } : {} }) as any;

  beforeEach(() => {
    cls = makeCls({ tenantId: KEY_TENANT });
    seenTenant = undefined;
    transcriptRecord = {
      ingestSegments: vi.fn(async () => {
        seenTenant = cls.get('tenantId');
        return { accepted: 1, duplicates: 0, lastSegmentSeq: 1 };
      }),
    };
    secrets = { getSecretOptional: vi.fn(async () => GATEWAY_KEY) };
    controller = new SttInternalController(
      {} as any,
      undefined,
      cls as any,
      secrets as any,
      undefined,
      undefined,
      transcriptRecord as any,
    );
  });

  it('runs the ingest under the pinned tenant AND attributes the request itself to it', async () => {
    await expect(controller.ingestSegments(request(), batch() as any, TENANT)).resolves.toMatchObject({ accepted: 1 });
    expect(seenTenant).toBe(TENANT);
    // The request context (read by the completion log after the handler) names the batch tenant,
    // not the credential's tenant.
    expect(cls.root.tenantId).toBe(TENANT);
  });

  it('a missing X-Internal-Tenant-Id is 400 and nothing is written or re-attributed', async () => {
    await expect(controller.ingestSegments(request(), batch() as any, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.ingestSegments(request(), batch() as any, '  ')).rejects.toBeInstanceOf(BadRequestException);
    expect(transcriptRecord.ingestSegments).not.toHaveBeenCalled();
    expect(cls.root.tenantId).toBe(KEY_TENANT);
  });

  it('a header naming another tenant than the body is 400 (fail closed) before any write', async () => {
    await expect(controller.ingestSegments(request(), batch(KEY_TENANT) as any, TENANT)).rejects.toBeInstanceOf(BadRequestException);
    expect(transcriptRecord.ingestSegments).not.toHaveBeenCalled();
    expect(cls.root.tenantId).toBe(KEY_TENANT);
  });

  it('a caller without the platform internal credential is 403 and is NOT re-attributed', async () => {
    await expect(controller.ingestSegments(request('wrong'), batch() as any, TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.ingestSegments(request(null), batch() as any, TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    expect(transcriptRecord.ingestSegments).not.toHaveBeenCalled();
    expect(cls.root.tenantId).toBe(KEY_TENANT);
  });

  it('fails closed (403) when the platform secret is unresolvable', async () => {
    secrets.getSecretOptional.mockResolvedValue(undefined);
    await expect(controller.ingestSegments(request(), batch() as any, TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    expect(transcriptRecord.ingestSegments).not.toHaveBeenCalled();
  });

  it('a JWT (non-API-key) caller is 401', async () => {
    await expect(controller.ingestSegments({ headers: {} } as any, batch() as any, TENANT)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
