/**
 * TASK-1115 T3/T4 — `ContextUserIdentityService.resolveOrProvision` capturing the clinician's name.
 *
 * Owner rules under test (OD-A, OQ-2, OQ-3):
 *  · on PROVISION the profile is created with the sent name, in the same transaction (AC-2);
 *  · on a later open the name is written ONLY while BOTH profile parts are blank, by a
 *    compare-and-set under the same advisory lock provisioning takes (AC-3, AC-7);
 *  · a profile with ANY non-blank part is never written (AC-4);
 *  · an invalid name is a 400 `USER_IDENTITY_NAME_INVALID` and nothing is written (AC-5);
 *  · the name never reaches a log line, an event payload or an error message (AC-8).
 *
 * The mocks follow the TASK-950 suite; what is asserted is the WHERE clause of the conditional
 * write, because that clause IS the compare-and-set.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BadRequestException, Logger } from '@nestjs/common';
import { ResourceStatusType, ResourceType, SysEventType } from '@arcaai/domains';
import { ContextUserIdentityService } from '../context-user-identity.service';
import {
  IDENTITY_AUTO_PROVISION_DEPARTMENT_ID_KEY,
  IDENTITY_AUTO_PROVISION_ENABLED_KEY,
  IDENTITY_AUTO_PROVISION_ROLE_ID_KEY,
} from '../../../settings-registry/descriptors/user-identity.descriptors';
import type { ResolveUserIdentityInput } from '../IContextUserIdentityService';

const TENANT = 'tenant-a';
const DOCTOR_ROLE_ID = '00000000-0000-0000-0000-000000000010';
const DEPARTMENT_ID = '00000000-0000-0000-0000-0000000000d1';
const FIRST = 'Adaline';
const LAST = 'Quintessa-Lovelace';

const PROVENANCE = {
  plane: 'consultation-open' as const,
  kindKey: 'context',
  field: 'consultant_id',
  serviceAccountId: 'svc-1',
};

const input = (over: Partial<ResolveUserIdentityInput> = {}): ResolveUserIdentityInput => ({
  tenantId: TENANT,
  staffId: 'DR-1',
  provenance: PROVENANCE,
  ...over,
});

interface ProfileRow {
  id: string;
  userId: string;
  firstName?: string | null;
  lastName?: string | null;
  version: number;
}

function build(
  opts: {
    profiles?: ProfileRow[];
    /** W3 — the second `findAll` (the race loser re-reading the winner's profile). */
    profilesAfterRace?: ProfileRow[];
    txProfiles?: Array<{ userId: string; User: { resourceStatus: ResourceStatusType } }>;
    casCount?: number;
    /** W3 — the matched user, as the fill guard reads it under the lock. */
    owner?: { isServiceAccount: boolean; UserRoleAssignments: Array<{ tenantId: string; Role: { name: string } }> } | null;
  } = {},
) {
  const settings: Record<string, unknown> = {
    [IDENTITY_AUTO_PROVISION_ENABLED_KEY]: true,
    [IDENTITY_AUTO_PROVISION_ROLE_ID_KEY]: DOCTOR_ROLE_ID,
    [IDENTITY_AUTO_PROVISION_DEPARTMENT_ID_KEY]: DEPARTMENT_ID,
  };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) => ({ key, tier: 'global-kv', value: settings[key], sourceScope: 'tenant' })),
  };

  const userProfileRepository = {
    findAll: vi.fn(async () => opts.profiles ?? []),
    create: vi.fn(async (entity: unknown) => entity),
  };
  const userRepository = {
    findById: vi.fn(async (id: string) => ({ id, resourceStatus: ResourceStatusType.ENABLED })),
    create: vi.fn(async (entity: unknown) => entity),
  };
  const userRoleAssignmentRepository = { create: vi.fn(async (entity: unknown) => entity) };
  const userDepartmentRepository = { create: vi.fn(async (entity: unknown) => entity) };

  const executeRaw = vi.fn(async () => 1);
  const txUpdateMany = vi.fn(async () => ({ count: opts.casCount ?? 1 }));
  const owner =
    opts.owner === undefined ? { isServiceAccount: false, UserRoleAssignments: [{ tenantId: TENANT, Role: { name: 'DOCTOR' } }] } : opts.owner;
  const txUserFindUnique = vi.fn(async () => owner);
  const tx = {
    $executeRaw: executeRaw,
    userProfile: { findMany: vi.fn(async () => opts.txProfiles ?? []), updateMany: txUpdateMany },
    user: { update: vi.fn(async () => ({})), findUnique: txUserFindUnique },
  };
  const $transaction = vi.fn(async (cb: (t: unknown) => unknown) => cb(tx));
  const databaseService = {
    baseClient: {
      $transaction,
      role: { findUnique: vi.fn(async () => ({ name: 'DOCTOR' })) },
      userRoleAssignment: { findMany: vi.fn(async () => []) },
    },
  };

  const eventEmitter = { emit: vi.fn() };
  const clsService = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)), set: vi.fn() };

  const service = new ContextUserIdentityService(
    userRepository as never,
    userProfileRepository as never,
    userRoleAssignmentRepository as never,
    userDepartmentRepository as never,
    eventEmitter as never,
    clsService as never,
    databaseService as never,
    effectiveSettings as never,
    { isEnforcementEnabled: () => false, assertQuantityQuota: vi.fn() } as never,
  );

  if (opts.profilesAfterRace) userProfileRepository.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce(opts.profilesAfterRace as never);

  return { service, userProfileRepository, userRepository, eventEmitter, $transaction, executeRaw, txUpdateMany, txUserFindUnique };
}

const existing = (over: Partial<ProfileRow> = {}): ProfileRow => ({ id: 'p-1', userId: 'u-1', firstName: '', lastName: '', version: 4, ...over });

function emitted(eventEmitter: { emit: ReturnType<typeof vi.fn> }, type: SysEventType) {
  return eventEmitter.emit.mock.calls.filter(([t]) => t === type).map(([, payload]) => payload as Record<string, unknown>);
}

let logSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  vi.clearAllMocks();
  logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
    vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
});
afterEach(() => logSpies.forEach((spy) => spy.mockRestore()));

/** AC-8 — nothing the service logged or broadcast carries the name (or the staff id). */
function expectNoNameLeak(eventEmitter: { emit: ReturnType<typeof vi.fn> }, ...values: string[]) {
  const logged = JSON.stringify(logSpies.flatMap((spy) => spy.mock.calls));
  const events = JSON.stringify(eventEmitter.emit.mock.calls);
  for (const value of values) {
    expect(logged).not.toContain(value);
    expect(events).not.toContain(value);
  }
}

// ── AC-2 — provisioning sets the name ────────────────────────────────────────
describe('provision with a name (AC-2)', () => {
  it('creates the profile WITH the sent name, in the same transaction as the other rows', async () => {
    const t = build({ profiles: [] });

    const result = await t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }));

    expect(result).toEqual({ userId: expect.any(String), provisioned: true });
    expect(t.$transaction).toHaveBeenCalledTimes(1);
    const [profile, txArg] = t.userProfileRepository.create.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(profile).toMatchObject({ staffId: 'DR-1', firstName: FIRST, lastName: LAST });
    expect(txArg).toBeDefined();
    // No second write: the name rides the create.
    expect(t.txUpdateMany).not.toHaveBeenCalled();
    expectNoNameLeak(t.eventEmitter, FIRST, LAST, 'DR-1');
  });

  it('normalises the name before persisting (trim + collapse internal whitespace)', async () => {
    const t = build({ profiles: [] });

    await t.service.resolveOrProvision(input({ name: { firstName: '  Ada   Mary ', lastName: ' Lovelace ' } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: 'Ada Mary', lastName: 'Lovelace' });
  });

  it('sets only the part that was sent', async () => {
    const t = build({ profiles: [] });

    await t.service.resolveOrProvision(input({ name: { firstName: FIRST } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: FIRST, lastName: '' });
  });

  it('provisions exactly as TASK-950 did when no name is sent (AC-10)', async () => {
    const t = build({ profiles: [] });

    await t.service.resolveOrProvision(input());

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ staffId: 'DR-1', firstName: '', lastName: '' });
  });
});

// ── T4 / AC-6 — the loser of the provisioning race ──────────────────────────
describe('the provisioning race (AC-6)', () => {
  it('the loser takes the winner and writes no name when the winner has none to offer and the loser sent none', async () => {
    const t = build({ profiles: [], txProfiles: [{ userId: 'u-winner', User: { resourceStatus: ResourceStatusType.ENABLED } }] });

    await expect(t.service.resolveOrProvision(input())).resolves.toEqual({ userId: 'u-winner', provisioned: false });

    expect(t.userProfileRepository.findAll).toHaveBeenCalledTimes(1);
    expect(t.txUpdateMany).not.toHaveBeenCalled();
  });

  it("W3 — the loser fills the WINNER's profile when it is still blank (fill-blank-only, after the race)", async () => {
    const t = build({
      profiles: [],
      profilesAfterRace: [existing({ id: 'p-winner', userId: 'u-winner', firstName: null, lastName: null, version: 1 })],
      txProfiles: [{ userId: 'u-winner', User: { resourceStatus: ResourceStatusType.ENABLED } }],
    });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }))).resolves.toEqual({
      userId: 'u-winner',
      provisioned: false,
    });

    expect(t.userProfileRepository.create).not.toHaveBeenCalled();
    expect(t.txUpdateMany).toHaveBeenCalledTimes(1);
    expect(t.txUpdateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'p-winner', version: 1, firstName: null, lastName: null },
      data: { firstName: FIRST, lastName: LAST, updatedBy: 'svc-1' },
    });
  });

  it("the loser does not touch the winner's name when the winner already set one", async () => {
    const t = build({
      profiles: [],
      profilesAfterRace: [existing({ id: 'p-winner', userId: 'u-winner', firstName: 'Winner', lastName: 'Name' })],
      txProfiles: [{ userId: 'u-winner', User: { resourceStatus: ResourceStatusType.ENABLED } }],
    });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: 'Loser', lastName: 'Name' } }))).resolves.toEqual({
      userId: 'u-winner',
      provisioned: false,
    });
    expect(t.userProfileRepository.findAll).toHaveBeenCalledTimes(2);

    expect(t.userProfileRepository.create).not.toHaveBeenCalled();
    expect(t.txUpdateMany).not.toHaveBeenCalled();
    expect(emitted(t.eventEmitter, SysEventType.ResourceUpdated)).toEqual([]);
  });
});

// ── AC-3 / AC-7 — fill a blank profile, once ─────────────────────────────────
describe('an existing user with a BLANK profile name (AC-3, AC-7)', () => {
  it.each([
    ['empty strings', { firstName: '', lastName: '' }],
    ['nulls', { firstName: null, lastName: null }],
    ['whitespace', { firstName: '  ', lastName: null }],
  ])('fills the name by compare-and-set under the advisory lock (%s)', async (_label, names) => {
    const t = build({ profiles: [existing(names)] });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }))).resolves.toEqual({
      userId: 'u-1',
      provisioned: false,
    });

    expect(t.$transaction).toHaveBeenCalledTimes(1);
    // The SAME advisory lock key provisioning takes, and it is the FIRST statement.
    const [sql, lockKey] = t.executeRaw.mock.calls[0] as [string[], string];
    expect(sql.join('?')).toContain('pg_advisory_xact_lock(hashtext(');
    expect(lockKey).toBe(`${TENANT}:DR-1`);
    expect(t.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(t.txUpdateMany.mock.invocationCallOrder[0]);

    // The compare-and-set: the row id, the version and the blank values that were READ. Any
    // concurrent write (another capture, an admin edit, the IdP) changes one of them.
    expect(t.txUpdateMany).toHaveBeenCalledTimes(1);
    expect(t.txUpdateMany.mock.calls[0][0]).toEqual({
      where: {
        id: 'p-1',
        version: 4,
        firstName: names.firstName,
        lastName: names.lastName,
        resourceStatus: { not: ResourceStatusType.DELETED },
      },
      // W3 — the actor is stamped: the service account, never the clinician.
      data: { firstName: FIRST, lastName: LAST, updatedBy: 'svc-1', version: { increment: 1 } },
    });
    // Never a provisioning act: the gate and the four-row write are not involved.
    expect(t.userRepository.create).not.toHaveBeenCalled();
    expect(t.userProfileRepository.create).not.toHaveBeenCalled();
  });

  it('writes only the part that was sent', async () => {
    const t = build({ profiles: [existing()] });

    await t.service.resolveOrProvision(input({ name: { lastName: LAST } }));

    expect((t.txUpdateMany.mock.calls[0][0] as { data: unknown }).data).toEqual({ lastName: LAST, updatedBy: 'svc-1', version: { increment: 1 } });
  });

  it('broadcasts ResourceUpdated for the UserProfile with field NAMES only, after the write', async () => {
    const t = build({ profiles: [existing()] });

    await t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }));

    const updated = emitted(t.eventEmitter, SysEventType.ResourceUpdated);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      resourceType: ResourceType.UserProfile,
      resourceId: 'p-1',
      data: { tenantId: TENANT, userId: 'u-1', fields: ['firstName', 'lastName'] },
    });
    expectNoNameLeak(t.eventEmitter, FIRST, LAST, 'DR-1');
  });

  it('is silent when the compare-and-set loses (count 0): no error, no event (AC-7)', async () => {
    const t = build({ profiles: [existing()], casCount: 0 });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }))).resolves.toEqual({
      userId: 'u-1',
      provisioned: false,
    });

    expect(t.txUpdateMany).toHaveBeenCalledTimes(1);
    expect(emitted(t.eventEmitter, SysEventType.ResourceUpdated)).toEqual([]);
  });
});

// ── W3 — who a context payload may name ─────────────────────────────────────
describe('W3 — the fill is skipped (silently) for a user a clinical payload must not rename', () => {
  it.each([
    ['a SUPER_ADMIN', { isServiceAccount: false, UserRoleAssignments: [{ tenantId: TENANT, Role: { name: 'SUPER_ADMIN' } }] }],
    ['a service account', { isServiceAccount: true, UserRoleAssignments: [{ tenantId: TENANT, Role: { name: 'DOCTOR' } }] }],
    [
      'a user with a role in another tenant',
      {
        isServiceAccount: false,
        UserRoleAssignments: [
          { tenantId: TENANT, Role: { name: 'DOCTOR' } },
          { tenantId: 'tenant-b', Role: { name: 'DOCTOR' } },
        ],
      },
    ],
    ['a user that vanished under the lock', null],
  ])('%s: no write, no event, no error', async (_label, owner) => {
    const t = build({ profiles: [existing()], owner });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }))).resolves.toEqual({
      userId: 'u-1',
      provisioned: false,
    });

    expect(t.txUserFindUnique).toHaveBeenCalledTimes(1);
    expect(t.txUpdateMany).not.toHaveBeenCalled();
    expect(emitted(t.eventEmitter, SysEventType.ResourceUpdated)).toEqual([]);
  });

  it('reads the owner under the lock, through tx, counting every non-deleted assignment', async () => {
    const t = build({ profiles: [existing()] });

    await t.service.resolveOrProvision(input({ name: { firstName: FIRST } }));

    expect(t.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(t.txUserFindUnique.mock.invocationCallOrder[0]);
    expect(t.txUserFindUnique.mock.calls[0][0]).toMatchObject({
      where: { id: 'u-1' },
      select: {
        isServiceAccount: true,
        UserRoleAssignments: { where: { resourceStatus: { not: ResourceStatusType.DELETED } } },
      },
    });
    expect(t.txUpdateMany).toHaveBeenCalledTimes(1);
  });
});

// ── AC-4 — never overwrite ───────────────────────────────────────────────────
describe('an existing user with ANY non-blank name part (AC-4)', () => {
  it.each([
    ['both set', { firstName: 'Grace', lastName: 'Hopper' }],
    ['first only', { firstName: 'Grace', lastName: '' }],
    ['last only', { firstName: null, lastName: 'Hopper' }],
  ])('writes nothing and broadcasts nothing (%s)', async (_label, names) => {
    const t = build({ profiles: [existing(names)] });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: FIRST, lastName: LAST } }))).resolves.toEqual({
      userId: 'u-1',
      provisioned: false,
    });

    // The common case stays free: no transaction, no lock.
    expect(t.$transaction).not.toHaveBeenCalled();
    expect(t.txUpdateMany).not.toHaveBeenCalled();
    expect(t.eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('takes no transaction for an existing user when no name is sent (AC-10)', async () => {
    const t = build({ profiles: [existing()] });

    await t.service.resolveOrProvision(input());

    expect(t.$transaction).not.toHaveBeenCalled();
    expect(t.eventEmitter.emit).not.toHaveBeenCalled();
  });
});

// ── AC-5 — invalid names (OQ-3) ──────────────────────────────────────────────
describe('an invalid name is refused with 400 USER_IDENTITY_NAME_INVALID (AC-5)', () => {
  const cases: Array<[string, { firstName?: string; lastName?: string }]> = [
    ['blank first name', { firstName: '   ' }],
    ['empty last name', { firstName: FIRST, lastName: '' }],
    ['over 200 characters', { firstName: 'a'.repeat(201) }],
    ['a newline', { firstName: 'Ada\nLovelace' }],
    ['a NUL', { lastName: 'Love\u0000lace' }],
    ['a tab', { lastName: 'Love\tlace' }],
    ['DEL', { lastName: 'Love\u007flace' }],
    ['a right-to-left override', { firstName: 'Ada‮ecalevol' }],
    ['a bidi isolate', { lastName: '⁧Lovelace' }],
    ['a zero-width space', { firstName: 'Ada​Lovelace' }],
    ['a zero-width space (escaped)', { firstName: 'Ada\u200bLovelace' }],
    ['a left-to-right mark', { lastName: 'Love\u200elace' }],
    ['a word joiner', { lastName: 'Love\u2060lace' }],
    ['a byte-order mark', { lastName: '﻿Lovelace' }],
    // W3 review — the deny list is now every \p{Cf} except ZWNJ/ZWJ, plus the non-Cf invisibles.
    ['a tag character (U+E0041)', { lastName: 'Love\u{e0041}lace' }],
    ['the tag block end (U+E007F)', { lastName: 'Love\u{e007f}lace' }],
    ['the tag block start (U+E0000)', { lastName: 'Love\u{e0000}lace' }],
    ['a Hangul filler (U+3164)', { lastName: 'Love\u3164lace' }],
    ['a Hangul choseong filler (U+115F)', { lastName: 'Love\u115flace' }],
    ['a Hangul jungseong filler (U+1160)', { lastName: 'Love\u1160lace' }],
    ['a halfwidth Hangul filler (U+FFA0)', { lastName: 'Love\uffa0lace' }],
    ['a Braille blank (U+2800)', { lastName: 'Love\u2800lace' }],
    ['a soft hyphen (U+00AD)', { lastName: 'Love\u00adlace' }],
    ['a combining grapheme joiner (U+034F)', { lastName: 'Love\u034flace' }],
    ['a deprecated format control (U+206A)', { lastName: 'Love\u206alace' }],
    ['a deprecated format control (U+206F)', { lastName: 'Love\u206flace' }],
    ['an interlinear annotation anchor (U+FFF9)', { lastName: 'Love\ufff9lace' }],
    ['an interlinear annotation terminator (U+FFFB)', { lastName: 'Love\ufffblace' }],
    ['a variation selector (U+FE00)', { lastName: 'Love\ufe00lace' }],
    ['a variation selector (U+FE0F)', { lastName: 'Love\ufe0flace' }],
    ['a supplementary variation selector (U+E0100)', { lastName: 'Love\u{e0100}lace' }],
    ['a supplementary variation selector (U+E01EF)', { lastName: 'Love\u{e01ef}lace' }],
    ['a Mongolian free variation selector (U+180B)', { lastName: 'Love\u180blace' }],
    ['a Mongolian free variation selector (U+180D)', { lastName: 'Love\u180dlace' }],
    ['a Mongolian vowel separator (U+180E)', { lastName: 'Love\u180elace' }],
    ['an Arabic letter mark (U+061C)', { lastName: 'Love\u061clace' }],
    ['ZWJ alone (no visible character)', { firstName: '\u200d' }],
    ['ZWNJ and spaces alone', { firstName: ' \u200c \u200c ' }],
    ['punctuation only (no letter or digit)', { firstName: '-.' }],
  ];

  it.each(cases)('refuses %s, before any lookup or write — for a new user', async (_label, name) => {
    const t = build({ profiles: [] });

    const error = await t.service.resolveOrProvision(input({ name })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'USER_IDENTITY_NAME_INVALID' });
    // The message never echoes the value.
    for (const value of Object.values(name)) {
      if (value && value.trim().length > 0) expect(JSON.stringify((error as BadRequestException).getResponse())).not.toContain(value);
    }
    expect(t.userProfileRepository.findAll).not.toHaveBeenCalled();
    expect(t.$transaction).not.toHaveBeenCalled();
  });

  it('refuses an invalid name for an existing, already-named user too (one rule, every path)', async () => {
    const t = build({ profiles: [existing({ firstName: 'Grace', lastName: 'Hopper' })] });

    await expect(t.service.resolveOrProvision(input({ name: { firstName: 'Ada‮' } }))).rejects.toBeInstanceOf(BadRequestException);
    expect(t.txUpdateMany).not.toHaveBeenCalled();
  });

  it('accepts exactly 200 characters after trim', async () => {
    const t = build({ profiles: [] });
    const name = 'a'.repeat(200);

    await t.service.resolveOrProvision(input({ name: { firstName: `  ${name}  ` } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: name });
  });

  // Owner decision 2026-11-01: ZWJ (U+200D) and ZWNJ (U+200C) are ALLOWED — Malayalam and other
  // Indic scripts need them for chillu letters and conjuncts, and Persian names for non-joining.
  it('accepts a Malayalam name written with a chillu ZWJ sequence (U+200D)', async () => {
    const t = build({ profiles: [] });
    // അനില്‍ — "Anil", old-style chillu: LA + VIRAMA + ZWJ.
    const anil = '\u0d05\u0d28\u0d3f\u0d32\u0d4d\u200d';

    await t.service.resolveOrProvision(input({ name: { firstName: anil } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: anil });
  });

  it('accepts names written with ZWNJ (U+200C) — a Malayalam conjunct break and a Persian surname', async () => {
    const t = build({ profiles: [] });
    // സന്‌തോഷ് — "Santhosh" with NA + VIRAMA + ZWNJ suppressing the conjunct.
    const santhosh = '\u0d38\u0d28\u0d4d\u200c\u0d24\u0d4b\u0d37\u0d4d';
    // علی‌زاده — "Alizadeh", ZWNJ between the two morphemes.
    const alizadeh = '\u0639\u0644\u06cc\u200c\u0632\u0627\u062f\u0647';

    await t.service.resolveOrProvision(input({ name: { firstName: santhosh, lastName: alizadeh } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: santhosh, lastName: alizadeh });
  });

  it('still refuses U+200B (zero-width space) beside an allowed ZWJ', async () => {
    const t = build({ profiles: [] });

    const error = await t.service
      .resolveOrProvision(input({ name: { firstName: '\u0d05\u0d28\u0d3f\u0d32\u0d4d\u200d\u200b' } }))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'USER_IDENTITY_NAME_INVALID' });
    expect(t.userProfileRepository.create).not.toHaveBeenCalled();
  });

  it('stores the name NFC-normalised (a decomposed é becomes the precomposed one)', async () => {
    const t = build({ profiles: [] });

    await t.service.resolveOrProvision(input({ name: { firstName: 'Jose\u0301' } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: 'Jos\u00e9' });
  });

  it('accepts non-Latin scripts and combining marks', async () => {
    const t = build({ profiles: [] });

    await t.service.resolveOrProvision(input({ name: { firstName: 'José', lastName: 'Nguyễn' } }));

    expect(t.userProfileRepository.create.mock.calls[0][0]).toMatchObject({ firstName: 'José', lastName: 'Nguyễn' });
  });
});
