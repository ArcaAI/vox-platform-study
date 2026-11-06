import { afterEach, describe, expect, it } from 'vitest';
import { publicEnv } from '../public-env';
import { serializeRuntimeConfig } from '../runtime-config';

afterEach(() => {
  delete window.__HOPE_RUNTIME_CONFIG__;
});

describe('publicEnv.apiHost', () => {
  it('uses the origin the server injected at request time', () => {
    window.__HOPE_RUNTIME_CONFIG__ = { gatewayOrigin: 'http://192.168.112.6:32458' };
    expect(publicEnv.apiHost).toBe('http://192.168.112.6:32458');
  });

  it('falls back to the browser origin when none is configured', () => {
    expect(publicEnv.apiHost).toBe(window.location.origin);
  });

  it('drops a trailing slash so path joins stay valid', () => {
    window.__HOPE_RUNTIME_CONFIG__ = { gatewayOrigin: 'https://api.example.test/' };
    expect(publicEnv.apiHost).toBe('https://api.example.test');
  });
});

describe('serializeRuntimeConfig', () => {
  it('cannot break out of the inline script', () => {
    const script = serializeRuntimeConfig('http://x/</script><script>alert(1)</script>');
    expect(script).not.toContain('</script>');
  });
});
