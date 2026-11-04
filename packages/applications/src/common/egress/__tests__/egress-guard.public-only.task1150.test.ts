// TASK-1150 — `public_only`, the mode that needs no allow-list. Driven by the same shared
// fixture as the Python guard (`packages/py-runtime-models/tests/test_egress_task1150.py`),
// through its own `publicOnlyVectors` array so the MCP suites see exactly what they always saw.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { evaluateEgress, type EgressMode } from '../egress-guard';

interface Vector {
  id: string;
  url: string;
  mode?: string;
  allowedHosts?: string[];
  allowedPrivateHosts?: unknown;
  expect: 'allow' | 'deny';
  reason?: string;
  pinned?: string[];
  note?: string;
}

interface Fixture {
  dns: Record<string, string[]>;
  publicOnlyVectors: Vector[];
}

const FIXTURE: Fixture = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../tests/fixtures/egress-vectors.json'), 'utf8'),
);

const stubResolver = async (hostname: string): Promise<string[]> => FIXTURE.dns[hostname.toLowerCase()] ?? [];

describe('evaluateEgress(public_only) — the shared vector contract', () => {
  for (const vector of FIXTURE.publicOnlyVectors) {
    it(`${vector.id}: ${vector.expect}${vector.reason ? ` (${vector.reason})` : ''}`, async () => {
      const decision = await evaluateEgress(vector.url, vector.allowedHosts ?? null, stubResolver, {
        mode: (vector.mode ?? 'public_only') as EgressMode,
        allowedPrivateHosts: vector.allowedPrivateHosts as string[] | undefined,
      });

      expect(decision.allowed, `${vector.id} — ${vector.note ?? ''}`).toBe(vector.expect === 'allow');
      if (vector.expect === 'deny') {
        expect(decision.reason, vector.id).toBe(vector.reason);
      } else {
        expect(decision.reason, vector.id).toBeUndefined();
        expect(decision.pinned, vector.id).toEqual(vector.pinned);
      }
    });
  }

  it('covers the whole array (no silent skips)', () => {
    expect(FIXTURE.publicOnlyVectors.length).toBeGreaterThanOrEqual(46);
  });
});

describe('evaluateEgress(public_only) — behaviour the vectors cannot state', () => {
  it('a literal address never reaches the resolver', async () => {
    const resolver = vi.fn(async () => ['203.0.113.1']);
    await evaluateEgress('https://198.51.100.40/v1', null, resolver, { mode: 'public_only' });
    expect(resolver).not.toHaveBeenCalled();
  });

  it('a resolver failure denies: a DNS outage is never an allow', async () => {
    const decision = await evaluateEgress(
      'https://api.tenant.example.com/v1',
      null,
      async () => {
        throw new Error('SERVFAIL');
      },
      { mode: 'public_only' },
    );
    expect(decision).toMatchObject({ allowed: false, reason: 'unresolvable', host: 'api.tenant.example.com' });
  });

  it('a denial names the host and never the full URL', async () => {
    for (const url of [
      'https://evil.example.com/v1?token=SUPERSECRET',
      'http://evil.example.com/v1?token=SUPERSECRET',
      'https://nx.example.com/v1?token=SUPERSECRET',
    ]) {
      const decision = await evaluateEgress(url, null, stubResolver, { mode: 'public_only' });
      expect(decision.allowed).toBe(false);
      expect(decision.detail).not.toContain('SUPERSECRET');
      expect(decision.detail).not.toContain('token=');
      expect(decision.detail).toContain(decision.host);
    }
  });

  it('allow_list stays the default, so a missing option changes nothing for MCP', async () => {
    const decision = await evaluateEgress('https://api.tenant.example.com/v1', null, stubResolver);
    expect(decision).toMatchObject({ allowed: false, reason: 'allowlist_unavailable' });
  });
});
