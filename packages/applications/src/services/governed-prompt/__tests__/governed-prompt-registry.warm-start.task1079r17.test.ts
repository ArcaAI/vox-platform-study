/**
 * TASK-1079 r17 (lane G, owner decision D3b) — the screened-prompt store is warm BEFORE traffic.
 *
 * Rule R1 stays: a never-screened published prompt is NOT governed. What changes is how fast the store
 * fills after a reseed, and how gently:
 *  - the boot backfill starts at once unless `governedPrompt.backfillInitialDelayMs` says otherwise;
 *  - the sources the LIVE consultation path uses (pre-summary, running note, finalization, fact ledger —
 *    named by `capability:*` agent tags, plus the templates those agents pin) are screened first;
 *  - the pass is throttled by settings (`backfillConcurrency`, `backfillSpacingMs`) so a burst of
 *    published sources never saturates guardrail / NLP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../../settings-registry/registry';
import { GovernedPromptRegistryService } from '../governed-prompt-registry.service';

const TENANT = '7a000000-0000-0000-0000-000000000001';
const allow = { decision: 'allow', reasons: [], undetermined: false, piiRegions: new Set<string>() };

type AgentRow = { id: string; tenantId: string; slug: string; tags: string[]; compiledConfig: unknown };
const inlineAgent = (id: string, tags: string[], body: string): AgentRow => ({
  id,
  tenantId: TENANT,
  slug: `slug-${id}`,
  tags,
  compiledConfig: { resolvedPrompt: { source: 'inline', content: body } },
});
const templateAgent = (id: string, tags: string[], templateId: string): AgentRow => ({
  id,
  tenantId: TENANT,
  slug: `slug-${id}`,
  tags,
  compiledConfig: { resolvedPrompt: { source: 'template', promptTemplateId: templateId, promptVersionNumber: 1, content: `Agent ${id} pinned body.` } },
});

function makeHarness(opts: { settings?: Record<string, unknown>; agents?: AgentRow[]; versions?: unknown[] } = {}) {
  const repository = {
    findVerdicts: vi.fn(async () => []),
    findPassing: vi.fn(async () => [] as Array<{ digest: string }>),
    upsertVerdict: vi.fn(async (input: Record<string, unknown>) => ({ id: 'row', version: 1, ...input })),
    findPublishedAgentSources: vi.fn(async () => (opts.agents ?? []) as unknown[]),
    findApprovedVersionSources: vi.fn(async () => (opts.versions ?? []) as unknown[]),
  };
  const screened: string[] = [];
  let inFlight = 0;
  let peak = 0;
  const client = {
    screenRegions: vi.fn(async (_tenant: string, regions: Array<{ text: string }>): Promise<unknown> => {
      screened.push(regions[0]!.text);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return allow;
    }),
    validateMedicalScope: vi.fn(async (): Promise<unknown> => ({ isMedical: true, offScopeRegions: [] })),
    fetchPolicyVersion: vi.fn(async () => 'pv-1' as string | null),
  };
  const cls = { get: vi.fn(), run: vi.fn(async (work: () => unknown) => work()) };
  // The periodic self-heal probe is off: these tests watch the boot pass alone.
  const effective: Record<string, unknown> = { 'governedPrompt.reconcileIntervalMs': 0, ...(opts.settings ?? {}) };
  const appSettings = { getValueWithDefault: vi.fn((key: string, fallback: unknown) => effective[key] ?? fallback) };
  const service = new GovernedPromptRegistryService(
    repository as never,
    client as never,
    { emit: vi.fn() } as never,
    cls as never,
    appSettings as never,
  );
  return { service, repository, client, screened, peak: () => peak, appSettings };
}

describe('governed-prompt backfill warm start (TASK-1079 r17 D3b)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts at bootstrap with NO artificial delay when the setting is unset', async () => {
    const { service, client } = makeHarness({ agents: [inlineAgent('a1', ['capability:pre-summary'], 'Pre-summary body.')] });
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    await service.drainBackground();
  });

  it('still honours an explicit governedPrompt.backfillInitialDelayMs', async () => {
    const { service, client } = makeHarness({
      settings: { 'governedPrompt.backfillInitialDelayMs': 5000 },
      agents: [inlineAgent('a1', ['capability:pre-summary'], 'Pre-summary body.')],
    });
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(4999);
    expect(client.screenRegions).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20);
    await service.drainBackground();
  });

  it('screens the live-path agents, and the templates they pin, before everything else', async () => {
    const { service, screened } = makeHarness({
      settings: { 'governedPrompt.backfillSpacingMs': 0 },
      agents: [
        inlineAgent('other-1', ['capability:transcription'], 'Other agent one.'),
        inlineAgent('final', ['tier:tenant-authored', 'capability:finalization'], 'Finalization body.'),
        inlineAgent('other-2', [], 'Other agent two.'),
        templateAgent('presum', ['capability:pre-summary'], 'tpl-presum'),
        inlineAgent('running', ['capability:summarization'], 'Running note body.'),
      ],
      versions: [
        { id: 'v-other', tenantId: TENANT, promptTemplateId: 'tpl-other', content: 'Unrelated template.' },
        { id: 'v-presum', tenantId: TENANT, promptTemplateId: 'tpl-presum', content: 'Pre-summary template.' },
      ],
    });
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(20);
    await service.drainBackground();

    const index = (text: string) => screened.findIndex((entry) => entry.includes(text));
    const liveTexts = ['Agent presum pinned body.', 'Running note body.', 'Finalization body.', 'Pre-summary template.'];
    const coldTexts = ['Other agent one.', 'Other agent two.', 'Unrelated template.'];
    for (const live of liveTexts) expect(index(live), live).toBeGreaterThanOrEqual(0);
    for (const cold of coldTexts) expect(index(cold), cold).toBeGreaterThanOrEqual(0);
    expect(Math.max(...liveTexts.map(index))).toBeLessThan(Math.min(...coldTexts.map(index)));
  });

  it('the live-path capability list comes from governedPrompt.backfillPriorityCapabilities', async () => {
    const { service, screened } = makeHarness({
      settings: { 'governedPrompt.backfillSpacingMs': 0, 'governedPrompt.backfillPriorityCapabilities': ['transcription'] },
      agents: [inlineAgent('fin', ['capability:finalization'], 'Finalization body.'), inlineAgent('asr', ['capability:transcription'], 'Transcription body.')],
    });
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(20);
    await service.drainBackground();
    expect(screened[0]).toContain('Transcription body.');
  });

  it('spaces consecutive screens by governedPrompt.backfillSpacingMs', async () => {
    const { service, client } = makeHarness({
      settings: { 'governedPrompt.backfillSpacingMs': 1000 },
      agents: [inlineAgent('a1', [], 'One.'), inlineAgent('a2', [], 'Two.'), inlineAgent('a3', [], 'Three.')],
    });
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(10);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(900);
    expect(client.screenRegions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(110);
    expect(client.screenRegions).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1010);
    await service.drainBackground();
    expect(client.screenRegions).toHaveBeenCalledTimes(3);
  });

  it('bounds the sources in flight at governedPrompt.backfillConcurrency (default one)', async () => {
    const agents = ['a', 'b', 'c', 'd'].map((id) => inlineAgent(id, [], `Body ${id}.`));
    const single = makeHarness({ settings: { 'governedPrompt.backfillSpacingMs': 0 }, agents });
    single.service.onApplicationBootstrap();
    for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(20);
    await single.service.drainBackground();
    expect(single.peak()).toBe(1);

    const pair = makeHarness({ settings: { 'governedPrompt.backfillSpacingMs': 0, 'governedPrompt.backfillConcurrency': 2 }, agents });
    pair.service.onApplicationBootstrap();
    for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(20);
    await pair.service.drainBackground();
    expect(pair.peak()).toBe(2);
  });

  it('an already-governed source costs no spacing (nothing was sent to guardrail)', async () => {
    const { service, repository, client } = makeHarness({
      settings: { 'governedPrompt.backfillSpacingMs': 60_000 },
      agents: [inlineAgent('a1', [], 'One.'), inlineAgent('a2', [], 'Two.')],
    });
    repository.findPassing.mockImplementation((async (_tenant: string, digests: string[]) => digests.map((digest) => ({ digest }))) as never);
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(10);
    await service.drainBackground();
    expect(client.screenRegions).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('governed-prompt backfill settings are declared (TASK-1079 r17 D3b)', () => {
  const KEYS = [
    'governedPrompt.backfillConcurrency',
    'governedPrompt.backfillSpacingMs',
    'governedPrompt.backfillPriorityCapabilities',
  ];

  it.each(KEYS)('%s is a platform-only, open-to-default global-kv setting', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.get(key);
    expect(descriptor, key).toBeDefined();
    expect(descriptor).toMatchObject({ tier: 'global-kv', failMode: 'open-to-default', globalOnly: true, maxScope: 'system' });
  });

  it('the boot delay default is now 0 (start at once)', () => {
    expect(HOPE_SETTINGS_REGISTRY.get('governedPrompt.backfillInitialDelayMs')).toMatchObject({ default: 0 });
  });
});
