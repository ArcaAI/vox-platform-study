/**
 * TASK-1188 Phase 2 follow-up — the eligibility gate FAILS CLOSED when it is unwired (503
 * `ELIGIBILITY_GATE_UNAVAILABLE`). That is only safe to ship if every production composition WIRES
 * it, so this suite proves the wiring for the gateway (`AppModule`) and every worker root
 * (`NestFactory.createApplicationContext` in `*.main.ts`).
 *
 * The consumers inject the gate openers `@Optional()`, so Nest would NOT fail boot on a missing one:
 * the service would simply get `undefined` and refuse every model at runtime. This test closes that
 * hole by applying Nest's own visibility rule to the real `@Module` metadata, without instantiating
 * anything (a real boot needs Postgres, Redis and Vault; same technique as
 * `model-publisher-module-graph.test.ts`). A token is visible to a module when the module provides
 * it, a module it imports exports it (directly or by re-exporting a module), or a `@Global()` module
 * in the graph exports it.
 *
 * For every module in each graph that PROVIDES a gate consumer, the tokens that consumer opens the
 * gate with must be visible there, and the two openers' own modules must see the repositories the
 * gate reads (the engine registry included).
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { InferenceEngineRepository, AiModelRepository, AiProviderConnectionRepository, TenantAiOptOutRepository, TenantRepository } from '@arcaai/domains';
import {
  AgentInvocationService,
  AiRoutingPolicyService,
  AsrAgentResolverService,
  EncounterKeyFindingsService,
  GuardrailModelSelectionService,
  GuardrailPolicyService,
  HarnessInternalService,
  HarnessPolicyService,
  IAiRoutingPolicyService,
  LiveDocumentationService,
  ProviderCredentialResolver,
  SummaryService,
  TextAgentResolverService,
  TtsAgentResolverService,
} from '@arcaai/applications';
import { AiInferenceController } from '../../ai-inference/ai-inference.controller';

type Token = unknown;
interface ModuleNode {
  cls: object;
  providers: Set<Token>;
  controllers: Set<Token>;
  imports: unknown[];
  exports: unknown[];
  global: boolean;
}

const tokenOf = (provider: unknown): Token =>
  typeof provider === 'function' ? provider : ((provider as { provide?: unknown } | null)?.provide ?? provider);

async function unwrap(entry: unknown): Promise<unknown> {
  let mod = await entry;
  if (mod && typeof mod === 'object' && 'forwardRef' in mod) mod = (mod as { forwardRef: () => unknown }).forwardRef();
  return mod;
}

const isDynamic = (mod: unknown): mod is { module: object } & Record<string, unknown> =>
  typeof mod === 'object' && mod !== null && 'module' in mod;

const isModule = (mod: unknown): boolean =>
  isDynamic(mod) || (typeof mod === 'function' && ['imports', 'providers', 'exports', 'controllers'].some((k) => Reflect.hasMetadata(k, mod)));

/** One node per module CLASS; a dynamic registration's providers/exports/imports are merged in. */
async function collectGraph(root: unknown): Promise<Map<object, ModuleNode>> {
  const nodes = new Map<object, ModuleNode>();
  const seen = new Set<unknown>();
  const visit = async (entry: unknown): Promise<void> => {
    const mod = await unwrap(entry);
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    const cls = (isDynamic(mod) ? mod.module : mod) as object;
    const meta = (key: string) => (Reflect.getMetadata(key, cls) as unknown[] | undefined) ?? [];
    const dyn = (key: string) => (isDynamic(mod) ? ((mod[key] as unknown[] | undefined) ?? []) : []);
    const node = nodes.get(cls) ?? {
      cls,
      providers: new Set<Token>(),
      controllers: new Set<Token>(),
      imports: [],
      exports: [],
      global: Reflect.getMetadata('__module:global__', cls) === true,
    };
    nodes.set(cls, node);
    for (const p of [...meta('providers'), ...dyn('providers')]) node.providers.add(tokenOf(p));
    for (const c of [...meta('controllers'), ...dyn('controllers')]) node.controllers.add(c);
    if (isDynamic(mod) && mod.global === true) node.global = true;
    const imports = [...meta('imports'), ...dyn('imports')];
    node.imports.push(...imports);
    node.exports.push(...meta('exports'), ...dyn('exports'));
    if (isDynamic(mod)) await visit(cls);
    for (const imported of imports) await visit(imported);
  };
  await visit(root);
  return nodes;
}

async function exportedBy(nodes: Map<object, ModuleNode>, entry: unknown, guard = new Set<object>()): Promise<Set<Token>> {
  const mod = await unwrap(entry);
  const cls = (isDynamic(mod) ? mod.module : mod) as object;
  const node = nodes.get(cls);
  const out = new Set<Token>();
  if (!node || guard.has(cls)) return out;
  guard.add(cls);
  for (const exported of node.exports) {
    const target = await unwrap(exported);
    if (isModule(target)) for (const token of await exportedBy(nodes, target, guard)) out.add(token);
    else out.add(tokenOf(target));
  }
  return out;
}

async function visibleIn(nodes: Map<object, ModuleNode>, node: ModuleNode, token: Token): Promise<boolean> {
  if (node.providers.has(token)) return true;
  for (const imported of node.imports) if ((await exportedBy(nodes, imported)).has(token)) return true;
  for (const other of nodes.values()) if (other.global && (await exportedBy(nodes, other.cls)).has(token)) return true;
  return false;
}

/** Each gate consumer, and the tokens it opens a gate with (all injected `@Optional()`). */
const CONSUMERS: Array<{ consumer: Token; name: string; needs: Array<{ token: Token; name: string }> }> = [
  { consumer: TextAgentResolverService, name: 'TextAgentResolverService', needs: [{ token: ProviderCredentialResolver, name: 'ProviderCredentialResolver' }] },
  { consumer: TtsAgentResolverService, name: 'TtsAgentResolverService', needs: [{ token: ProviderCredentialResolver, name: 'ProviderCredentialResolver' }] },
  { consumer: AsrAgentResolverService, name: 'AsrAgentResolverService', needs: [{ token: ProviderCredentialResolver, name: 'ProviderCredentialResolver' }] },
  { consumer: AgentInvocationService, name: 'AgentInvocationService', needs: [{ token: TextAgentResolverService, name: 'TextAgentResolverService' }] },
  {
    consumer: HarnessInternalService,
    name: 'HarnessInternalService',
    needs: [
      { token: ProviderCredentialResolver, name: 'ProviderCredentialResolver' },
      { token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' },
    ],
  },
  { consumer: LiveDocumentationService, name: 'LiveDocumentationService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: SummaryService, name: 'SummaryService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: EncounterKeyFindingsService, name: 'EncounterKeyFindingsService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: HarnessPolicyService, name: 'HarnessPolicyService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: GuardrailModelSelectionService, name: 'GuardrailModelSelectionService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: GuardrailPolicyService, name: 'GuardrailPolicyService', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
  { consumer: AiInferenceController, name: 'AiInferenceController', needs: [{ token: IAiRoutingPolicyService, name: 'IAiRoutingPolicyService' }] },
];

/** The two gate openers and what each must see to open a gate (engine registry included). */
const OPENERS: Array<{ opener: Token; name: string; needs: Array<{ token: Token; name: string }> }> = [
  {
    opener: ProviderCredentialResolver,
    name: 'ProviderCredentialResolver',
    needs: [
      { token: AiProviderConnectionRepository, name: 'AiProviderConnectionRepository' },
      { token: TenantRepository, name: 'TenantRepository' },
      { token: TenantAiOptOutRepository, name: 'TenantAiOptOutRepository' },
      { token: AiModelRepository, name: 'AiModelRepository' },
      { token: InferenceEngineRepository, name: 'InferenceEngineRepository' },
    ],
  },
  { opener: AiRoutingPolicyService, name: 'AiRoutingPolicyService', needs: [{ token: InferenceEngineRepository, name: 'InferenceEngineRepository' }] },
];

const ROOTS: Array<[string, () => Promise<unknown>]> = [
  ['AppModule (hope-api)', async () => (await import('../../../app.module')).AppModule],
  ['CheckpointWorkerModule', async () => (await import('../../../checkpoint-worker/checkpoint-worker.module')).CheckpointWorkerModule],
  ['ModelPublisherWorkerModule', async () => (await import('../../../model-publisher/model-publisher-worker.module')).ModelPublisherWorkerModule],
  ['RecordingBackfillWorkerModule', async () => (await import('../../../recording-backfill/recording-backfill-worker.module')).RecordingBackfillWorkerModule],
  ['RecordingCleanupWorkerModule', async () => (await import('../../../recording-cleanup/recording-cleanup-worker.module')).RecordingCleanupWorkerModule],
];

/** Every (module, consumer, missing token) where a consumer would be constructed with an unwired opener. */
async function unwiredIn(root: unknown): Promise<{ hosting: string[]; gaps: string[] }> {
  const nodes = await collectGraph(root);
  const hosting: string[] = [];
  const gaps: string[] = [];
  for (const node of nodes.values()) {
    const name = (node.cls as { name?: string }).name ?? 'anonymous';
    for (const { consumer, name: consumerName, needs } of CONSUMERS) {
      if (!node.providers.has(consumer) && !node.controllers.has(consumer)) continue;
      hosting.push(`${name}:${consumerName}`);
      for (const need of needs) if (!(await visibleIn(nodes, node, need.token))) gaps.push(`${name} → ${consumerName} cannot see ${need.name}`);
    }
    for (const { opener, name: openerName, needs } of OPENERS) {
      if (!node.providers.has(opener)) continue;
      for (const need of needs) if (!(await visibleIn(nodes, node, need.token))) gaps.push(`${name} → ${openerName} cannot see ${need.name}`);
    }
  }
  return { hosting, gaps };
}

describe('TASK-1188 — every production composition wires the eligibility gate it now fails closed without', () => {
  it.each(ROOTS)('%s: no gate consumer is hosted where its opener (or the opener’s repositories) is invisible', async (_label, load) => {
    const { gaps } = await unwiredIn(await load());
    expect(gaps).toEqual([]);
  }, 120_000);

  it('AppModule hosts every gate consumer (so the check above actually covered each one)', async () => {
    const { hosting } = await unwiredIn((await import('../../../app.module')).AppModule);
    const hosted = new Set(hosting.map((entry) => entry.split(':')[1]));
    expect([...CONSUMERS.map((c) => c.name)].filter((name) => !hosted.has(name))).toEqual([]);
  }, 120_000);

  it('the visibility rule is not vacuous: a consumer module that does not import the opener is reported', async () => {
    const { Module } = await import('@nestjs/common');
    @Module({ providers: [TextAgentResolverService] })
    class Orphan {}
    @Module({ imports: [Orphan] })
    class Root {}
    const { gaps } = await unwiredIn(Root);
    expect(gaps).toEqual(['Orphan → TextAgentResolverService cannot see ProviderCredentialResolver']);
  });
});
