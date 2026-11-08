/**
 * TASK-1165 — the gateway-only vLLM capacity and placement knobs (AC-2, AC-3, OD-1, OD-4):
 * `vllm.capacity.headroomGiB`, `vllm.placement` (C-4 rules), `vllm.placement.repo`,
 * `vllm.placement.status` (the placement service's persisted request record) and the Vault
 * credential `vllm.placement.gitlabToken`. None rides the vllm pull route: they are read by the
 * gateway only.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VLLM_CAPACITY_HEADROOM_KEY,
  VLLM_PLACEMENT_KEY,
  VLLM_PLACEMENT_REPO_KEY,
  VLLM_PLACEMENT_SERVICE_POOLS_KEY,
  VLLM_PLACEMENT_STATUS_KEY,
  VLLM_PLACEMENT_TOKEN_KEY,
} from '../descriptors/vllm-placement.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { toEnvVarName } from '../registry.types';

const C4 = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-placement.fixture.json'), 'utf8')) as {
  setting: { key: string; example: unknown };
  credential: string;
};
const get = (key: string) => HOPE_SETTINGS_REGISTRY.getOrThrow(key);
const validatePlacement = (value: unknown) => get(VLLM_PLACEMENT_KEY).validate?.(value);

describe('registration', () => {
  it('the four knobs are platform-only global-kv, open to their default, and never on a pull route', () => {
    for (const key of [
      VLLM_CAPACITY_HEADROOM_KEY,
      VLLM_PLACEMENT_KEY,
      VLLM_PLACEMENT_REPO_KEY,
      VLLM_PLACEMENT_SERVICE_POOLS_KEY,
      VLLM_PLACEMENT_STATUS_KEY,
    ]) {
      expect(get(key), key).toMatchObject({ tier: 'global-kv', maxScope: 'system', globalOnly: true, failMode: 'open-to-default' });
      expect(get(key).consumedBy, key).toBeUndefined();
    }
  });

  it('the setting key is the C-4 one', () => {
    expect(VLLM_PLACEMENT_KEY).toBe(C4.setting.key);
  });

  it('headroom defaults to 1 GiB per card (OD-4) and refuses a negative or absurd value', () => {
    const d = get(VLLM_CAPACITY_HEADROOM_KEY);
    expect(d.default).toBe(1);
    expect(d.dataType).toBe('number');
    expect(d.validate?.(0)).toBeUndefined();
    expect(d.validate?.(2.5)).toBeUndefined();
    expect(d.validate?.(-1)).toMatch(/headroom/i);
    expect(d.validate?.(1000)).toMatch(/headroom/i);
  });

  it('the repo defaults to the dev deployment repo and refuses a non-HTTPS base URL or a bad project path', () => {
    const d = get(VLLM_PLACEMENT_REPO_KEY);
    expect(d.default).toEqual({ baseUrl: 'https://git.taphuynh.dev', project: 'arca/hope-v2-deployment', env: 'dev' });
    expect(d.validate?.(d.default)).toBeUndefined();
    expect(d.validate?.({ ...(d.default as object), baseUrl: 'http://git.example.com' })).toMatch(/baseUrl/);
    expect(d.validate?.({ ...(d.default as object), project: 'no-namespace' })).toMatch(/project/);
    expect(d.validate?.({ ...(d.default as object), env: 'Prod Env' })).toMatch(/env/);
    expect(d.validate?.({ ...(d.default as object), extra: 1 })).toMatch(/extra/);
  });

  it('the pools with a Service in the deployment repo base default to asr and default (C-4 amendment)', () => {
    const d = get(VLLM_PLACEMENT_SERVICE_POOLS_KEY);
    expect(VLLM_PLACEMENT_SERVICE_POOLS_KEY).toBe('vllm.placement.repo.servicePools');
    expect(d).toMatchObject({ dataType: 'string[]', default: ['asr', 'default'] });
    expect(d.validate?.(['asr', 'asr-gpu1'])).toBeUndefined();
    expect(d.validate?.(['Bad Name'])).toMatch(/pool name/);
    expect(d.validate?.(['asr', 'asr'])).toMatch(/once/);
  });

  it('the GitLab token is a closed vault-kv secret under VLLM_PLACEMENT_GITLAB_TOKEN (OD-1)', () => {
    expect(C4.credential).toContain(VLLM_PLACEMENT_TOKEN_KEY);
    expect(get(VLLM_PLACEMENT_TOKEN_KEY)).toMatchObject({ tier: 'vault-kv', sensitivity: 'secret', failMode: 'closed', globalOnly: true });
    expect(toEnvVarName(VLLM_PLACEMENT_TOKEN_KEY)).toBe('VLLM_PLACEMENT_GITLAB_TOKEN');
  });
});

describe('vllm.placement rules (C-4)', () => {
  it('the default is the C-4 example (the dev overlay today: asr on GPU 0, one replica) and is valid', () => {
    expect(get(VLLM_PLACEMENT_KEY).default).toEqual(C4.setting.example);
    expect(validatePlacement(C4.setting.example)).toBeUndefined();
  });

  it('gpu is a non-negative integer, unique within a pool', () => {
    expect(validatePlacement({ asr: { instances: [{ gpu: -1, replicas: 1 }] } })).toMatch(/asr.*gpu/);
    expect(validatePlacement({ asr: { instances: [{ gpu: 0.5, replicas: 1 }] } })).toMatch(/asr.*gpu/);
    expect(
      validatePlacement({
        asr: {
          instances: [
            { gpu: 0, replicas: 1 },
            { gpu: 0, replicas: 2 },
          ],
        },
      }),
    ).toMatch(/asr.*GPU 0.*once/);
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 1 }] }, b: { instances: [{ gpu: 0, replicas: 1 }] } })).toBeUndefined();
  });

  it('replicas is an integer 0..4', () => {
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 0 }] } })).toBeUndefined();
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 4 }] } })).toBeUndefined();
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 5 }] } })).toMatch(/replicas/);
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 1.5 }] } })).toMatch(/replicas/);
  });

  it('refuses a bad shape, naming every problem', () => {
    expect(validatePlacement([])).toMatch(/object/);
    expect(validatePlacement({ 'Bad Name': { instances: [] } })).toMatch(/pool name/);
    expect(validatePlacement({ asr: { instances: 'x' } })).toMatch(/instances/);
    expect(validatePlacement({ asr: { instances: [], other: 1 } })).toMatch(/other/);
    expect(validatePlacement({ asr: { instances: [{ gpu: 0, replicas: 1, x: 1 }] } })).toMatch(/x/);
  });

  it('an empty map is valid (nothing placed)', () => {
    expect(validatePlacement({})).toBeUndefined();
  });
});

describe('vllm.placement.status', () => {
  it('defaults to no request and accepts a request record', () => {
    const d = get(VLLM_PLACEMENT_STATUS_KEY);
    expect(d.default).toEqual({});
    expect(d.validate?.({})).toBeUndefined();
    expect(d.validate?.({ requestId: 'r', status: 'committed', requestedAt: '2026-11-08T00:00:00.000Z' })).toBeUndefined();
    expect(d.validate?.({ requestId: 'r', status: 'bogus' })).toMatch(/status/);
  });
});
