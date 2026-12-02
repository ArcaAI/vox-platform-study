/**
 * TASK-1151 — which audio a streaming session stores: the tenant's `captureMode`, else the platform
 * default. Null `captureMode` and no config row are both "no opinion"; `NONE` is an opinion and wins.
 * A capture setting that cannot be read turns capture off for the session and never fails it (OD-4).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY } from '@arcaai/types';
import type { ResolvedAgent } from '@arcaai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AsrAgentResolverService } from '../asr-agent-resolver.service';
import { gateOnlyCredentials } from '../../../ai-model/__tests__/permissive-model-gate';

interface FixtureCase {
  input: { agent: ResolvedAgent; fallbackAgent: ResolvedAgent | null };
}

const FIXTURE_PATH = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, FixtureCase | string>;
const { agent } = (FIXTURE.platformDefault as FixtureCase).input;

const TENANT = 'tenant-1';
const agents = { resolve: vi.fn() };
const frontendConfigs = { findAll: vi.fn() };
const settings = { resolveEffective: vi.fn() };

const make = () =>
  new AsrAgentResolverService(agents as never, gateOnlyCredentials() as never, undefined, undefined, settings as never, undefined, frontendConfigs as never);

const platformDefault = (value: unknown) =>
  settings.resolveEffective.mockImplementation(async (key: string) => {
    if (key === STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY) return { value, sourceScope: 'system' };
    throw new Error(`unexpected setting ${key}`);
  });

const resolveSpec = async () => (await make().resolve({ tenantId: TENANT, agentSlug: agent.slug })).spec;

beforeEach(() => {
  vi.clearAllMocks();
  agents.resolve.mockResolvedValue(agent);
  frontendConfigs.findAll.mockResolvedValue([]);
  platformDefault('RAW_AND_PROCESSED');
});

describe('AsrAgentResolverService — capture', () => {
  it.each([
    ['RAW_AND_PROCESSED', { raw: true, processed: true }],
    ['RAW_ONLY', { raw: true, processed: false }],
    ['PROCESSED_ONLY', { raw: false, processed: true }],
    ['NONE', { raw: false, processed: false }],
  ])('a tenant on %s gets %j, whatever the platform default says', async (captureMode, capture) => {
    frontendConfigs.findAll.mockResolvedValue([{ captureMode }]);
    platformDefault(captureMode === 'NONE' ? 'RAW_AND_PROCESSED' : 'NONE');
    expect((await resolveSpec()).capture).toEqual(capture);
  });

  it('reads the config of the request tenant', async () => {
    await resolveSpec();
    expect(frontendConfigs.findAll).toHaveBeenCalledWith({ filters: { tenantId: TENANT } });
  });

  it('a tenant with no config row takes the platform default', async () => {
    platformDefault('PROCESSED_ONLY');
    expect((await resolveSpec()).capture).toEqual({ raw: false, processed: true });
  });

  it('a null captureMode is no opinion, so the platform default applies', async () => {
    frontendConfigs.findAll.mockResolvedValue([{ captureMode: null }]);
    platformDefault('RAW_ONLY');
    expect((await resolveSpec()).capture).toEqual({ raw: true, processed: false });
  });

  it('a config that cannot be read turns capture off and the session still resolves', async () => {
    frontendConfigs.findAll.mockRejectedValue(new Error('db down'));
    expect((await resolveSpec()).capture).toEqual({ raw: false, processed: false });
  });

  it('a platform default that cannot be read turns capture off', async () => {
    settings.resolveEffective.mockRejectedValue(new Error('settings down'));
    expect((await resolveSpec()).capture).toEqual({ raw: false, processed: false });
  });

  it('an unknown platform default turns capture off rather than guessing', async () => {
    platformDefault('EVERYTHING');
    expect((await resolveSpec()).capture).toEqual({ raw: false, processed: false });
  });

  it('reads the setting on every resolve, so a changed captureMode applies to the next session', async () => {
    const resolver = make();
    frontendConfigs.findAll.mockResolvedValueOnce([{ captureMode: 'RAW_ONLY' }]);
    expect((await resolver.resolve({ tenantId: TENANT, agentSlug: agent.slug })).spec.capture).toEqual({ raw: true, processed: false });
    frontendConfigs.findAll.mockResolvedValueOnce([{ captureMode: 'NONE' }]);
    expect((await resolver.resolve({ tenantId: TENANT, agentSlug: agent.slug })).spec.capture).toEqual({ raw: false, processed: false });
  });

  it('without the config plane wired the spec carries no capture at all', async () => {
    const spec = (await new AsrAgentResolverService(agents as never, gateOnlyCredentials() as never).resolve({ tenantId: TENANT, agentSlug: agent.slug })).spec;
    expect(spec).not.toHaveProperty('capture');
  });
});
