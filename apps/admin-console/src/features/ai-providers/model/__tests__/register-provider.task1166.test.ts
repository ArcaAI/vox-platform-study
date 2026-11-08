/** TASK-1166 (AC-A1, AC-B2…B4) — the Register provider wizard's pure rules. */
import { describe, expect, it } from 'vitest';
import {
  classifyProbe,
  emptyConnectForm,
  picksProblem,
  registerEntriesByService,
  slugOf,
  slugProblem,
  slugify,
  testBodyOf,
  upsertBodyOf,
  type ConnectForm,
} from '../register-provider';

const form = (over: Partial<ConnectForm>): ConnectForm => ({ ...emptyConnectForm(['llm']), ...over });

describe('slug', () => {
  it('derives a gateway-valid slug from a name', () => {
    expect(slugify('LM Studio (GPU-3)')).toBe('lm-studio-gpu-3');
    expect(slugify('  Ünïcode   pool ')).toBe('unicode-pool');
  });
  it('explains invalid and reserved slugs', () => {
    expect(slugProblem('lmstudio-gpu3')).toBeNull();
    expect(slugProblem('A')).toMatch(/lowercase/);
    expect(slugProblem('openai')).toMatch(/reserved/);
    expect(slugProblem('')).toBe('Enter a slug.');
  });
  it('saves a cloud account under the vendor id', () => {
    expect(slugOf({ kind: 'cloud', vendor: 'anthropic' }, form({ slug: 'whatever' }))).toBe('anthropic');
    expect(slugOf({ kind: 'self-hosted', type: 'ollama' }, form({ slug: 'gpu-2' }))).toBe('gpu-2');
  });
});

describe('classifyProbe', () => {
  it('reads the four board states', () => {
    expect(classifyProbe({ ok: true, message: 'Connected', probe: 'auth', source: 'request', discoveredModels: ['a'] }).state).toBe('connected');
    expect(classifyProbe({ ok: true, message: 'Endpoint reachable, but it lists no models', probe: 'reachability', source: 'request' }).state).toBe('no-model-list');
    expect(classifyProbe({ ok: false, message: 'Rejected — invalid key', probe: 'auth', source: 'request' }).state).toBe('key-rejected');
    expect(classifyProbe({ ok: false, message: 'Could not reach endpoint: timeout', probe: 'reachability', source: 'request' }).state).toBe('unreachable');
  });
});

describe('request bodies', () => {
  it('saves a self-hosted type as openai-compatible with its providerType, auth mode and ceilings', () => {
    const body = upsertBodyOf(
      { kind: 'self-hosted', type: 'lm-studio' },
      form({ name: 'LM Studio (GPU-3)', baseUrl: ' https://lm.hope.example/v1 ', apiKey: 'k', authMode: 'bearer', timeoutS: '60', rpmLimit: 'x' }),
    );
    expect(body).toMatchObject({
      provider: 'openai-compatible',
      providerType: 'lm-studio',
      name: 'LM Studio (GPU-3)',
      baseUrl: 'https://lm.hope.example/v1',
      apiKey: 'k',
      enabled: true,
      timeoutS: 60,
      rpmLimit: null,
      extraJson: { authMode: 'bearer' },
    });
  });

  it('sends no key when the server takes none, and cloud vendor fields to their columns or extras', () => {
    expect(upsertBodyOf({ kind: 'self-hosted', type: 'custom' }, form({ apiKey: 'k', authMode: 'none' })).apiKey).toBeUndefined();
    const azure = upsertBodyOf({ kind: 'cloud', vendor: 'vertex' }, form({ apiKey: 'json', fields: { region: 'us-central1', project: 'p1' } }));
    expect(azure).toMatchObject({ provider: 'vertex', apiKey: 'json', region: 'us-central1', extraJson: { project: 'p1' } });
    expect(azure.providerType).toBeUndefined();
  });

  it('tests with the entered values and the vendor or type', () => {
    expect(testBodyOf({ kind: 'self-hosted', type: 'ollama' }, form({ baseUrl: 'https://o/v1', authMode: 'none', apiKey: 'ignored' }))).toEqual({
      provider: 'openai-compatible',
      baseUrl: 'https://o/v1',
      authMode: 'none',
    });
  });
});

describe('model picks', () => {
  const picks = [
    { wireModelId: 'llama-3.3-70b-instruct', selected: true, service: 'llm' as const, contextLength: '131072' },
    { wireModelId: 'mistral-small-3.2', selected: true, service: 'llm' as const, contextLength: '' },
    { wireModelId: 'whisper', selected: true, service: 'stt' as const, contextLength: '' },
    { wireModelId: 'skip-me', selected: false, service: 'llm' as const, contextLength: '' },
  ];

  it('requires a typed context length for Ollama and LM Studio (AC-B4)', () => {
    expect(picksProblem('lm-studio', picks)).toMatch(/mistral-small-3.2/);
    expect(picksProblem('hope-vllm', picks)).toBeNull();
  });

  it('groups selected picks per capability with task type, context length and plans', () => {
    const entries = registerEntriesByService(picks, ['PRO', 'ENTERPRISE']);
    expect([...entries.keys()]).toEqual(['llm', 'stt']);
    expect(entries.get('llm')).toEqual([
      { wireModelId: 'llama-3.3-70b-instruct', taskType: 'TEXT_GENERATION', contextLength: 131072, limitedToPlans: ['PRO', 'ENTERPRISE'] },
      { wireModelId: 'mistral-small-3.2', taskType: 'TEXT_GENERATION', limitedToPlans: ['PRO', 'ENTERPRISE'] },
    ]);
    expect(registerEntriesByService(picks, []).get('stt')).toEqual([{ wireModelId: 'whisper', taskType: 'AUTOMATIC_SPEECH_RECOGNITION' }]);
  });
});
