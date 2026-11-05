/**
 * TASK-1131 — what the registry adds for an explainable refusal and the audited override.
 *
 *  - AC-2: guardrail's optional `windows` / `off_scope_windows` reach a medical-scope finding.
 *  - AC-11: only a refusal whose every blocking finding is `medical_scope` can be overridden.
 *  - AC-13: an overridden body is PASS on the ledger, marked overridden, so runtime governs it; the row
 *    is keyed on the digest, so a changed text is screened afresh.
 */
import { describe, expect, it, vi } from 'vitest';
import { GovernedPromptVerdict } from '@arcaai/domains';
import { pieceDigest } from '../governed-pieces';
import { GovernedPromptRegistryService } from '../governed-prompt-registry.service';
import { GuardrailPromptScreenClient } from '../guardrail-prompt-screen.client';
import { isOverridableScreeningRefusal, type GovernedPieceInput, type GovernedScreeningResult } from '../IGovernedPromptRegistry';

const TENANT = '7a000000-0000-0000-0000-000000000001';
const allow = { decision: 'allow', reasons: [], undetermined: false, piiRegions: new Set<string>(), quasiRegions: new Set<string>() };
const piece = (text: string, sourceKey = 'body'): GovernedPieceInput => ({ kind: 'TEMPLATE_BODY', sourceType: 'PROMPT_VERSION', sourceId: 'tpl-1', sourceKey, text });

interface Row {
  digest: string;
  policyVersion: string;
  verdict: GovernedPromptVerdict;
  findings: unknown;
}

/** A ledger that behaves like the table: one row per (digest, policy version), so runtime can be exercised. */
function makeHarness() {
  const rows = new Map<string, Row>();
  const repository = {
    findPassing: vi.fn(async (_tenant: string, digests: readonly string[], policyVersion: string) =>
      [...rows.values()].filter((row) => digests.includes(row.digest) && row.policyVersion === policyVersion && row.verdict === GovernedPromptVerdict.PASS),
    ),
    findVerdicts: vi.fn(async (_tenant: string, digests: readonly string[]) => [...rows.values()].filter((row) => digests.includes(row.digest))),
    upsertVerdict: vi.fn(async (input: Row) => {
      rows.set(`${input.digest}|${input.policyVersion}`, input);
      return { id: 'row', version: 1, ...input };
    }),
    findPublishedAgentSources: vi.fn(async () => [] as unknown[]),
    findApprovedVersionSources: vi.fn(async () => [] as unknown[]),
  };
  const client = {
    screenRegions: vi.fn(async (): Promise<unknown> => allow),
    validateMedicalScope: vi.fn(async (...args: unknown[]): Promise<unknown> => ({
      isMedical: false,
      offScopeRegions: (args[1] as Array<{ key: string }>).map((region) => region.key),
      windows: 8,
      offScopeWindows: 1,
    })),
    fetchPolicyVersion: vi.fn(async () => 'pv-1' as string | null),
  };
  const events = { emit: vi.fn() };
  const store: Record<string, unknown> = { user: { id: 'admin-1' }, tenantId: TENANT };
  const cls = { get: vi.fn((key: string) => store[key]), run: vi.fn(async (work: () => unknown) => work()) };
  const appSettings = { getValueWithDefault: vi.fn((_name: string, fallback: unknown) => fallback) };
  const service = new GovernedPromptRegistryService(repository as never, client as never, events as never, cls as never, appSettings as never);
  return { service, repository, client, events, rows };
}

const finding = (code: string, over: Record<string, unknown> = {}) =>
  ({ code, pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: 'd', reason: 'r', ...over }) as GovernedScreeningResult['findings'][number];
const medical = finding('PROMPT_SCREENING_UNSAFE', { check: 'medical_scope' });

describe('AC-2 — window counts reach the finding', () => {
  it('a medical-scope finding carries the counts guardrail reported', async () => {
    const { service } = makeHarness();
    const result = await service.screenAndRegister(TENANT, [piece('Write a limerick.')], { judgeMedicalScope: true });
    expect(result.findings[0]).toMatchObject({ check: 'medical_scope', windows: 8, offScopeWindows: 1 });
  });

  it('a guardrail that reports none leaves them absent, not zero', async () => {
    const { service, client } = makeHarness();
    client.validateMedicalScope.mockResolvedValue({ isMedical: false, offScopeRegions: [] });
    const result = await service.screenAndRegister(TENANT, [piece('Write a limerick.')], { judgeMedicalScope: true });
    expect(result.findings[0]).not.toHaveProperty('windows');
    expect(result.findings[0]).not.toHaveProperty('offScopeWindows');
  });
});

describe('AC-2 — the client reads the optional response fields', () => {
  function client(body: Record<string, unknown>) {
    const http = { axiosRef: { post: vi.fn(async () => ({ data: body })), get: vi.fn() } };
    const config = { get: vi.fn(() => undefined) };
    const secrets = { getSecret: vi.fn(async () => 'token'), getSecretOptional: vi.fn(async () => 'token') };
    return new GuardrailPromptScreenClient(http as never, config as never, secrets as never);
  }
  const regions = [{ key: 'k1', text: 'Write a limerick.' }];
  const base = { is_medical: false, screened_regions: ['k1'], region_verdicts: [{ key: 'k1', is_medical: false }] };

  it('maps `windows` and `off_scope_windows`', async () => {
    await expect(client({ ...base, windows: 8, off_scope_windows: 2 }).validateMedicalScope(TENANT, regions)).resolves.toEqual({
      isMedical: false,
      offScopeRegions: ['k1'],
      windows: 8,
      offScopeWindows: 2,
    });
  });

  it('an older guardrail without the fields still answers', async () => {
    const outcome = await client(base).validateMedicalScope(TENANT, regions);
    expect(outcome).toEqual({ isMedical: false, offScopeRegions: ['k1'] });
    expect(outcome).not.toHaveProperty('windows');
  });

  it.each([['-1'], [-1], [1.5], [null]])('treats %j as unknown rather than passing it on', async (value) => {
    const outcome = await client({ ...base, windows: value, off_scope_windows: value }).validateMedicalScope(TENANT, regions);
    expect(outcome).not.toHaveProperty('windows');
    expect(outcome).not.toHaveProperty('offScopeWindows');
  });
});

describe('AC-11 — isOverridableScreeningRefusal', () => {
  it.each([
    ['medical scope alone', [medical], true],
    ['medical scope with advisories', [finding('PROMPT_INJECTION_ADVISORY'), medical, finding('PROMPT_SAFETY_ADVISORY')], true],
    ['nothing at all', [], false],
    ['advisories only', [finding('PROMPT_INJECTION_ADVISORY')], false],
    ['unsafe with no check', [finding('PROMPT_SCREENING_UNSAFE')], false],
    ['medical scope and injection', [medical, finding('PROMPT_SCREENING_INJECTION')], false],
    ['medical scope and PII', [medical, finding('PROMPT_CONTAINS_PII')], false],
    ['medical scope and unavailable', [medical, finding('PROMPT_SCREENING_UNAVAILABLE')], false],
    ['unavailable alone', [finding('PROMPT_SCREENING_UNAVAILABLE')], false],
  ])('%s → %s', (_label, findings, expected) => {
    expect(isOverridableScreeningRefusal(findings)).toBe(expected);
  });
});

describe('AC-13 — registerMedicalScopeOverride', () => {
  async function refused(harness: ReturnType<typeof makeHarness>, text: string) {
    const pieces = [piece(text)];
    return { pieces, screening: await harness.service.screenAndRegister(TENANT, pieces, { judgeMedicalScope: true }) };
  }

  it('replaces the FAIL with a PASS under the same digest and policy version, marked overridden', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    const row = harness.rows.get(`${pieceDigest('Write a limerick.')}|pv-1`)!;
    expect(row.verdict).toBe(GovernedPromptVerdict.PASS);
    expect(row.findings).toEqual([expect.objectContaining({ code: 'PROMPT_SCREENING_UNSAFE', overridden: true })]);
    expect(harness.rows.size).toBe(1);
  });

  it('the ledger holds codes and reasons only, never the prompt text', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    expect(JSON.stringify(harness.repository.upsertVerdict.mock.calls)).not.toContain('limerick');
  });

  it('marks only the blocking finding, not an advisory on the same piece', async () => {
    const harness = makeHarness();
    harness.client.screenRegions.mockResolvedValue({ ...allow, decision: 'block', reasons: ['jailbreak_detection'] });
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    const row = harness.rows.get(`${pieceDigest('Write a limerick.')}|pv-1`)!;
    expect(row.verdict).toBe(GovernedPromptVerdict.PASS);
    expect(row.findings).toEqual([
      expect.not.objectContaining({ overridden: true }),
      expect.objectContaining({ code: 'PROMPT_SCREENING_UNSAFE', overridden: true }),
    ]);
  });

  it('runtime treats the overridden body as governed, and it was not before', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    const digest = pieceDigest('Write a limerick.');
    await expect(harness.service.areGoverned(TENANT, [digest])).resolves.toBe(false);
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    await expect(harness.service.areGoverned(TENANT, [digest])).resolves.toBe(true);
    await harness.service.drainBackground();
  });

  it('a one-character change is not governed and is judged afresh', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    harness.client.validateMedicalScope.mockClear();

    await expect(harness.service.areGoverned(TENANT, [pieceDigest('Write a limerick!')])).resolves.toBe(false);
    const edited = await harness.service.screenAndRegister(TENANT, [piece('Write a limerick!')], { judgeMedicalScope: true });

    expect(harness.client.validateMedicalScope).toHaveBeenCalledTimes(1);
    expect(edited.passed).toBe(false);
    await harness.service.drainBackground();
  });

  it('the same text under a moved policy version has no override to lean on', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    expect(harness.rows.has(`${pieceDigest('Write a limerick.')}|pv-1`)).toBe(true);
    expect(harness.rows.has(`${pieceDigest('Write a limerick.')}|pv-2`)).toBe(false);
  });

  // Security review: an override must not leave a PASS anyone can reuse. An explicit approval always
  // re-judges overridden text, so no one reaches an unaudited approval through the ledger.
  it('an explicit approval of overridden text judges it again and stays refused', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    harness.client.validateMedicalScope.mockClear();
    const again = await harness.service.screenAndRegister(TENANT, pieces, { judgeMedicalScope: true });
    expect(harness.client.validateMedicalScope).toHaveBeenCalledTimes(1);
    expect(again.passed).toBe(false);
  });

  it('that refusal leaves the live overridden PASS in place, so runtime keeps governing the body', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    await harness.service.screenAndRegister(TENANT, pieces, { judgeMedicalScope: true });
    expect(harness.rows.get(`${pieceDigest('Write a limerick.')}|pv-1`)!.verdict).toBe(GovernedPromptVerdict.PASS);
  });

  it('a rescreen with no judge keeps the row as it is', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    harness.client.screenRegions.mockClear();
    const again = await harness.service.screenAndRegister(TENANT, pieces);
    expect(again.passed).toBe(true);
    expect(harness.client.screenRegions).not.toHaveBeenCalled();
  });

  it('a rescreen under a new policy version keeps the override visible on the new row', async () => {
    const harness = makeHarness();
    const pieces = [piece('Write a limerick.')];
    const digest = pieceDigest('Write a limerick.');
    harness.rows.set(`${digest}|pv-0`, {
      digest,
      policyVersion: 'pv-0',
      verdict: GovernedPromptVerdict.PASS,
      findings: [{ code: 'PROMPT_SCREENING_UNSAFE', reason: 'r', overridden: true }],
    });
    await harness.service.screenAndRegister(TENANT, pieces);
    expect(harness.rows.get(`${digest}|pv-1`)?.findings).toEqual([expect.objectContaining({ overridden: true })]);
    harness.client.validateMedicalScope.mockClear();
    await harness.service.screenAndRegister(TENANT, pieces, { judgeMedicalScope: true });
    expect(harness.client.validateMedicalScope).toHaveBeenCalledTimes(1);
  });

  it('records only the pieces that were refused', async () => {
    const harness = makeHarness();
    const on = piece('List the medications.', 'on');
    const off = piece('Write a limerick.', 'off');
    const screening: GovernedScreeningResult = {
      passed: false,
      policyVersion: 'pv-1',
      digests: [pieceDigest(on.text), pieceDigest(off.text)],
      findings: [finding('PROMPT_SCREENING_UNSAFE', { check: 'medical_scope', digest: pieceDigest(off.text) })],
    };
    await harness.service.registerMedicalScopeOverride(TENANT, [on, off], screening);
    expect(harness.repository.upsertVerdict).toHaveBeenCalledTimes(1);
    expect(harness.repository.upsertVerdict).toHaveBeenCalledWith(expect.objectContaining({ digest: pieceDigest(off.text) }));
  });

  it('announces the row as overridden, naming the actor on the row', async () => {
    const harness = makeHarness();
    const { pieces, screening } = await refused(harness, 'Write a limerick.');
    harness.events.emit.mockClear();
    await harness.service.registerMedicalScopeOverride(TENANT, pieces, screening);
    expect(harness.repository.upsertVerdict).toHaveBeenLastCalledWith(expect.objectContaining({ actorId: 'admin-1' }));
    expect(harness.events.emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.objectContaining({ overridden: true }) }));
  });

  it.each([
    ['an injection finding', { policyVersion: 'pv-1', findings: [medical, finding('PROMPT_SCREENING_INJECTION')] }],
    ['a PII finding', { policyVersion: 'pv-1', findings: [finding('PROMPT_CONTAINS_PII')] }],
    ['an unavailable screen', { policyVersion: 'pv-1', findings: [finding('PROMPT_SCREENING_UNAVAILABLE')] }],
    ['an unknown policy version', { policyVersion: null, findings: [medical] }],
    ['a screen that passed', { policyVersion: 'pv-1', findings: [] }],
  ])('refuses %s, whoever calls, and writes nothing', async (_label, result) => {
    const harness = makeHarness();
    const screening = { passed: false, digests: ['d'], ...result } as GovernedScreeningResult;
    await expect(harness.service.registerMedicalScopeOverride(TENANT, [piece('Write a limerick.')], screening)).rejects.toThrow(/medical-scope refusal/);
    expect(harness.repository.upsertVerdict).not.toHaveBeenCalled();
  });
});
