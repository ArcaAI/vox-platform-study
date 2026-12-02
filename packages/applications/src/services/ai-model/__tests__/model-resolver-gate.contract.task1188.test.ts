/**
 * TASK-1188 J1 (C-5) — CONTRACT: every model resolver consults the eligibility gate.
 *
 * `RESOLVERS` lists every class method / function that picks a model for inference, with the gate it
 * holds (`tenant` = the full gate; `platform-task` = engine registration and health only) and what it
 * does with a refusal (`refused` = fails closed; `skipped` = the candidate is passed over). Each runnable
 * entry is driven twice: under a gate that refuses EVERYTHING it must refuse or skip, and under a gate
 * that admits everything it must serve (so a fixture that breaks cannot pass for a refusal).
 *
 * The SCAN at the bottom makes an unlisted resolver detectable: every non-test source file in
 * `packages/applications/src` and `apps/api/src` that calls a model-selection entry point (a routing
 * election read, the SYSTEM task-model seam, or the agent primary-model pick) must appear here, either
 * as a resolver or in `NOT_A_SELECTION` with the reason it picks no model for inference. Adding a
 * resolver without listing it fails this test.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ModelTaskType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { TenantModelGate, emptyTenantAvailability, type GateModel, type ModelGateCheck } from '../model-availability';
import type { ProviderService } from '../../ai-provider-connection/constants';
import { admitFallbackModel, admitSelectedModel, resolveTaskDefaultModels } from '../../agent/inference-chain';
import { resolveNerModelInjection, resolveNerModelSelection, resolveSystemTaskModel } from '../../consultation/shared/resolveNerModelSelection';
import { HarnessInternalService } from '../../consultation/harness/harness-internal.service';
import { HarnessPolicyService } from '../../harness-policy/harness-policy.service';
import { GuardrailModelSelectionService } from '../../guardrail-policy/guardrail-model-selection.service';
import { GuardrailPolicyService } from '../../guardrail-policy/guardrail-policy.service';

const REPO = resolve(__dirname, '../../../../../..');
const APPS = 'packages/applications/src/services';

type Outcome = 'served' | 'refused' | 'skipped' | 'unwired';
type Gate = ModelGateCheck & { check: ReturnType<typeof vi.fn> };
/** `null` = the gate is not wired (DI null, or an opener that returns nothing). */
type GateArg = Gate | null;

const refuseAll = (): Gate => ({ check: vi.fn(async () => ({ available: false, reason: 'ENGINE_NOT_REGISTERED' })) }) as Gate;
const admitAll = (): Gate => ({ check: vi.fn(async () => ({ available: true })) }) as Gate;
/**
 * TASK-1188 C-3 — the REAL tenant gate, for a tenant the candidate's serving connection (`c-engine`)
 * is not published to. A resolver (or a gate) that skips the publish check serves under it.
 */
const unpublishedGate = (): Gate => {
  const base = emptyTenantAvailability('tenant-a');
  const real = new TenantModelGate(
    { ...base, tenantPlan: 'ENTERPRISE', publish: { ...base.publish, unpublishedConnectionIds: new Set(['c-engine']) } },
    { builtInsBySlug: async () => new Map() },
  );
  return {
    check: vi.fn((m: GateModel, s: ProviderService | null) => real.check(m, s)),
    prefetch: (ms: readonly GateModel[], s?: ProviderService | null) => real.prefetch(ms, s ?? null),
  } as Gate;
};
/**
 * TASK-1188 C-4 — the REAL tenant gate, for a tenant whose monthly spend cap on the candidate's SYSTEM
 * serving connection (`c-engine`) is reached. A resolver (or a gate) that skips the cap check serves
 * under it.
 */
const spendCappedGate = (): Gate => {
  const base = emptyTenantAvailability('tenant-a');
  const real = new TenantModelGate(
    { ...base, tenantPlan: 'ENTERPRISE', spendCaps: { cappedConnectionIds: new Set(['c-engine']), cappedProviderKeys: new Set() } },
    { builtInsBySlug: async () => new Map() },
  );
  return {
    check: vi.fn((m: GateModel, s: ProviderService | null) => real.check(m, s)),
    prefetch: (ms: readonly GateModel[], s?: ProviderService | null) => real.prefetch(ms, s ?? null),
  } as Gate;
};
const quietLogger = { warn: vi.fn(), log: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;

/** A SYSTEM model served on an engine connection (what the platform-task gate is asked about). */
const model = (over: Record<string, unknown> = {}): any => ({
  id: 'm-1',
  slug: 'lms-model',
  tenantId: SYSTEM_TENANT_ID,
  provider: 'openai-compatible',
  sourceConnectionId: 'c-engine',
  sourceUri: 'org/model',
  taskType: ModelTaskType.TEXT_GENERATION,
  limitedToPlans: [],
  metaData: {},
  ...over,
});

/** The routing reader a platform-task resolver holds: the SYSTEM election, and the gate it opens. */
const routingFor = (gate: GateArg, elected: unknown = model()) => ({
  resolveDefault: vi.fn(async () => ({ model: elected, policy: elected ? { id: 'p-1', modelId: (elected as { id: string }).id } : null })),
  openPlatformTaskGate: vi.fn(async () => gate),
});
const cls = () => {
  const store = new Map<string, unknown>([
    ['user', { id: 'admin', roles: ['SUPER_ADMIN'] }],
    ['tenantId', null],
  ]);
  return {
    run: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    set: vi.fn((k: string, v: unknown) => store.set(k, v)),
    get: vi.fn((k: string) => store.get(k)),
  };
};

/** `refused` when the call threw with the gate's reason as its code; `unwired` when it threw because no gate is wired. */
async function outcomeOfThrow(work: () => Promise<unknown>, onValue: (value: unknown) => Outcome = () => 'served'): Promise<Outcome> {
  try {
    return onValue(await work());
  } catch (error) {
    const body = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string; reason?: string } | undefined;
    if (body?.code === 'ENGINE_NOT_REGISTERED' || body?.reason === 'ENGINE_NOT_REGISTERED') return 'refused';
    if (body?.code === 'MODEL_NOT_PUBLISHED' && body?.reason === 'NOT_PUBLISHED') return 'refused';
    if (body?.code === 'SPEND_CAP_REACHED' && body?.reason === 'SPEND_CAP_REACHED') return 'refused';
    if (body?.code === 'ELIGIBILITY_GATE_UNAVAILABLE') {
      expect((error as { getStatus?: () => number }).getStatus?.()).toBe(503);
      return 'unwired';
    }
    throw error;
  }
}

function guardSelection(gate: GateArg) {
  const judge = model({
    id: 'granite',
    slug: 'granite',
    provider: 'lm-studio',
    sourceConnectionId: null,
    taskType: ModelTaskType.GUARDRAIL,
    servedBy: 'lmstudio',
    wireModelId: 'granite',
    observedMemoryMb: 1,
    metaData: { judge: { protocol: 'criteria_json', lanes: ['injection_judge'] } },
  });
  const routing = {
    ...routingFor(gate, null),
    resolveDefault: vi.fn(async () => ({ model: null, policy: null })),
  };
  const policy = { electTaskModel: vi.fn(async () => true), writeModelThreshold: vi.fn(), publishInvalidation: vi.fn(async () => undefined) };
  const service = new GuardrailModelSelectionService(
    { findAll: vi.fn(async () => [judge]) } as never,
    { count: vi.fn(async () => 0) } as never,
    { create: vi.fn(async (e: unknown) => e), findLatestByKey: vi.fn(async () => null) } as never,
    routing as never,
    policy as never,
    { posture: vi.fn(async () => ({ directions: {}, summary: {}, checks: [] })) } as never,
    { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work('tx')) } as never,
    {} as never,
    {} as never,
    { setex: vi.fn(), exists: vi.fn(async () => false) } as never,
    { getLifecycleStates: vi.fn(async () => ({ services: [] })) } as never,
    { emit: vi.fn() } as never,
    cls() as never,
  );
  return { service, policy };
}

interface ResolverEntry {
  name: string;
  file: string;
  gate: 'tenant' | 'platform-task';
  onRefusal: 'refused' | 'skipped';
  run?: (gate: GateArg) => Promise<Outcome>;
  /**
   * What the resolver does when the gate is NOT wired. Default `unwired`: it fails closed with the
   * 503 `ELIGIBILITY_GATE_UNAVAILABLE`, never admitting a model it could not check. A best-effort
   * resolver that already degrades on any fault states its own outcome.
   */
  onUnwired?: Outcome;
  /** A resolver whose DI is too wide to construct here: the test file that drives it under a refusing gate. */
  provenBy?: string;
  /** The `provenBy` file also drives the resolver with NO gate wired and expects the 503. */
  provesUnwired?: boolean;
}

const RESOLVERS: ResolverEntry[] = [
  // ── platform-task (engine registration and health only) ──────────────────────
  {
    name: 'resolveSystemTaskModel (the SYSTEM task-model seam)',
    file: `${APPS}/consultation/shared/resolveNerModelSelection.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: (gate) => outcomeOfThrow(() => resolveSystemTaskModel(routingFor(gate) as never, cls() as never, quietLogger, 'nlp.ner')),
  },
  {
    name: 'resolveNerModelSelection (live NER tool, live hygiene)',
    file: `${APPS}/consultation/shared/resolveNerModelSelection.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: (gate) => outcomeOfThrow(() => resolveNerModelSelection(routingFor(gate) as never, cls() as never, quietLogger)),
  },
  {
    name: 'resolveNerModelInjection (summary extract-entities)',
    file: `${APPS}/consultation/shared/resolveNerModelSelection.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: (gate) => outcomeOfThrow(() => resolveNerModelInjection(routingFor(gate) as never, cls() as never, quietLogger)),
  },
  {
    name: 'HarnessInternalService.resolveTaskModel (harness worker fixed-task model)',
    file: `${APPS}/consultation/harness/harness-internal.service.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: (gate) => {
      const service = Object.assign(Object.create(HarnessInternalService.prototype), {
        routingPolicies: routingFor(gate),
        cls: cls(),
        logger: quietLogger,
      }) as HarnessInternalService;
      return outcomeOfThrow(() => service.resolveTaskModel('nlp.ner', 'tenant-a'));
    },
  },
  {
    name: 'HarnessInternalService.resolveRegistryModel (harness node by-slug model)',
    file: `${APPS}/consultation/harness/harness-internal.service.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    run: (gate) => {
      const service = Object.assign(Object.create(HarnessInternalService.prototype), {
        aiModelRepository: { findBySlug: vi.fn(async (tenantId: string) => (tenantId === SYSTEM_TENANT_ID ? model() : null)) },
        modelGates: { availabilityFor: vi.fn(async () => gate) },
        cls: cls(),
        logger: quietLogger,
      }) as HarnessInternalService;
      return outcomeOfThrow(() => service.resolveRegistryModel('lms-model', 'tenant-a'));
    },
  },
  {
    name: 'HarnessPolicyService.resolveJudgeSelection (harness.judge)',
    file: `${APPS}/harness-policy/harness-policy.service.ts`,
    gate: 'platform-task',
    onRefusal: 'skipped',
    // Best-effort by design: any lookup fault yields no judge (the harness's own default applies).
    onUnwired: 'skipped',
    run: async (gate) => {
      const service = Object.assign(Object.create(HarnessPolicyService.prototype), {
        routingPolicies: routingFor(gate, model({ provider: 'lm-studio' })),
        logger: quietLogger,
      }) as unknown as { resolveJudgeSelection(tenantId?: string): Promise<{ judgeModel: string | null }> };
      const selection = await service.resolveJudgeSelection('tenant-a');
      return selection.judgeModel ? 'served' : 'skipped';
    },
  },
  {
    name: 'GuardrailModelSelectionService.apply / test / restore (guard model election)',
    file: `${APPS}/guardrail-policy/guardrail-model-selection.service.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: async (gate) => {
      const { service, policy } = guardSelection(gate);
      const outcome = await outcomeOfThrow(() =>
        service.apply({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'granite' }], reason: 'r', confirmUntested: true } as never),
      );
      if (outcome === 'refused') expect(policy.electTaskModel).not.toHaveBeenCalled();
      return outcome;
    },
  },
  {
    name: 'GuardrailPolicyService.updateJudgeLanes (judge lane election)',
    file: `${APPS}/guardrail-policy/guardrail-policy.service.ts`,
    gate: 'platform-task',
    onRefusal: 'refused',
    run: async (gate) => {
      const judge = model({
        id: 'granite',
        taskType: ModelTaskType.GUARDRAIL,
        metaData: { judge: { protocol: 'criteria_json', lanes: ['injection_judge'] } },
      });
      const elect = vi.fn(async () => false);
      const service = Object.assign(Object.create(GuardrailPolicyService.prototype), {
        routing: routingFor(gate),
        aiModels: { findByIdOrNull: vi.fn(async () => judge) },
        assertPlatformAdmin: () => undefined,
        electTaskModel: elect,
        buildLanes: async () => ({ lanes: [] }),
      }) as GuardrailPolicyService;
      const outcome = await outcomeOfThrow(() =>
        service.updateJudgeLanes({ selections: [{ lane: 'injection_judge', modelId: 'granite' }] } as never),
      );
      if (outcome === 'refused') expect(elect).not.toHaveBeenCalled();
      return outcome;
    },
  },
  {
    name: 'AiInferenceController nlp.* elections (/text-analyses entities, diagnosis, topic, intent)',
    file: 'apps/api/src/modules/ai-inference/ai-inference.controller.ts',
    gate: 'platform-task',
    onRefusal: 'refused',
    provenBy: 'apps/api/src/modules/ai-inference/__tests__/ai-inference.platform-task-gate.task1188.test.ts',
  },
  // ── tenant (the full gate: plan, opt-outs, suspension, engine) ───────────────
  {
    name: 'resolveTaskDefaultModels (tenant + platform task-default tiers)',
    file: `${APPS}/agent/inference-chain.ts`,
    gate: 'tenant',
    onRefusal: 'skipped',
    run: async (gate) => {
      const routing = {
        resolveDefault: vi.fn(),
        resolveOrderedDefaults: vi.fn(async (_t: string, _k: string, { tier }: { tier: string }) => ({
          source: tier === 'tenant' ? 'tenant' : 'system',
          models: [model({ id: `m-${tier}`, slug: `m-${tier}` })],
        })),
      };
      return outcomeOfThrow(
        () => resolveTaskDefaultModels(routing as never, 'tenant-a', 'text.generation', quietLogger, { gate: gate as never, service: 'llm' }),
        (defaults) => ((defaults as unknown[]).length > 0 ? 'served' : 'skipped'),
      );
    },
  },
  {
    name: 'admitSelectedModel, autoSwitch off (the selected model of every chain)',
    file: `${APPS}/agent/inference-chain.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    run: (gate) => outcomeOfThrow(() => admitSelectedModel(gate as never, model(), 'llm', false, { tenantId: 'tenant-a', agentSlug: 'a' }, quietLogger)),
  },
  {
    name: 'admitSelectedModel, autoSwitch on',
    file: `${APPS}/agent/inference-chain.ts`,
    gate: 'tenant',
    onRefusal: 'skipped',
    run: (gate) =>
      outcomeOfThrow(
        () => admitSelectedModel(gate as never, model(), 'llm', true, { tenantId: 'tenant-a', agentSlug: 'a' }, quietLogger),
        (admitted) => (admitted ? 'served' : 'skipped'),
      ),
  },
  {
    name: 'admitFallbackModel (the agent fallback chain)',
    file: `${APPS}/agent/inference-chain.ts`,
    gate: 'tenant',
    onRefusal: 'skipped',
    run: (gate) =>
      outcomeOfThrow(
        () => admitFallbackModel(gate as never, model(), 'llm', { tenantId: 'tenant-a', agentSlug: 'a', kind: 'model' }, quietLogger),
        (admitted) => (admitted ? 'served' : 'skipped'),
      ),
  },
  {
    name: 'TextAgentResolverService.resolve / resolveFromAgent / admitPrimary',
    file: `${APPS}/agent/text-agent-resolver.service.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    provenBy: `${APPS}/agent/__tests__/text-agent-resolver.availability.task1166.test.ts`,
    provesUnwired: true,
  },
  {
    name: 'AgentInvocationService.walkTextChain (agent invoke primary)',
    file: `${APPS}/agent/agent-invocation.service.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    provenBy: `${APPS}/agent/__tests__/agent-invocation.chain.task1150.test.ts`,
    provesUnwired: true,
  },
  {
    name: 'TtsAgentResolverService',
    file: `${APPS}/agent/tts-agent-resolver.service.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    provenBy: `${APPS}/agent/__tests__/tts-agent-resolver.availability.task1166.test.ts`,
    provesUnwired: true,
  },
  {
    name: 'AsrAgentResolverService',
    file: `${APPS}/stt/agent-resolver/asr-agent-resolver.service.ts`,
    gate: 'tenant',
    onRefusal: 'refused',
    provenBy: `${APPS}/stt/agent-resolver/__tests__/asr-agent-resolver.availability.task1166.test.ts`,
    provesUnwired: true,
  },
];

/**
 * Files that call a selection entry point but pick no model for inference, and why. A file here is
 * re-read by the scan, so an entry that stops matching is stale and fails the test too.
 */
const NOT_A_SELECTION: Array<{ file: string; why: string }> = [
  {
    file: `${APPS}/workflow-definition/workflow-definition.service.ts`,
    why: 'publish-time check that a referenced task key HAS an election; runs nothing',
  },
  { file: `${APPS}/model-residency/services-overview/services-overview.service.ts`, why: 'platform-admin overview: displays the elected model' },
  { file: `${APPS}/guardrail-policy/guardrail-monitoring.service.ts`, why: 'posture display: which model each guard task elects' },
  { file: `${APPS}/guardrail-policy/guard-model-test-lease.service.ts`, why: 'lease bookkeeping: is the tested model still elected' },
  { file: `${APPS}/effective-config/effective-config.service.ts`, why: 'effective-config display' },
  {
    file: `${APPS}/consultation/key-findings/encounter-key-findings.service.ts`,
    why: 'reads the nlp.ner row hygiene METADATA via resolveSystemTaskModel (gated); runs no inference',
  },
  { file: `${APPS}/agent/agent-wire-model.ts`, why: 'projects the wire id of an agent already resolved (and gated) elsewhere' },
  { file: `${APPS}/agent/text-generation-spec.ts`, why: 'defines primaryModelOf, a projection of a resolved agent' },
  { file: `${APPS}/agent/tts-spec.ts`, why: 'defines primaryTtsModelOf, a projection of a resolved agent' },
  { file: 'apps/api/src/modules/streaming/text-proxy.controller.ts', why: 'guardrail provider listing: marks the elected default in a picker' },
];

/**
 * Every model-selection entry point a resolver is built on: a routing election read, the SYSTEM
 * task-model seam, the agent primary-model picks, and opening the tenant gate (the agent-plane
 * resolvers, which pick from an agent's own chain).
 */
const SELECTION_CALL =
  /\.resolveDefault\(|\.resolveOrderedDefaults\(|\bresolveSystemTaskModel\(|\bresolveNerModel(?:Selection|Injection)\(|\bprimaryModelOf\(|\bprimaryTtsModelOf\(|\bopenModelGate\(/;
/** Files that call the NER seam only through `resolveNerModelSelection` / `resolveNerModelInjection` (gated in the seam). */
const SEAM_CALLERS = [
  `${APPS}/consultation/live-documentation/live-documentation.service.ts`,
  `${APPS}/consultation/live-documentation/live-tool-registry.ts`,
  `${APPS}/consultation/summary/summary.service.ts`,
];

function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '__tests__' || name === 'dist') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(name)) out.push(relative(REPO, path));
    }
  };
  walk(resolve(REPO, root));
  return out;
}

describe('TASK-1188 J1 contract — every model resolver consults the gate', () => {
  for (const entry of RESOLVERS.filter((e) => e.run)) {
    it(`${entry.name}: ${entry.onRefusal} under a refusing ${entry.gate} gate, served under an admitting one`, async () => {
      const refusing = refuseAll();
      expect(await entry.run!(refusing)).toBe(entry.onRefusal);
      expect(refusing.check).toHaveBeenCalled();
      expect(await entry.run!(admitAll())).toBe('served');
    });
  }

  // TASK-1188 C-3 — every TENANT-gate resolver refuses (or skips) a candidate NOT_PUBLISHED to the
  // tenant, judged by the real gate; a platform-task gate never refuses on publish grounds.
  for (const entry of RESOLVERS.filter((e) => e.run && e.gate === 'tenant')) {
    it(`${entry.name}: ${entry.onRefusal} when the candidate is NOT_PUBLISHED to the tenant (real gate)`, async () => {
      const gate = unpublishedGate();
      expect(await entry.run!(gate)).toBe(entry.onRefusal);
      expect(gate.check).toHaveBeenCalled();
    });
  }

  // TASK-1188 C-4 — every TENANT-gate resolver refuses (autoSwitch off) or skips (the chain falls
  // through) a platform-funded candidate whose spend cap is reached, judged by the real gate.
  for (const entry of RESOLVERS.filter((e) => e.run && e.gate === 'tenant')) {
    it(`${entry.name}: ${entry.onRefusal} when the candidate's platform spend cap is reached (real gate)`, async () => {
      const gate = spendCappedGate();
      expect(await entry.run!(gate)).toBe(entry.onRefusal);
      expect(gate.check).toHaveBeenCalled();
    });
  }

  // TASK-1188 C-4 — a platform-task resolver is never refused on cap grounds: the platform pays for its
  // own tasks, and its gate holds no tenant (C-5 `platform-task` mode).
  for (const entry of RESOLVERS.filter((e) => e.run && e.gate === 'platform-task' && e.onRefusal === 'refused')) {
    it(`${entry.name}: a platform-task gate serves whatever the tenant's caps say`, async () => {
      const real = TenantModelGate.forPlatformTask(null);
      const gate = { check: vi.fn((m: GateModel, s: ProviderService | null) => real.check(m, s)) } as Gate;
      expect(await entry.run!(gate)).toBe('served');
    });
  }

  // TASK-1188 Phase 2 follow-up — an unwired gate (DI null) used to admit everything.
  for (const entry of RESOLVERS.filter((e) => e.run)) {
    it(`${entry.name}: ${entry.onUnwired ?? 'unwired (503 ELIGIBILITY_GATE_UNAVAILABLE)'} when no gate is wired`, async () => {
      expect(await entry.run!(null)).toBe(entry.onUnwired ?? 'unwired');
    });
  }

  for (const entry of RESOLVERS.filter((e) => e.provenBy)) {
    it(`${entry.name}: proven under a refusing gate by ${entry.provenBy}`, () => {
      const path = resolve(REPO, entry.provenBy!);
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path, 'utf8')).toMatch(/available: false/);
      if (entry.provesUnwired) expect(readFileSync(path, 'utf8')).toMatch(/ELIGIBILITY_GATE_UNAVAILABLE/);
    });
  }

  it('SCAN: every source file calling a model-selection entry point is listed (resolver, seam caller, or not a selection)', () => {
    const listed = new Set([...RESOLVERS.map((e) => e.file), ...NOT_A_SELECTION.map((e) => e.file), ...SEAM_CALLERS]);
    const calling = [...sourceFiles('packages/applications/src'), ...sourceFiles('apps/api/src')].filter((file) =>
      SELECTION_CALL.test(readFileSync(resolve(REPO, file), 'utf8')),
    );
    expect(calling.length).toBeGreaterThan(10);
    expect(calling.filter((file) => !listed.has(file))).toEqual([]);
    // No stale entry: everything listed still exists and still calls an entry point.
    expect([...listed].filter((file) => !calling.includes(file))).toEqual([]);
  });
});
