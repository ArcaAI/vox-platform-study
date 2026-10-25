/**
 * TASK-1099 — the `.env.test` the generator writes must point EVERY process of the test stack at
 * the TEST infra, not just the gateway.
 *
 * `_apply_test_overrides` (scripts/generate-env-file.sh) pinned the shared names (`REDIS_URL`,
 * `S3_ENDPOINT`, `API_URL`, `TEMPORAL_ADDRESS`), but five Python services read Redis through a
 * SERVICE-PREFIXED name (`GUARDRAIL_REDIS_URL`, `TEXT_REDIS_URL`, `HARNESS_REDIS_URL`,
 * `NLP_REDIS_URL`, `TTS_REDIS_URL`), and the harness reaches the gateway and the claim-check store
 * through `HARNESS_API_BASE_URL` / `HARNESS_CLAIM_CHECK_*`. Unset, each falls back to its DEV
 * transport default (Redis :6379, gateway :8868, MinIO :9000) — so a test-stack worker failed every
 * API-triggered run at `interpreter.load_config` (claim-check read from the dev MinIO), published
 * its run events to the dev Redis, and posted its compute samples to the dev gateway. The defaults
 * are sanctioned bootstrap transport addresses; the gap is this file, the same shape as TASK-957's
 * missing `TEMPORAL_ADDRESS`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..', '..');

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

describe('generate-env-file.sh — test-mode overrides reach every test-stack process', () => {
  let dir: string;
  let env: Record<string, string>;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'gen-env-test-'));
    const target = join(dir, '.env.test');
    writeFileSync(target, '');
    execFileSync('bash', ['-c', 'source "$1" && _apply_test_overrides "$2"', 'gen', resolve(ROOT, 'scripts/generate-env-file.sh'), target], {
      cwd: ROOT,
      stdio: 'pipe',
    });
    env = parseEnv(readFileSync(target, 'utf-8'));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('pins the shared test Redis', () => {
    expect(env.REDIS_URL).toMatch(/:6380$/);
  });

  it.each(['GUARDRAIL_REDIS_URL', 'TEXT_REDIS_URL', 'HARNESS_REDIS_URL', 'NLP_REDIS_URL', 'TTS_REDIS_URL'])(
    '%s is the SAME Redis as the gateway (run events and config invalidation cross that channel)',
    (key) => {
      expect(env[key]).toBe(env.REDIS_URL);
    },
  );

  it('the harness reaches the TEST gateway', () => {
    expect(env.HARNESS_API_BASE_URL).toBe(env.API_URL);
  });

  it('the harness reads claim-check blobs from the TEST MinIO the gateway wrote them to', () => {
    expect(env.HARNESS_CLAIM_CHECK_STORE).toBe('s3');
    expect(env.HARNESS_CLAIM_CHECK_ENDPOINT_URL).toBe(env.S3_ENDPOINT);
  });
});
