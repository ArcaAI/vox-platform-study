/**
 * TASK-1131 AC-11 / AC-12 / AC-13 (OD-2, reversing TASK-1047 OD-4) — the audited override.
 *
 *  - Who: a super admin, for every tenant, with a reason of at least 20 characters and the step-up
 *    password the setting reveal route takes. Anyone else 403; short reason 400; bad step-up 401.
 *  - What: `PROMPT_SCREENING_UNSAFE` from `medical_scope`, alone. Every other blocking finding stays 409,
 *    and an unavailable screen stays 503. The screen always runs. Syntax and the eval gate still block.
 *  - Record: an audit row on the approval's transaction, `_metadata` on the template, and the ledger.
 *    None of them is written unless the approval commits, or when there was no refusal to override.
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptManagementDtoMapper } from '../prompt-management.dto.mapper';
import { PromptManagementService } from '../prompt-management.service';

const TENANT = 'tenant-1';
const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
const BODY = 'Summarise {{transcript}} as SOAP.';
const REASON = 'Reviewed by clinical lead; the judge misread a date rule.';
const PASSWORD = 'correct-horse-battery';
const override = { reason: REASON, password: PASSWORD };
const DIGEST = 'd'.repeat(64);

let session: Record<string, unknown>;
const cls = { get: vi.fn((key: string) => session[key] ?? null), set: vi.fn() };
const events = { emit: vi.fn() };
const tx = { __tx: true };
const order: string[] = [];
const databaseService = { baseClient: { $transaction: vi.fn(async (work: (t: unknown) => unknown) => work(tx)) } };
const templateRepo = { findById: vi.fn(), updateWithVersion: vi.fn() };
const versionRepo = {
  findLatestVersion: vi.fn(async () => null as unknown),
  findMaxVersionNumber: vi.fn(async () => 1),
  create: vi.fn(async (v: unknown) => v),
};
const registry = {
  screenAndRegister: vi.fn(),
  registerMedicalScopeOverride: vi.fn(),
  areGoverned: vi.fn(),
  currentPolicyVersion: vi.fn(),
  registerPlatformPieces: vi.fn(),
};
const promotionGate = { evaluatePromotion: vi.fn() };
const userRepo = { findById: vi.fn() };
const crypto = { verify: vi.fn() };
const auditRepo = { create: vi.fn() };
const auditEncryption = { encryptIntoEntity: vi.fn() };

function template(over: Record<string, unknown> = {}) {
  return {
    id: 'tpl-1',
    tenantId: TENANT,
    name: 'SOAP',
    description: null,
    content: BODY,
    category: 'SYSTEM',
    status: 'DRAFT',
    variables: null,
    currentVersionNumber: 1,
    approvedVersionNumber: null,
    departmentId: null,
    scope: 'TENANT_DEFAULT',
    ownerUserId: null,
    tags: [],
    resourceStatus: 'ENABLED',
    version: 2,
    metaData: null as Record<string, unknown> | null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

function makeService(deps: { audit?: unknown; user?: unknown; crypto?: unknown } = {}) {
  const positional: unknown[] = [
    templateRepo,
    versionRepo,
    {},
    {},
    events,
    cls,
    databaseService,
    undefined, // httpService
    undefined, // configService
    undefined, // secretsService
    undefined, // userProfileService
    undefined, // entitlements
    promotionGate,
    undefined, // aiModelRepository
    undefined, // goldenCaseRepository
    undefined, // textRequestEnrichment
    undefined, // textAgents
    undefined, // usageLedgerService
    undefined, // computeDevice
    registry,
    undefined, // confirmations
    undefined, // runMetricsService
    'user' in deps ? deps.user : userRepo,
    'crypto' in deps ? deps.crypto : crypto,
    'audit' in deps ? deps.audit : auditRepo,
    auditEncryption,
  ];
  return new (PromptManagementService as unknown as new (...args: unknown[]) => PromptManagementService)(...positional);
}

const finding = (code: string, over: Record<string, unknown> = {}) => ({ code, pieceKind: 'TEMPLATE_BODY', pieceKey: 'body', digest: DIGEST, reason: 'r', ...over });
const medicalScope = finding('PROMPT_SCREENING_UNSAFE', { check: 'medical_scope', regions: ['ab12'], windows: 8, offScopeWindows: 1 });
const advisory = finding('PROMPT_INJECTION_ADVISORY');
const refusal = (...findings: unknown[]) => ({ passed: false, policyVersion: 'pv-1', digests: [DIGEST], findings });
const PASS = { passed: true, policyVersion: 'pv-1', digests: [DIGEST], findings: [] };

const approve = (dto: Record<string, unknown> = { override, expectedVersion: 2 }) =>
  makeService()
    .approveTemplate('tpl-1', dto as never)
    .catch((caught: unknown) => caught);

function expectNothingRecorded() {
  expect(auditRepo.create).not.toHaveBeenCalled();
  expect(registry.registerMedicalScopeOverride).not.toHaveBeenCalled();
}

const superAdmin = () => ({ user: { id: 'admin-1', roles: ['SUPER_ADMIN'] }, tenantId: TENANT, userAbility: { can: () => true } });
const tenantAdmin = () => ({ user: { id: 'tadmin-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT, userAbility: { can: () => true } });

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  session = superAdmin();
  templateRepo.findById.mockResolvedValue(template());
  templateRepo.updateWithVersion.mockImplementation(async (_id: string, entity: object) => {
    order.push('template');
    return { ...entity, version: 3 };
  });
  registry.screenAndRegister.mockResolvedValue(refusal(advisory, medicalScope));
  registry.registerMedicalScopeOverride.mockImplementation(async () => {
    order.push('ledger');
  });
  promotionGate.evaluatePromotion.mockResolvedValue({ blocked: false });
  userRepo.findById.mockResolvedValue({ id: 'admin-1', password: 'stored-hash' });
  crypto.verify.mockResolvedValue(true);
  auditRepo.create.mockImplementation(async (entry: unknown) => {
    order.push('audit');
    return entry;
  });
});

describe('approveTemplate — who may override (AC-11)', () => {
  it('a super admin with a valid reason and step-up gets a refused template approved', async () => {
    const result = (await approve()) as { status: string; approvedVersionNumber: number };
    expect(result.status).toBe('APPROVED');
    expect(result.approvedVersionNumber).toBe(2);
    expect(crypto.verify).toHaveBeenCalledWith(PASSWORD, 'stored-hash');
  });

  it('a super admin may override on any tenant, the SYSTEM library included', async () => {
    session = { ...superAdmin(), tenantId: null };
    templateRepo.findById.mockResolvedValue(template({ tenantId: SYSTEM_TENANT }));
    const result = (await approve()) as { status: string };
    expect(result.status).toBe('APPROVED');
    expect(registry.registerMedicalScopeOverride).toHaveBeenCalledWith(SYSTEM_TENANT, expect.any(Array), expect.anything());
  });

  it('the screen still runs: an override never skips it', async () => {
    await approve();
    expect(registry.screenAndRegister).toHaveBeenCalledTimes(1);
    expect(registry.screenAndRegister).toHaveBeenCalledWith(TENANT, expect.any(Array), { judgeMedicalScope: true });
  });

  it('a tenant admin is 403 on its OWN template, before the screen and before any password check', async () => {
    session = tenantAdmin();
    const error = await approve();
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expect(crypto.verify).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('a caller with no elevated role is 403 even holding manage:PromptTemplate', async () => {
    session = { user: { id: 'u-1', roles: [] }, tenantId: TENANT, userAbility: { can: () => true } };
    expect(await approve()).toBeInstanceOf(ForbiddenException);
    expectNothingRecorded();
  });

  it('a service account is 403 even when its bound human is a super admin', async () => {
    session = { ...superAdmin(), serviceAccount: { id: 'sa-1' } };
    expect(await approve()).toBeInstanceOf(ForbiddenException);
    expect(crypto.verify).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('existence comes first: another tenant’s template is 404, not the override’s 403', async () => {
    session = tenantAdmin();
    templateRepo.findById.mockResolvedValue(template({ tenantId: 'tenant-2' }));
    expect(await approve()).toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['blank', ''],
    ['whitespace', '                              '],
    ['one short', 'x'.repeat(19)],
    ['short once trimmed', `   ${'x'.repeat(19)}    `],
  ])('a %s reason is 400, and no step-up attempt is spent on it', async (_label, reason) => {
    const error = await approve({ override: { reason, password: PASSWORD }, expectedVersion: 2 });
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'PROMPT_OVERRIDE_REASON_INVALID' });
    expect(crypto.verify).not.toHaveBeenCalled();
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('exactly 20 characters is enough', async () => {
    const result = (await approve({ override: { reason: 'x'.repeat(20), password: PASSWORD }, expectedVersion: 2 })) as { status: string };
    expect(result.status).toBe('APPROVED');
  });

  it('a wrong password gets the reveal route’s answer, before the screen', async () => {
    crypto.verify.mockResolvedValue(false);
    const error = await approve();
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).message).toBe('Step-up re-authentication failed: incorrect password.');
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('a missing password gets the reveal route’s answer', async () => {
    const error = await approve({ override: { reason: REASON, password: '' }, expectedVersion: 2 });
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).message).toBe('Step-up re-authentication requires your current password.');
    expect(userRepo.findById).not.toHaveBeenCalled();
  });

  it.each([['audit'], ['user'], ['crypto']])('with no %s dependency wired the override fails closed', async (dep) => {
    const error = await makeService({ [dep]: undefined })
      .approveTemplate('tpl-1', { override, expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });
});

describe('approveTemplate — what an override can lift (AC-11 scope limit)', () => {
  it.each([
    ['injection (blocking)', finding('PROMPT_SCREENING_INJECTION')],
    ['direct PII', finding('PROMPT_CONTAINS_PII')],
    ['an unsafe block with no named check', finding('PROMPT_SCREENING_UNSAFE')],
    ['an unsafe block from another check', finding('PROMPT_SCREENING_UNSAFE', { check: 'prompt_toxicity' })],
    ['a check that could not run', finding('PROMPT_SCREENING_UNAVAILABLE')],
  ])('%s beside a medical-scope refusal stays a 409', async (_label, other) => {
    registry.screenAndRegister.mockResolvedValue(refusal(medicalScope, other));
    const error = await approve();
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ reason: 'PROMPT_SCREENING_REFUSED' });
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it.each([
    ['injection', finding('PROMPT_SCREENING_INJECTION')],
    ['direct PII', finding('PROMPT_CONTAINS_PII')],
  ])('%s alone stays a 409', async (_label, other) => {
    registry.screenAndRegister.mockResolvedValue(refusal(other));
    expect(await approve()).toBeInstanceOf(ConflictException);
    expectNothingRecorded();
  });

  it('an unavailable screen stays a 503 and is never overridable', async () => {
    registry.screenAndRegister.mockResolvedValue({ ...refusal(finding('PROMPT_SCREENING_UNAVAILABLE')), policyVersion: null });
    const error = await approve();
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: 'PROMPT_SCREENING_UNAVAILABLE' });
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('advisories beside the medical-scope refusal do not stop the override', async () => {
    registry.screenAndRegister.mockResolvedValue(refusal(advisory, finding('PROMPT_SAFETY_ADVISORY'), medicalScope));
    expect(((await approve()) as { status: string }).status).toBe('APPROVED');
  });

  it('a registry with no override support leaves the refusal standing', async () => {
    const { registerMedicalScopeOverride } = registry;
    Reflect.deleteProperty(registry, 'registerMedicalScopeOverride');
    const error = await approve();
    registry.registerMedicalScopeOverride = registerMedicalScopeOverride;
    expect(error).toBeInstanceOf(ConflictException);
    expect(auditRepo.create).not.toHaveBeenCalled();
  });

  it('the syntax check still blocks, before the screen', async () => {
    templateRepo.findById.mockResolvedValue(template({ content: 'Summarise {{ transcript as SOAP.' }));
    expect(await approve()).toBeInstanceOf(BadRequestException);
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('the eval promotion gate still blocks, and leaves no audit row and no PASS behind', async () => {
    promotionGate.evaluatePromotion.mockResolvedValue({ blocked: true, failures: [], runIds: [], aggregates: {} });
    const error = await approve();
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ reason: 'EVAL_GATE_FAILED' });
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });
});

describe('approveTemplate — the record (AC-12)', () => {
  it('writes the audit row: who, when, template, version, digest, tenant, reason, findings overridden', async () => {
    await approve();
    expect(auditRepo.create).toHaveBeenCalledTimes(1);
    const entry = auditRepo.create.mock.calls[0]![0] as { eventType: string; responsibleUserId: string; resourceId: string; tenantId: string; data: Record<string, unknown> };
    expect(entry).toMatchObject({ eventType: 'PROMPT_SCREENING_OVERRIDDEN', responsibleUserId: 'admin-1', resourceId: 'tpl-1', tenantId: TENANT });
    expect(entry.data).toMatchObject({
      overriddenBy: 'admin-1',
      overriddenAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      templateId: 'tpl-1',
      tenantId: TENANT,
      versionNumber: 2,
      bodyDigests: [DIGEST],
      reason: REASON,
      policyVersion: 'pv-1',
      findings: [{ code: 'PROMPT_SCREENING_UNSAFE', check: 'medical_scope', digest: DIGEST, regions: ['ab12'] }],
      windows: 8,
      offScopeWindows: 1,
    });
  });

  it('records only the blocking findings it lifted, never the advisories', async () => {
    await approve();
    const entry = auditRepo.create.mock.calls[0]![0] as { data: { findings: Array<{ code: string }> } };
    expect(entry.data.findings.map((one) => one.code)).toEqual(['PROMPT_SCREENING_UNSAFE']);
  });

  it('the audit row goes on the approval’s own transaction, envelope-encrypted first', async () => {
    await approve();
    expect(auditEncryption.encryptIntoEntity).toHaveBeenCalledWith(auditRepo.create.mock.calls[0]![0]);
    expect(auditRepo.create.mock.calls[0]![1]).toBe(tx);
  });

  it('is attributed to the template’s tenant when the super admin carries none', async () => {
    session = { ...superAdmin(), tenantId: null };
    await approve();
    expect((auditRepo.create.mock.calls[0]![0] as { tenantId: string }).tenantId).toBe(TENANT);
  });

  it('never carries the password or the prompt body', async () => {
    await approve();
    const entry = auditRepo.create.mock.calls[0]![0] as { data: unknown };
    const persisted = templateRepo.updateWithVersion.mock.calls[0]![1] as { metaData: unknown };
    for (const written of [JSON.stringify(entry.data), JSON.stringify(persisted.metaData), JSON.stringify(events.emit.mock.calls)]) {
      expect(written).not.toContain(PASSWORD);
      expect(written).not.toContain('Summarise');
    }
  });

  it('stores the record on the template `_metadata`, keeping what was there, and returns it in the response', async () => {
    templateRepo.findById.mockResolvedValue(template({ metaData: { promptConfig: { systemPrompt: 'kept' } } }));
    const result = (await approve()) as { screeningOverride: { reason: string; versionNumber: number } };
    const persisted = templateRepo.updateWithVersion.mock.calls[0]![1] as { metaData: Record<string, unknown> };
    expect(persisted.metaData).toMatchObject({ promptConfig: { systemPrompt: 'kept' }, screeningOverride: { reason: REASON, versionNumber: 2 } });
    expect(result.screeningOverride).toMatchObject({ reason: REASON, versionNumber: 2, overriddenBy: 'admin-1' });
  });

  it('records the version it pinned when an existing snapshot is blessed', async () => {
    versionRepo.findLatestVersion.mockResolvedValueOnce({ versionNumber: 7, content: BODY, variables: null });
    await approve();
    expect((auditRepo.create.mock.calls[0]![0] as { data: { versionNumber: number } }).data.versionNumber).toBe(7);
  });

  it('flags the approve sys-event, which carries no password', async () => {
    await approve();
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ data: expect.objectContaining({ action: 'approve', screeningOverridden: true, reason: REASON }) }),
    );
  });

  it('commits in order: OCC write, audit row, then the ledger', async () => {
    await approve();
    expect(order).toEqual(['template', 'audit', 'ledger']);
  });

  it('a version drift leaves no audit row and no PASS', async () => {
    templateRepo.updateWithVersion.mockRejectedValue(new Error('OptimisticConcurrencyException'));
    expect(await approve()).toBeInstanceOf(Error);
    expectNothingRecorded();
  });

  it('an audit write that fails aborts the approval before the ledger', async () => {
    auditRepo.create.mockRejectedValue(new Error('audit down'));
    expect(await approve()).toBeInstanceOf(Error);
    expect(registry.registerMedicalScopeOverride).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a ledger write that fails fails the transaction, so the approval and its audit row roll back', async () => {
    registry.registerMedicalScopeOverride.mockRejectedValue(new Error('ledger down'));
    expect(await approve()).toBeInstanceOf(Error);
    expect(events.emit).not.toHaveBeenCalled();
  });
});

describe('approveTemplate — when there is nothing to override', () => {
  it('an override sent when the screen passes is ignored: approved, no audit, nothing marked', async () => {
    registry.screenAndRegister.mockResolvedValue(PASS);
    const result = (await approve()) as { status: string; screeningOverride?: unknown };
    expect(result.status).toBe('APPROVED');
    expect(result.screeningOverride).toBeUndefined();
    expect((templateRepo.updateWithVersion.mock.calls[0]![1] as { metaData: unknown }).metaData).toBeNull();
    expect(events.emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ data: expect.not.objectContaining({ screeningOverridden: true }) }));
    expectNothingRecorded();
  });

  it('the idempotent APPROVED+pinned shortcut writes no audit and does not screen', async () => {
    templateRepo.findById.mockResolvedValue(template({ status: 'APPROVED', approvedVersionNumber: 2 }));
    const result = (await approve()) as { status: string };
    expect(result.status).toBe('APPROVED');
    expect(registry.screenAndRegister).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
    expectNothingRecorded();
  });

  it('the shortcut does not open the override gate to anyone else: a tenant admin sending one is still 403', async () => {
    session = tenantAdmin();
    templateRepo.findById.mockResolvedValue(template({ status: 'APPROVED', approvedVersionNumber: 2 }));
    expect(await approve()).toBeInstanceOf(ForbiddenException);
  });

  it('with no override, a medical-scope refusal is the plain 409 for a super admin too', async () => {
    expect(await approve({ expectedVersion: 2 })).toBeInstanceOf(ConflictException);
    expect(crypto.verify).not.toHaveBeenCalled();
    expectNothingRecorded();
  });
});

describe('the template read (AC-12)', () => {
  const record = { reason: REASON, versionNumber: 3, overriddenBy: 'admin-1' };

  it('shows the override while that version is the one served', () => {
    const response = PromptManagementDtoMapper.toTemplateResponse(template({ approvedVersionNumber: 3, metaData: { screeningOverride: record } }) as never);
    expect(response.screeningOverride).toEqual(record);
  });

  it('stops showing it once another version is pinned', () => {
    const response = PromptManagementDtoMapper.toTemplateResponse(template({ approvedVersionNumber: 4, metaData: { screeningOverride: record } }) as never);
    expect(response.screeningOverride).toBeUndefined();
  });

  it('shows nothing on a template with no override', () => {
    expect(PromptManagementDtoMapper.toTemplateResponse(template() as never)).not.toHaveProperty('screeningOverride');
  });
});
