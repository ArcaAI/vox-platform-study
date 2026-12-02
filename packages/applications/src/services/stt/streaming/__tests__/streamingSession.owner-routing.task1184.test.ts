/**
 * TASK-1184 W8 lane B — the gateway calls the STT worker that holds a session, and places new
 * sessions by power-of-two-choices (plan §1(c)/(d), §4 tests 9 and 10; C-W8-3, C-W8-5).
 *
 * - DELETE / GET / switch go to the owner's pod address with `X-Hope-Owner-Routed: 1`, on the
 *   no-keep-alive agent. A 421 (that worker no longer holds it) re-resolves ONCE; a second 421, an
 *   unknown owner, or a call that never reached the worker goes through the Service, unmarked.
 * - A create goes to the less loaded of two random live workers. A worker-scope 429 tries the
 *   other one; a draining 503 picks again; no addresses → the Service.
 * - `sttStreaming.ownerRouting` false / `sttStreaming.placementMode` `service` → the Service.
 */
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_CAPACITY_EXCEEDED_CODE, SttCapacityExceededException } from '../stt-capacity';
import { STT_OWNER_ROUTED_HEADER, SttEpochStaleException, SttSessionOwnedException } from '../stt-owner-router';
import { StreamingSessionService } from '../streamingSession.service';
import { SttStreamingDrainingException } from '../stt-streaming-unavailable';

/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles stand in for the Nest HttpService and the router */
const SERVICE = 'http://stt.internal:9000';
const POD_A = { workerId: 'stt-a', baseUrl: 'http://10.0.0.1:8861' };
const POD_B = { workerId: 'stt-b', baseUrl: 'http://10.0.0.2:8861' };
const POD_C = { workerId: 'stt-c', baseUrl: 'http://10.0.0.3:8861' };
const POD_Z = { workerId: 'stt-z', baseUrl: 'http://10.0.0.26:8861' };
const DIRECT_AGENT = { direct: true };

const httpError = (status: number, data: unknown = {}) => throwError(() => ({ response: { status, data } }));
const transportError = () => throwError(() => Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:8861'), { code: 'ECONNREFUSED' }));

function routerDouble(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    directHttpAgent: DIRECT_AGENT,
    ownerRoutingOn: vi.fn(() => true),
    placementMode: vi.fn(() => 'p2c'),
    resolveOwner: vi.fn(async () => POD_A),
    resolveWorker: vi.fn(async () => null),
    placementCandidates: vi.fn(async () => [POD_A, POD_B]),
    isEpochStale: vi.fn(async () => false),
    ...overrides,
  };
}

const createRequest = (): any => ({ sessionId: 'sess-1', tenantId: 'tenant-1', sampleRate: 16000, userId: 'user-1' });
const CREATED = { status: 201, data: { session_id: 'sess-1', status: 'active' } };

describe('TASK-1184 W8 — owner routing and P2C placement', () => {
  let httpService: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let router: ReturnType<typeof routerDouble>;

  beforeEach(() => {
    httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
    router = routerDouble();
  });

  // Positional: http, config, ledger, secrets, voiceProfile, entitlements, appSettings, providerCapacity, jobs, router.
  const build = () =>
    new StreamingSessionService(
      httpService as any,
      { config: { STT_URL: SERVICE } } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      router as any,
    );

  const urlOf = (mock: ReturnType<typeof vi.fn>, call = 0) => mock.mock.calls[call]![0] as string;
  const optsOf = (mock: ReturnType<typeof vi.fn>, call: number, argIndex: number) => mock.mock.calls[call]![argIndex] as any;

  describe('per-session calls (test 9)', () => {
    it('DELETE goes to the owner pod, marked owner-routed, on the no-keep-alive agent', async () => {
      httpService.delete.mockReturnValue(of({ status: 204 }));

      await build().removeSession('sess-1', false, 'tenant-1');

      expect(router.resolveOwner).toHaveBeenCalledWith('sess-1');
      expect(urlOf(httpService.delete)).toBe(`${POD_A.baseUrl}/internal/streaming/sessions/sess-1`);
      const opts = optsOf(httpService.delete, 0, 1);
      expect(opts.headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
      expect(opts.httpAgent).toBe(DIRECT_AGENT);
    });

    it('GET and switch go to the owner pod too', async () => {
      httpService.get.mockReturnValue(of({ data: { session_id: 'sess-1', status: 'active' } }));
      httpService.post.mockReturnValue(of({ data: {} }));
      const service = build();

      await service.getSessionStatus('sess-1', 'tenant-1');
      await service.switchProvider('sess-1', 'fallback', 'tenant-1');

      expect(urlOf(httpService.get)).toBe(`${POD_A.baseUrl}/internal/streaming/sessions/sess-1`);
      expect(optsOf(httpService.get, 0, 1).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
      expect(urlOf(httpService.post)).toBe(`${POD_A.baseUrl}/internal/streaming/sessions/sess-1/switch`);
      expect(optsOf(httpService.post, 0, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
    });

    it('a 421 re-resolves the owner once and calls the new one', async () => {
      router.resolveOwner.mockResolvedValueOnce(POD_A).mockResolvedValueOnce(POD_B);
      httpService.delete
        .mockReturnValueOnce(httpError(421, { detail: { code: 'STT_SESSION_NOT_OWNED', ownerWorkerId: 'stt-b' } }))
        .mockReturnValueOnce(of({ status: 204 }));

      await build().removeSession('sess-1');

      expect(router.resolveOwner).toHaveBeenCalledTimes(2);
      expect(urlOf(httpService.delete, 1)).toBe(`${POD_B.baseUrl}/internal/streaming/sessions/sess-1`);
      expect(httpService.delete).toHaveBeenCalledTimes(2);
    });

    it('a second 421 falls back to the Service, unmarked', async () => {
      router.resolveOwner.mockResolvedValueOnce(POD_A).mockResolvedValueOnce(POD_B);
      httpService.delete
        .mockReturnValueOnce(httpError(421))
        .mockReturnValueOnce(httpError(421))
        .mockReturnValueOnce(of({ status: 204 }));

      await build().removeSession('sess-1');

      expect(router.resolveOwner).toHaveBeenCalledTimes(2);
      expect(httpService.delete).toHaveBeenCalledTimes(3);
      expect(urlOf(httpService.delete, 2)).toBe(`${SERVICE}/internal/streaming/sessions/sess-1`);
      expect(optsOf(httpService.delete, 2, 1).headers[STT_OWNER_ROUTED_HEADER]).toBeUndefined();
    });

    it('a direct call that never reached the worker falls back to the Service (decision d)', async () => {
      httpService.delete.mockReturnValueOnce(transportError()).mockReturnValueOnce(of({ status: 204 }));

      await build().removeSession('sess-1');

      expect(httpService.delete).toHaveBeenCalledTimes(2);
      expect(urlOf(httpService.delete, 1)).toBe(`${SERVICE}/internal/streaming/sessions/sess-1`);
      expect(optsOf(httpService.delete, 1, 1).httpAgent).toBeUndefined();
    });

    it("the owner's own answer (404) is the answer: no Service retry", async () => {
      httpService.get.mockReturnValue(httpError(404));

      expect(await build().getSessionStatus('sess-1')).toBeNull();
      expect(httpService.get).toHaveBeenCalledTimes(1);
    });

    it('no known owner: the Service, unmarked', async () => {
      router.resolveOwner.mockResolvedValue(null);
      httpService.delete.mockReturnValue(of({ status: 204 }));

      await build().removeSession('sess-1');

      expect(urlOf(httpService.delete)).toBe(`${SERVICE}/internal/streaming/sessions/sess-1`);
      expect(optsOf(httpService.delete, 0, 1).headers[STT_OWNER_ROUTED_HEADER]).toBeUndefined();
    });

    it('sttStreaming.ownerRouting off: the Service, and Redis is not read', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      httpService.delete.mockReturnValue(of({ status: 204 }));

      await build().removeSession('sess-1');

      expect(router.resolveOwner).not.toHaveBeenCalled();
      expect(urlOf(httpService.delete)).toBe(`${SERVICE}/internal/streaming/sessions/sess-1`);
    });
  });

  describe('session create (test 10)', () => {
    it('a 409 STT_SESSION_OWNED (top level or under detail) is followed by ONE marked POST to the owner; its body is the answer', async () => {
      for (const body of [{ code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' }, { detail: { code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' } }]) {
        httpService.post.mockReset();
        router.resolveWorker.mockResolvedValue(POD_Z);
        httpService.post.mockReturnValueOnce(httpError(409, body)).mockReturnValueOnce(of(CREATED));

        const result = await build().createSession(createRequest());

        expect(router.resolveWorker).toHaveBeenCalledWith('stt-z');
        expect(httpService.post).toHaveBeenCalledTimes(2);
        expect(urlOf(httpService.post, 1)).toBe(`${POD_Z.baseUrl}/internal/streaming/sessions`);
        expect(optsOf(httpService.post, 1, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
        expect(result?.status).toBe('active');
      }
    });

    it('a 409 STT_SESSION_OWNED whose owner has no address is the typed 409: no hop', async () => {
      router.resolveWorker.mockResolvedValue(null);
      httpService.post.mockReturnValue(httpError(409, { code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' }));

      const error = await build()
        .createSession(createRequest())
        .then(
          () => undefined,
          (e) => e,
        );

      expect(error).toBeInstanceOf(SttSessionOwnedException);
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({ code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' });
      expect(httpService.post).toHaveBeenCalledTimes(1);
    });

    it('the owner hop itself failing is the typed 409, and there is never a second hop', async () => {
      router.resolveWorker.mockResolvedValue(POD_Z);
      httpService.post.mockReturnValue(httpError(409, { code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' }));

      await expect(build().createSession(createRequest())).rejects.toBeInstanceOf(SttSessionOwnedException);
      expect(httpService.post).toHaveBeenCalledTimes(2);
    });

    it('the Service fallback carries the owner-routed marker (so a duplicate is refused, not built twice)', async () => {
      router.placementCandidates.mockResolvedValue([]);
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${SERVICE}/internal/streaming/sessions`);
      expect(optsOf(httpService.post, 0, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
    });

    it('a 409 from the marked Service fallback is also followed to the owner', async () => {
      router.placementCandidates.mockResolvedValue([]);
      router.resolveWorker.mockResolvedValue(POD_Z);
      httpService.post.mockReturnValueOnce(httpError(409, { code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' })).mockReturnValueOnce(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post, 0)).toBe(`${SERVICE}/internal/streaming/sessions`);
      expect(urlOf(httpService.post, 1)).toBe(`${POD_Z.baseUrl}/internal/streaming/sessions`);
    });

    it('ownerRouting off, placementMode p2c: the direct pick is still marked (a duplicate must be refused, not built twice)', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${POD_A.baseUrl}/internal/streaming/sessions`);
      expect(optsOf(httpService.post, 0, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
    });

    it('ownerRouting off, placementMode p2c: after a failed pick the Service fallback is marked too', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      httpService.post.mockReturnValueOnce(transportError()).mockReturnValueOnce(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post, 1)).toBe(`${SERVICE}/internal/streaming/sessions`);
      expect(optsOf(httpService.post, 1, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
    });

    it('ownerRouting off: a 409 STT_SESSION_OWNED is the typed 409, with no owner hop', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      httpService.post.mockReturnValue(httpError(409, { code: 'STT_SESSION_OWNED', ownerWorkerId: 'stt-z' }));

      await expect(build().createSession(createRequest())).rejects.toBeInstanceOf(SttSessionOwnedException);

      expect(router.resolveWorker).not.toHaveBeenCalled();
      expect(httpService.post).toHaveBeenCalledTimes(1);
    });

    it('ownerRouting off, placementMode service: exactly pre-W8, a Service create with no marker', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      router.placementMode.mockReturnValue('service');
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${SERVICE}/internal/streaming/sessions`);
      expect(optsOf(httpService.post, 0, 2).headers[STT_OWNER_ROUTED_HEADER]).toBeUndefined();
    });

    it('ownerRouting on, placementMode service: the Service create stays marked', async () => {
      router.placementMode.mockReturnValue('service');
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${SERVICE}/internal/streaming/sessions`);
      expect(optsOf(httpService.post, 0, 2).headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
    });

    it('a 421 on a per-session call cannot loop: two direct attempts, then one Service call', async () => {
      httpService.delete.mockImplementation((url: string) =>
        url.startsWith(SERVICE) ? of({ status: 204 }) : httpError(421, { code: 'STT_SESSION_NOT_OWNED' }),
      );

      await build().removeSession('sess-1', false, 'tenant-1');

      expect(router.resolveOwner).toHaveBeenCalledTimes(2);
      expect(httpService.delete).toHaveBeenCalledTimes(3);
    });

    it('creates on the P2C pick, marked owner-routed, on the no-keep-alive agent', async () => {
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${POD_A.baseUrl}/internal/streaming/sessions`);
      const opts = optsOf(httpService.post, 0, 2);
      expect(opts.headers[STT_OWNER_ROUTED_HEADER]).toBe('1');
      expect(opts.httpAgent).toBe(DIRECT_AGENT);
    });

    it('a worker-scope 429 tries the other pick', async () => {
      httpService.post
        .mockReturnValueOnce(
          httpError(429, { detail: { code: STT_CAPACITY_EXCEEDED_CODE, scope: 'worker', used: 10, limit: 10, retryAfterSeconds: 1 } }),
        )
        .mockReturnValueOnce(of(CREATED));

      const status = await build().createSession(createRequest());

      expect(status?.status).toBe('active');
      expect(urlOf(httpService.post, 1)).toBe(`${POD_B.baseUrl}/internal/streaming/sessions`);
      expect(router.placementCandidates).toHaveBeenCalledTimes(1);
    });

    it('a draining 503 picks again, without the worker that is draining', async () => {
      router.placementCandidates.mockResolvedValueOnce([POD_A, POD_B]).mockResolvedValueOnce([POD_C]);
      httpService.post.mockReturnValueOnce(httpError(503, { detail: 'Draining' })).mockReturnValueOnce(of(CREATED));

      await build().createSession(createRequest());

      expect(router.placementCandidates).toHaveBeenCalledTimes(2);
      expect([...(router.placementCandidates.mock.calls[1] as unknown as [Set<string>])[0]]).toEqual(['stt-a']);
      expect(urlOf(httpService.post, 1)).toBe(`${POD_C.baseUrl}/internal/streaming/sessions`);
    });

    it('a fleet- or tenant-scope 429 is the answer: no other worker is tried', async () => {
      httpService.post.mockReturnValue(
        httpError(429, { detail: { code: STT_CAPACITY_EXCEEDED_CODE, scope: 'tenant', used: 2, limit: 2, retryAfterSeconds: 10 } }),
      );

      await expect(build().createSession(createRequest())).rejects.toBeInstanceOf(SttCapacityExceededException);
      expect(httpService.post).toHaveBeenCalledTimes(1);
    });

    it('every pick draining: the Service decides, and its answer is surfaced', async () => {
      router.placementCandidates.mockResolvedValueOnce([POD_A]).mockResolvedValueOnce([]);
      httpService.post.mockReturnValueOnce(httpError(503, { detail: 'Draining' })).mockReturnValueOnce(httpError(503, { detail: 'Draining' }));

      await expect(build().createSession(createRequest())).rejects.toBeInstanceOf(SttStreamingDrainingException);
      expect(urlOf(httpService.post, 1)).toBe(`${SERVICE}/internal/streaming/sessions`);
    });

    it('no addresses published: the Service (marked, see B3)', async () => {
      router.placementCandidates.mockResolvedValue([]);
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post)).toBe(`${SERVICE}/internal/streaming/sessions`);
    });

    it('a pick that cannot be reached: the Service', async () => {
      httpService.post.mockReturnValueOnce(transportError()).mockReturnValueOnce(of(CREATED));

      await build().createSession(createRequest());

      expect(urlOf(httpService.post, 1)).toBe(`${SERVICE}/internal/streaming/sessions`);
    });

    it('sttStreaming.placementMode service: the Service, and Redis is not read', async () => {
      router.placementMode.mockReturnValue('service');
      httpService.post.mockReturnValue(of(CREATED));

      await build().createSession(createRequest());

      expect(router.placementCandidates).not.toHaveBeenCalled();
      expect(urlOf(httpService.post)).toBe(`${SERVICE}/internal/streaming/sessions`);
    });
  });

  describe('epoch check on STT writes (C-W8-6)', () => {
    it('a stale epoch is refused with 409 STT_EPOCH_STALE', async () => {
      router.isEpochStale.mockResolvedValue(true);

      const error = await build()
        .assertSessionEpochCurrent('sess-1', '3')
        .then(
          () => undefined,
          (e) => e,
        );

      expect(router.isEpochStale).toHaveBeenCalledWith('sess-1', 3);
      expect(error).toBeInstanceOf(SttEpochStaleException);
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({ code: 'STT_EPOCH_STALE' });
    });

    it('a current epoch, a missing header, or a malformed one is accepted', async () => {
      const service = build();
      await expect(service.assertSessionEpochCurrent('sess-1', '7')).resolves.toBeUndefined();
      router.isEpochStale.mockResolvedValue(true);
      await expect(service.assertSessionEpochCurrent('sess-1', undefined)).resolves.toBeUndefined();
      await expect(service.assertSessionEpochCurrent('sess-1', 'seven')).resolves.toBeUndefined();
      await expect(service.assertSessionEpochCurrent(undefined, '3')).resolves.toBeUndefined();
      expect(router.isEpochStale).toHaveBeenCalledTimes(1);
    });

    it('sttStreaming.ownerRouting off: epoch refusals are not acted on', async () => {
      router.ownerRoutingOn.mockReturnValue(false);
      router.isEpochStale.mockResolvedValue(true);

      await expect(build().assertSessionEpochCurrent('sess-1', '3')).resolves.toBeUndefined();
      expect(router.isEpochStale).not.toHaveBeenCalled();
    });
  });
});
