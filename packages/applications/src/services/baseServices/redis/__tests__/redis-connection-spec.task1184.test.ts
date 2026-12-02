import { describe, expect, it } from 'vitest';
import { describeRedisTarget, parseRedisConnectionSpec, RedisConnectionSpecError, standaloneRedisSpec } from '../connection/redis-connection-spec';

/**
 * TASK-1184 W1 (OD-7) — one structured Redis connection spec, declared once.
 * Backward compatible: an unset `REDIS_MODE` is today's standalone
 * `REDIS_HOST`/`REDIS_PORT`, so no manifest has to change.
 */
describe('parseRedisConnectionSpec (TASK-1184 OD-7)', () => {
  it('unset REDIS_MODE is standalone from REDIS_HOST/REDIS_PORT — no manifest change', () => {
    const spec = parseRedisConnectionSpec({ REDIS_HOST: 'hope-redis', REDIS_PORT: '6379' }, { password: 's3cret' });
    expect(spec).toEqual({
      mode: 'standalone',
      endpoints: [{ host: 'hope-redis', port: 6379 }],
      password: 's3cret',
      tls: false,
    });
  });

  it('standalone defaults the transport address to localhost:6379 (the sanctioned bootstrap default)', () => {
    expect(parseRedisConnectionSpec({}).endpoints).toEqual([{ host: 'localhost', port: 6379 }]);
  });

  it('an empty password is "no password", never the empty string', () => {
    expect(parseRedisConnectionSpec({}, { password: '' }).password).toBeUndefined();
  });

  it('sentinel reads endpoints, the master set name and the sentinel password', () => {
    const spec = parseRedisConnectionSpec(
      {
        REDIS_MODE: 'sentinel',
        REDIS_ENDPOINTS: 'valkey-sentinel-0:26379, valkey-sentinel-1:26379,valkey-sentinel-2',
        REDIS_SENTINEL_NAME: 'hope',
        REDIS_TLS: 'true',
      },
      { password: 'data-pass', sentinelPassword: 'sentinel-pass' },
    );
    expect(spec).toEqual({
      mode: 'sentinel',
      endpoints: [
        { host: 'valkey-sentinel-0', port: 26379 },
        { host: 'valkey-sentinel-1', port: 26379 },
        { host: 'valkey-sentinel-2', port: 26379 },
      ],
      sentinelName: 'hope',
      password: 'data-pass',
      sentinelPassword: 'sentinel-pass',
      tls: true,
    });
  });

  it('sentinel sends REDIS_SENTINEL_USERNAME with the sentinel password (Sentinels with ACL users refuse `default`)', () => {
    // Lab E-11 (2026-11-26): the valkey-helm Sentinels run `user default off` + `user sentinel on`,
    // so a password with no username logged in as `default` and got WRONGPASS on every client.
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379', REDIS_SENTINEL_NAME: 'hope', REDIS_SENTINEL_USERNAME: ' sentinel ' },
      { sentinelPassword: 'sentinel-pass' },
    );
    expect(spec.sentinelUsername).toBe('sentinel');
    expect(spec.sentinelPassword).toBe('sentinel-pass');
  });

  it('no REDIS_SENTINEL_USERNAME = password-only Sentinel AUTH, unchanged (no hardcoded username)', () => {
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379', REDIS_SENTINEL_NAME: 'hope', REDIS_SENTINEL_USERNAME: '' },
      { sentinelPassword: 'sentinel-pass' },
    );
    expect(spec).not.toHaveProperty('sentinelUsername');
  });

  it('REDIS_SENTINEL_USERNAME is ignored outside sentinel mode', () => {
    expect(parseRedisConnectionSpec({ REDIS_SENTINEL_USERNAME: 'sentinel' })).not.toHaveProperty('sentinelUsername');
  });

  it('sentinel without REDIS_SENTINEL_NAME is refused by name — no hardcoded master name', () => {
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379' })).toThrow(RedisConnectionSpecError);
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379' })).toThrow(/REDIS_SENTINEL_NAME/);
  });

  it('the unfilled CHANGE_ME sample placeholder is "no sentinel password", never sent as one', () => {
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379', REDIS_SENTINEL_NAME: 'hope' },
      { sentinelPassword: 'CHANGE_ME' },
    );
    expect(spec.sentinelPassword).toBeUndefined();
  });

  it('sentinel and cluster refuse an empty endpoint list', () => {
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'sentinel', REDIS_SENTINEL_NAME: 'hope' })).toThrow(/REDIS_ENDPOINTS/);
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'cluster' })).toThrow(/REDIS_ENDPOINTS/);
  });

  it('cluster reads seed nodes (default port 6379) and a NAT map', () => {
    const spec = parseRedisConnectionSpec({
      REDIS_MODE: 'cluster',
      REDIS_ENDPOINTS: 'lab-valkey-0:6379,lab-valkey-1',
      REDIS_NAT_MAP: '10.42.0.5:6379=192.168.10.21:30001, 10.42.0.6:6379=192.168.10.22:30002',
    });
    expect(spec.mode).toBe('cluster');
    expect(spec.endpoints).toEqual([
      { host: 'lab-valkey-0', port: 6379 },
      { host: 'lab-valkey-1', port: 6379 },
    ]);
    expect(spec.natMap).toEqual({
      '10.42.0.5:6379': { host: '192.168.10.21', port: 30001 },
      '10.42.0.6:6379': { host: '192.168.10.22', port: 30002 },
    });
  });

  it('refuses an unknown mode, a bad port and a malformed NAT entry', () => {
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'replicated' })).toThrow(/REDIS_MODE/);
    expect(() => parseRedisConnectionSpec({ REDIS_PORT: '70000' })).toThrow(/port/i);
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'cluster', REDIS_ENDPOINTS: 'a:0' })).toThrow(/port/i);
    expect(() => parseRedisConnectionSpec({ REDIS_MODE: 'cluster', REDIS_ENDPOINTS: 'a', REDIS_NAT_MAP: 'nonsense' })).toThrow(/REDIS_NAT_MAP/);
  });

  it('mode is case- and whitespace-insensitive; REDIS_TLS accepts 1/true only', () => {
    expect(parseRedisConnectionSpec({ REDIS_MODE: ' Standalone ' }).mode).toBe('standalone');
    expect(parseRedisConnectionSpec({ REDIS_TLS: '1' }).tls).toBe(true);
    expect(parseRedisConnectionSpec({ REDIS_TLS: 'yes-please' }).tls).toBe(false);
  });

  it('standaloneRedisSpec builds the legacy shape (test and script helper)', () => {
    expect(standaloneRedisSpec({ host: 'h', port: 1, password: 'p' })).toEqual({
      mode: 'standalone',
      endpoints: [{ host: 'h', port: 1 }],
      password: 'p',
      tls: false,
    });
  });

  it('describeRedisTarget never carries a password', () => {
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 'a:26379,b:26379', REDIS_SENTINEL_NAME: 'hope' },
      { password: 'data-pass', sentinelPassword: 'sentinel-pass' },
    );
    const described = describeRedisTarget(spec);
    expect(described).toEqual({ mode: 'sentinel', endpoints: 'a:26379,b:26379', sentinelName: 'hope', tls: false });
    expect(JSON.stringify(described)).not.toMatch(/pass/);
  });
});
