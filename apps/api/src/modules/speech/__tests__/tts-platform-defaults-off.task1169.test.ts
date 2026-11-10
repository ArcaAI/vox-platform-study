/**
 * TASK-1169 (AC-13, AC-14, AC-15; OD-5 option A) — the speech gateway forwards
 * `platform_defaults_off` and turns apps/tts's PHI-free `PLATFORM_DEFAULTS_OFF` answer back into
 * `PlatformDefaultsOffException`.
 *
 * The flag is set by the TTS resolver only when the tenant's "Follow platform defaults" switch left
 * the platform default out. It rides beside `provider_overrides` (HTTP body, WS `init`), never on
 * the spec, and is left out otherwise.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { PlatformDefaultsOffException } from '@arcaai/applications';
import { HttpException, Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HarnessTtsInternalController } from '../harness-tts-internal.controller';
import { SpeechProxyController } from '../speech-proxy.controller';
import { resolveTtsRequestConfig } from '../tts-tenant-config';
import { TtsWsGateway } from '../tts-ws.gateway';

const SPEC = { agent: { slug: 'clinic-voice' }, primary: { parameters: { format: null, speed: null } } };
const PDO_BODY = { detail: { code: 'PLATFORM_DEFAULTS_OFF', message: 'No model could serve this request …' } };

const resolverReturning = (flagged: boolean) => ({
  resolve: vi.fn().mockResolvedValue({ spec: SPEC, ...(flagged ? { platformDefaultsOff: true } : {}) }),
});

const upstreamError = (status: number, data: unknown) => Object.assign(new Error(`status ${status}`), { response: { status, data } });

function makeRes() {
  const emitter = new EventEmitter();
  const res: any = {
    headersSent: false,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => emitter.on(event, cb)),
    status: vi.fn(() => res),
    json: vi.fn(),
  };
  return res;
}

describe('resolveTtsRequestConfig', () => {
  it('carries the flag when the resolver set it, and leaves it out otherwise', async () => {
    const flagged = await resolveTtsRequestConfig('t1', { ttsAgentResolver: resolverReturning(true) as never });
    expect(flagged.platformDefaultsOff).toBe(true);
    const plain = await resolveTtsRequestConfig('t1', { ttsAgentResolver: resolverReturning(false) as never });
    expect(plain).not.toHaveProperty('platformDefaultsOff');
  });
});

describe('SpeechProxyController — platform defaults off (AC-13)', () => {
  let http: { axiosRef: { post: ReturnType<typeof vi.fn> } };
  let warnLog: ReturnType<typeof vi.spyOn>;
  const build = (flagged: boolean) =>
    new SpeechProxyController(
      http as never,
      { getConfigValue: vi.fn(() => 'http://tts:8865') } as never,
      { getSecretSync: vi.fn(() => 'svc') } as never,
      resolverReturning(flagged) as never,
      { get: vi.fn((k: string) => (k === 'tenantId' ? 't1' : undefined)) } as never,
    );

  beforeEach(() => {
    http = { axiosRef: { post: vi.fn() } };
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    warnLog = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  it('forwards platform_defaults_off: true for a flagged session', async () => {
    http.axiosRef.post.mockResolvedValue({ headers: {}, data: new EventEmitter() });
    await build(true).synthesize({ input: 'Hi.' } as never, makeRes());
    expect(http.axiosRef.post.mock.calls[0][1]).toMatchObject({ platform_defaults_off: true });
  });

  it('leaves the field out for an unflagged session', async () => {
    http.axiosRef.post.mockResolvedValue({ headers: {}, data: new EventEmitter() });
    await build(false).synthesize({ input: 'Hi.' } as never, makeRes());
    expect(http.axiosRef.post.mock.calls[0][1]).not.toHaveProperty('platform_defaults_off');
  });

  it('strips a caller-sent platform_defaults_off', async () => {
    http.axiosRef.post.mockResolvedValue({ headers: {}, data: new EventEmitter() });
    await build(false).synthesize({ input: 'Hi.', platform_defaults_off: true } as never, makeRes());
    expect(http.axiosRef.post.mock.calls[0][1]).not.toHaveProperty('platform_defaults_off');
  });

  it('throws PlatformDefaultsOffException on the PDO 503, once, never logging the body', async () => {
    http.axiosRef.post.mockRejectedValue(upstreamError(503, Readable.from([Buffer.from(JSON.stringify(PDO_BODY))])));
    const res = makeRes();
    const err = await build(true)
      .synthesize({ input: 'Hi.' } as never, res)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlatformDefaultsOffException);
    expect((err as PlatformDefaultsOffException).getStatus()).toBe(503);
    expect((err as PlatformDefaultsOffException).getResponse()).toMatchObject({ code: 'PLATFORM_DEFAULTS_OFF', taskKey: 'tts.synthesize' });
    expect(http.axiosRef.post).toHaveBeenCalledTimes(1);
    expect(res.json).not.toHaveBeenCalled();
    const logged = JSON.stringify(warnLog.mock.calls);
    expect(logged).toContain('platform-defaults-off');
    expect(logged).not.toContain('No model could serve this request …');
  });

  it('keeps the generic 503 for any other upstream 503', async () => {
    http.axiosRef.post.mockRejectedValue(upstreamError(503, Readable.from([Buffer.from(JSON.stringify({ detail: 'no TTS provider available for this voice' }))])));
    const res = makeRes();
    await build(true).synthesize({ input: 'Hi.' } as never, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ detail: 'TTS service unavailable' });
  });
});

type Handler = (...args: unknown[]) => void;
const makeSocket = () => {
  const handlers: Record<string, Handler[]> = {};
  return {
    readyState: 1,
    OPEN: 1,
    CONNECTING: 0,
    send: vi.fn(),
    close: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    bufferedAmount: 0,
    on: vi.fn((ev: string, cb: Handler) => void (handlers[ev] ||= []).push(cb)),
    emit: (ev: string, ...args: unknown[]) => (handlers[ev] || []).forEach((cb) => cb(...args)),
  };
};

describe('TtsWsGateway — platform defaults off (AC-14)', () => {
  const open = async (flagged: boolean) => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const gateway = new TtsWsGateway(
      { consumeTicket: vi.fn(async () => ({ userId: 'u1', tenantId: 't1', scope: 'tts_session:sess-1', exp: Date.now() + 30_000 })) } as never,
      { getConfigValue: vi.fn(() => 'http://tts:8865') } as never,
      { getSecretSync: vi.fn(() => 'svc') } as never,
      resolverReturning(flagged) as never,
    );
    const upstream = makeSocket();
    gateway.createUpstreamSocket = vi.fn(() => upstream as never);
    const client = makeSocket();
    await gateway.handleConnection(client as never, { url: '/ws/tts/stream?sessionId=sess-1&ticket=t' } as never);
    upstream.emit('open');
    client.emit('message', Buffer.from('{"type":"init"}'), false);
    return { upstream, client };
  };

  it('enriches init with platform_defaults_off: true for a flagged session', async () => {
    const { upstream } = await open(true);
    expect(JSON.parse(String(upstream.send.mock.calls[0][0]))).toMatchObject({ type: 'init', platform_defaults_off: true });
  });

  it('leaves the field out for an unflagged session', async () => {
    const { upstream } = await open(false);
    expect(JSON.parse(String(upstream.send.mock.calls[0][0]))).not.toHaveProperty('platform_defaults_off');
  });

  it('relays the upstream PLATFORM_DEFAULTS_OFF error frame to the client unchanged', async () => {
    const { upstream, client } = await open(true);
    const frame = Buffer.from(JSON.stringify({ type: 'error', code: 'PLATFORM_DEFAULTS_OFF', message: 'm' }));
    upstream.emit('message', frame, false);
    expect(client.send.mock.calls.map(([d]) => String(d))).toContain(frame.toString());
  });
});

describe('HarnessTtsInternalController — platform defaults off (AC-15)', () => {
  const build = (post: ReturnType<typeof vi.fn>, flagged: boolean) =>
    new HarnessTtsInternalController(
      { axiosRef: { post } } as never,
      { getConfigValue: vi.fn(() => 'http://tts:8865') } as never,
      { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() } as never,
      { getSecretSync: vi.fn(() => 'svc') } as never,
      resolverReturning(flagged) as never,
    );
  const DTO = { tenantId: 't1', text: 'Hello there' };

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  it('forwards the flag for a flagged session, and leaves it out otherwise', async () => {
    const ok = { data: new ArrayBuffer(4), headers: { 'x-tts-provider': 'azure' } };
    const flaggedPost = vi.fn().mockResolvedValue(ok);
    await build(flaggedPost, true).synthesize(DTO as never);
    expect(flaggedPost.mock.calls[0][1]).toMatchObject({ platform_defaults_off: true });
    const plainPost = vi.fn().mockResolvedValue(ok);
    await build(plainPost, false).synthesize(DTO as never);
    expect(plainPost.mock.calls[0][1]).not.toHaveProperty('platform_defaults_off');
  });

  it('answers the harness with a 503 whose body code is PLATFORM_DEFAULTS_OFF', async () => {
    const buf = Buffer.from(JSON.stringify(PDO_BODY));
    const post = vi.fn().mockRejectedValue(upstreamError(503, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    const err = await build(post, true)
      .synthesize(DTO as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlatformDefaultsOffException);
    expect((err as HttpException).getStatus()).toBe(503);
    expect((err as HttpException).getResponse()).toMatchObject({ code: 'PLATFORM_DEFAULTS_OFF' });
  });

  it('keeps the generic failure for any other 503', async () => {
    const post = vi.fn().mockRejectedValue(upstreamError(503, Buffer.from(JSON.stringify({ detail: 'no TTS provider available for this voice' }))));
    const err = await build(post, true)
      .synthesize(DTO as never)
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(PlatformDefaultsOffException);
    expect((err as HttpException).getResponse()).toEqual({ detail: 'TTS synthesize failed' });
  });
});
