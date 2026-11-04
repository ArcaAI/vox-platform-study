import { describe, expect, it } from 'vitest';
import { defaultMaxWallSec, parseCli, readCredentials, UsageError } from '../cli';
import { scrub } from '../scrub';

describe('parseCli', () => {
  it('defaults to the ladder of README §4.6, one N at a time, for ten minutes each', () => {
    const options = parseCli(['--audio-dir', '/audio']);
    expect(options.steps).toEqual([1, 8, 16, 32, 64, 100, 130]);
    expect(options.durationSec).toBe(600);
    expect(options.audioDir).toBe('/audio');
  });

  it('takes N and duration from arguments', () => {
    const options = parseCli(['--audio-dir', '/a', '--sweep', '2,4', '--duration-s', '30', '--stagger-ms', '500']);
    expect(options.steps).toEqual([2, 4]);
    expect(options.durationSec).toBe(30);
    expect(options.staggerMs).toBe(500);
  });

  it('--n is a one-step sweep', () => {
    expect(parseCli(['--audio-dir', '/a', '--n', '8']).steps).toEqual([8]);
  });

  it('tolerates the separator pnpm passes through', () => {
    expect(parseCli(['--', '--audio-dir', '/a', '--n', '8']).steps).toEqual([8]);
  });

  it('refuses a credential on the command line, because argv is visible in ps', () => {
    expect(() => parseCli(['--audio-dir', '/a', '--api-key', 'x'])).toThrow(UsageError);
  });

  it.each([
    ['no audio directory', []],
    ['a bad N', ['--audio-dir', '/a', '--sweep', '0']],
    ['N and sweep together', ['--audio-dir', '/a', '--n', '1', '--sweep', '2']],
    ['a frame that is not whole samples', ['--audio-dir', '/a', '--frame-ms', '0.01']],
    ['a zero duration', ['--audio-dir', '/a', '--duration-s', '0']],
  ])('refuses %s', (_label, argv) => {
    expect(() => parseCli(argv)).toThrow(UsageError);
  });

  it('the default wall limit covers the ladder, and an explicit one wins', () => {
    const options = parseCli(['--audio-dir', '/a', '--sweep', '2,4', '--duration-s', '100', '--stagger-ms', '1000', '--cooldown-s', '10']);
    expect(options.maxWallSec).toBe(defaultMaxWallSec(options));
    expect(options.maxWallSec).toBeGreaterThanOrEqual(100 * 2 + 6 + 10);
    expect(options.maxWallSec).toBeLessThan(3600);
    expect(parseCli(['--audio-dir', '/a', '--max-wall-s', '60']).maxWallSec).toBe(60);
  });
});

describe('readCredentials', () => {
  it('reads an API key from the environment', () => {
    expect(readCredentials({ HOPE_API_URL: 'http://x', HOPE_API_KEY: 'k' })).toMatchObject({ baseUrl: 'http://x', apiKey: 'k' });
  });

  it('reads a service account, and a bearer token', () => {
    expect(
      readCredentials({ HOPE_API_URL: 'http://x', HOPE_SVC_CLIENT_ID: 'i', HOPE_SVC_CLIENT_SECRET: 's', HOPE_SVC_WORKING_TENANT_ID: 't' })
        .serviceAccount,
    ).toEqual({ clientId: 'i', clientSecret: 's', workingTenantId: 't' });
    expect(readCredentials({ HOPE_API_URL: 'http://x', HOPE_BEARER_TOKEN: 'b' }).bearerToken).toBe('b');
  });

  it('reads the optional agent and language selection', () => {
    expect(
      readCredentials({ HOPE_API_URL: 'http://x', HOPE_API_KEY: 'k', HOPE_STT_AGENT_SLUG: 'asr', HOPE_STT_LANGUAGE_MODE: 'ml-en' }),
    ).toMatchObject({
      agentSlug: 'asr',
      languageMode: 'ml-en',
    });
  });

  it('names the variables it needs and never echoes a value', () => {
    expect(() => readCredentials({})).toThrow(/HOPE_API_URL/);
    expect(() => readCredentials({ HOPE_API_URL: 'http://x' })).toThrow(/HOPE_API_KEY/);
    let message = '';
    try {
      readCredentials({ HOPE_API_URL: 'http://x', HOPE_API_KEY: 'VALUE-OF-KEY', HOPE_BEARER_TOKEN: 'VALUE-OF-TOKEN' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/exactly one/);
    expect(message).not.toContain('VALUE-OF');
  });
});

describe('scrub', () => {
  it('removes tickets, bearer tokens and keys from text it keeps', () => {
    const clean = scrub('wss://h/ws?sessionId=a&ticket=T1 Authorization: Bearer abc.def api_key=K2');
    expect(clean).not.toMatch(/T1|abc\.def|K2/);
    expect(clean).toContain('sessionId=a');
  });

  it('removes a value it was told about, wherever it appears', () => {
    expect(scrub('failed for hunter2 at gateway', ['hunter2'])).toBe('failed for [redacted] at gateway');
  });
});
