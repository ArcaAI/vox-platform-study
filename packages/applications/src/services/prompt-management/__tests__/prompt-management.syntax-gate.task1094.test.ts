/**
 * TASK-1094 M12 — a template that does not parse is refused at the server, not only by the editor.
 *
 *  - create / createPersonal / update-with-new-content / approve parse the body with the SAME
 *    function the editor lint and the runtime use (`templateSyntaxProblems`), and refuse with 400.
 *  - Nothing is written when the body is refused.
 */
import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PromptManagementService } from '../prompt-management.service';

const TENANT = 'tenant-1';
const BROKEN = 'Summarise {{ transcript as SOAP.';

const cls = {
  get: vi.fn((key: string) => {
    if (key === 'user') return { id: 'admin-1', roles: [] };
    if (key === 'tenantId') return TENANT;
    if (key === 'userAbility') return { can: () => true };
    return null;
  }),
  set: vi.fn(),
};
const events = { emit: vi.fn() };
const tx = { __tx: true };
const databaseService = { baseClient: { $transaction: vi.fn(async (work: (t: unknown) => unknown) => work(tx)) } };
const templateRepo = {
  findById: vi.fn(),
  findByName: vi.fn(async () => null),
  create: vi.fn(async (t: unknown) => t),
  updateWithVersion: vi.fn(),
};
const versionRepo = {
  findLatestVersion: vi.fn(async () => null),
  findMaxVersionNumber: vi.fn(async () => 1),
  create: vi.fn(async (v: unknown) => v),
};

function stored(content: string) {
  return {
    id: 'tpl-1',
    tenantId: TENANT,
    name: 'SOAP',
    description: null,
    content,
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
    hasChanges: true,
    incrementVersion: vi.fn(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function makeService() {
  const positional: unknown[] = [templateRepo, versionRepo, {}, {}, events, cls, databaseService, ...Array.from({ length: 12 }, () => undefined), undefined];
  return new (PromptManagementService as unknown as new (...args: unknown[]) => PromptManagementService)(...positional);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('prompt template syntax gate (M12)', () => {
  it('createPromptTemplate refuses a body that does not parse with 400 and writes nothing', async () => {
    const error = await makeService()
      .createPromptTemplate({ name: 'Broken', content: BROKEN, category: 'SYSTEM' } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toMatch(/syntax/i);
    expect(templateRepo.create).not.toHaveBeenCalled();
    expect(versionRepo.create).not.toHaveBeenCalled();
  });

  it('createPromptTemplate still accepts a body that parses', async () => {
    templateRepo.create.mockImplementationOnce(async () => stored('Summarise {{transcript}}.'));
    await expect(
      makeService().createPromptTemplate({ name: 'Fine', content: 'Summarise {{transcript}}.', category: 'SYSTEM' } as never),
    ).resolves.toBeDefined();
    expect(templateRepo.create).toHaveBeenCalled();
  });

  it('createPersonal refuses a body that does not parse', async () => {
    await expect(makeService().createPersonal({ name: 'Broken', content: BROKEN, category: 'SYSTEM' } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(templateRepo.create).not.toHaveBeenCalled();
  });

  it('updatePromptTemplate refuses new content that does not parse', async () => {
    templateRepo.findById.mockResolvedValue(stored('Summarise {{transcript}}.'));
    await expect(
      makeService().updatePromptTemplate('tpl-1', { content: BROKEN, expectedVersion: 2 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('approveTemplate refuses a stored body that does not parse, before anything is written', async () => {
    templateRepo.findById.mockResolvedValue(stored(BROKEN));
    const error = await makeService()
      .approveTemplate('tpl-1', { expectedVersion: 2 } as never)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).message).toMatch(/syntax/i);
    expect(databaseService.baseClient.$transaction).not.toHaveBeenCalled();
    expect(templateRepo.updateWithVersion).not.toHaveBeenCalled();
  });
});
