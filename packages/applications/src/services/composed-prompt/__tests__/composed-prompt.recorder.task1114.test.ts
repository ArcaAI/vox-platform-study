/**
 * TASK-1114 AC-6 (gateway half) — a composed-prompt record can be stored under an id the CALLER
 * chose, so the run's `prompt.composed` / `model.response` events can name it before it exists.
 *
 *  - `POST internal/composed-prompts` accepts an optional uuid `id`; a record that already has that
 *    id in the tenant is a no-op (the endpoint still answers 202 — `acceptInternal` never throws);
 *  - a gateway call with no explicit id uses the CLS key `composedPromptId` when an agent run set
 *    one, read at `record()` time (the call's own context), not later in the background write;
 *  - the run is told which id was recorded (and the sizes, never the messages) through the CLS
 *    observer, and an observer that throws can never fail or slow the call.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COMPOSED_PROMPT_ID_CLS_KEY, COMPOSED_PROMPT_OBSERVER_CLS_KEY, ComposedPromptRecorder } from '../composed-prompt.recorder';
import { ComposedPromptService } from '../composed-prompt.service';
import { RecordComposedPromptRequest } from '../dto/composed-prompt.dto';

const TENANT = 'tenant-a';
const ID = '01922f6e-7a00-7c3e-9f00-000000000001';
const clsStore: Record<string, unknown> = {};
const cls = {
  get: vi.fn((key: string) => clsStore[key]),
  set: vi.fn((key: string, value: unknown) => {
    clsStore[key] = value;
  }),
  run: vi.fn(async (_options: unknown, work: () => unknown) => work()),
};
const events = { emit: vi.fn() };
const secrets = { encrypt: vi.fn(), decrypt: vi.fn(), getPhiTransitKeyName: () => 'hope-phi' };
const repository = {
  encryptText: vi.fn(async (_s: unknown, plaintext: string) => ({ ciphertext: Buffer.from(`ct:${plaintext.length}`), keyVersion: 3 })),
  create: vi.fn(async (entity: unknown) => entity),
  findByIdOrNull: vi.fn(async (_id: string): Promise<unknown> => null),
};
const input = {
  tenantId: TENANT,
  agentSlug: 'scribe',
  phase: 'invoke',
  provider: 'azure',
  locality: 'cloud' as const,
  system: 'SYSTEM about Ada Lovelace',
  user: 'USER transcript',
};

const recorder = (withSecrets = true) => new ComposedPromptRecorder(repository as never, events as never, cls as never, (withSecrets ? secrets : undefined) as never);
const flush = () => new Promise((resolve) => setImmediate(resolve)).then(() => new Promise((resolve) => setImmediate(resolve)));

beforeEach(async () => {
  // A previous test's scheduled background write must land before this test's mocks are reset.
  await flush();
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
});

describe('a caller-supplied id', () => {
  it('stores the record under that id', async () => {
    const saved = await recorder().write({ ...input, id: ID });
    const persisted = repository.create.mock.calls[0]![0] as { id: string; tenantId: string; phase: string; sha256: string };
    expect(persisted.id).toBe(ID);
    expect(persisted).toMatchObject({ tenantId: TENANT, phase: 'invoke', provider: 'azure' });
    expect(persisted.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(saved?.id).toBe(ID);
  });

  it('is a NO-OP when the tenant already holds a record with that id — nothing encrypted, nothing written', async () => {
    repository.findByIdOrNull.mockResolvedValueOnce({ id: ID, tenantId: TENANT });
    expect(await recorder().write({ ...input, id: ID })).toBeNull();
    expect(repository.findByIdOrNull).toHaveBeenCalledWith(ID);
    expect(repository.encryptText).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
    // The existence check runs inside the record's own tenant.
    expect(cls.set).toHaveBeenCalledWith('tenantId', TENANT);
  });

  it('a concurrent duplicate (unique violation on create) is also a no-op, not a failure', async () => {
    repository.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(recorder().write({ ...input, id: ID })).resolves.toBeNull();
  });

  it('without an id the record gets a fresh one and no existence check is made', async () => {
    await recorder().write(input);
    expect(repository.findByIdOrNull).not.toHaveBeenCalled();
    const persisted = repository.create.mock.calls[0]![0] as { id: string };
    expect(persisted.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(persisted.id).not.toBe(ID);
  });
});

describe('the CLS composedPromptId (gateway agent runs)', () => {
  it('is used when the input carries no id — read at record() time, not in the background write', async () => {
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = ID;
    recorder().record(input);
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = 'something-else';
    await flush();
    expect((repository.create.mock.calls[0]![0] as { id: string }).id).toBe(ID);
  });

  it('an explicit input id wins over the CLS key', async () => {
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = 'cls-id';
    recorder().record({ ...input, id: ID });
    await flush();
    expect((repository.create.mock.calls[0]![0] as { id: string }).id).toBe(ID);
  });

  it('tells the run`s observer which id it recorded and the SIZES — never the messages', () => {
    const observer = vi.fn();
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = ID;
    clsStore[COMPOSED_PROMPT_OBSERVER_CLS_KEY] = observer;
    recorder().record(input);
    expect(observer).toHaveBeenCalledTimes(1);
    expect(observer).toHaveBeenCalledWith({
      id: ID,
      provider: 'azure',
      locality: 'cloud',
      phase: 'invoke',
      systemChars: input.system.length,
      userChars: input.user.length,
    });
    expect(JSON.stringify(observer.mock.calls)).not.toContain('Ada Lovelace');
  });

  it('does not announce an id it will never store (no Transit-capable secrets provider)', () => {
    const observer = vi.fn();
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = ID;
    clsStore[COMPOSED_PROMPT_OBSERVER_CLS_KEY] = observer;
    recorder(false).record(input);
    expect(observer).not.toHaveBeenCalled();
  });

  it('an observer that throws never fails the call, and the record is still written', async () => {
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = ID;
    clsStore[COMPOSED_PROMPT_OBSERVER_CLS_KEY] = () => {
      throw new Error('observer broke');
    };
    expect(() => recorder().record(input)).not.toThrow();
    await flush();
    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it('a junk CLS value is ignored (fresh id, no observer call)', async () => {
    const observer = vi.fn();
    clsStore[COMPOSED_PROMPT_ID_CLS_KEY] = 42;
    clsStore[COMPOSED_PROMPT_OBSERVER_CLS_KEY] = observer;
    recorder().record(input);
    await flush();
    expect(observer).not.toHaveBeenCalled();
    expect((repository.create.mock.calls[0]![0] as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('POST internal/composed-prompts — the id field', () => {
  const body = { phase: 'workflow', provider: 'lm-studio', locality: 'local', system: 's', user: 'u' };

  it('accepts an optional uuid id (a uuidv7 included) and refuses anything else', () => {
    expect(validateSync(plainToInstance(RecordComposedPromptRequest, body))).toEqual([]);
    expect(validateSync(plainToInstance(RecordComposedPromptRequest, { ...body, id: ID }))).toEqual([]);
    const errors = validateSync(plainToInstance(RecordComposedPromptRequest, { ...body, id: 'not-a-uuid' }));
    expect(errors.map((error) => error.property)).toEqual(['id']);
  });

  it('acceptInternal hands the id to the recorder and returns at once', () => {
    const record = vi.fn();
    const service = new ComposedPromptService(repository as never, { record } as never, events as never, cls as never);
    service.acceptInternal(Object.assign(new RecordComposedPromptRequest(), { ...body, locality: 'local' as const, id: ID }), TENANT);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, id: ID, phase: 'workflow' }));
  });
});
