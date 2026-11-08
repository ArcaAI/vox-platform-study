/**
 * TASK-1023 (C1) — the ONE Register model sheet: Hugging Face (repo id only), MLflow (not available yet),
 * Local path (picked from the model bucket). Overrides live behind "Advanced" and are sent only when changed.
 * BUG-099 added the fourth source, Cloud provider: a platform row with a vendor id, no weights and no key field.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { LocalModelPreview, ModelInventoryReport } from '../../api/types';
import { RegisterModelSheet } from '../register-model-sheet';
import { PREVIEW, modelWith, stubFetch } from './fixtures.task1019';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const BUCKET_FILES = [
  { key: 'whisper/f16-abc/ggml-model.bin', size: 1000 },
  { key: 'whisper/f16-abc/config.json', size: 10 },
  { key: 'gemma/q4/model.gguf', size: 500 },
];

const LOCAL_PREVIEW: LocalModelPreview = {
  bucketPrefix: 'whisper/f16-abc/',
  localPath: '/mnt/models-bucket/whisper/f16-abc/ggml-model.bin',
  primaryObject: 'ggml-model.bin',
  layout: 'flat',
  files: [{ key: 'whisper/f16-abc/ggml-model.bin', size: 1000 }],
  totalBytes: 1010,
  revision: null,
  suggested: {
    slug: 'whisper-f16',
    name: 'Whisper F16',
    taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
    libraryName: 'whisper.cpp',
    format: 'WHISPER_CPP',
    servedBy: 'stt',
    architecture: 'whisper',
    computeType: 'f16',
  },
};

/** The SYSTEM `stt` rows: OpenAI is ready, Sarvam is keyless, Azure Speech is switched off, Azure AI Foundry has no row. */
const STT_CONNECTIONS = [
  { service: 'stt', provider: 'openai', slug: 'openai', isDefault: true, enabled: true, hasKey: true },
  { service: 'stt', provider: 'sarvam', slug: 'sarvam', isDefault: true, enabled: true, hasKey: false },
  { service: 'stt', provider: 'azure-speech', slug: 'azure-speech', isDefault: true, enabled: false, hasKey: true },
];

const INVENTORY: ModelInventoryReport = {
  checkedAt: '2026-09-30T10:00:00.000Z',
  counts: { available: 0, missing: 0, partial: 0, notApplicable: 0 },
  rows: [],
  unregistered: [{ bucketPrefix: 'orphan/q4-123/', layout: 'flat', slug: 'orphan', version: 'q4-123', objectCount: 2, totalBytes: 2048 }],
};

function routes(overrides: (url: string, method: string) => Response | undefined = () => undefined) {
  return stubFetch((url, method) => {
    const custom = overrides(url, method);
    if (custom) return custom;
    if (url.includes('/admin/ai-models/hub/preview')) return Response.json(PREVIEW);
    if (url.includes('/admin/ai-models/local/preview')) return Response.json(LOCAL_PREVIEW);
    if (url.includes('/admin/ai-models/inventory')) return Response.json(INVENTORY);
    if (url.includes('/storage/buckets/hope-models/files')) return Response.json(BUCKET_FILES);
    if (url.endsWith('/admin/ai-models/register-from-hub') && method === 'POST') {
      return Response.json({ model: modelWith('m-9', 'Whisper', 'DOWNLOADING'), jobId: 'job-1' }, { status: 202 });
    }
    if (url.endsWith('/admin/ai-models/register-from-path') && method === 'POST') return Response.json(modelWith('m-10', 'Whisper F16', 'DOWNLOADED'), { status: 201 });
    if (url.includes('/admin/providers/stt')) return Response.json(STT_CONNECTIONS);
    if (url.includes('/admin/providers/')) return Response.json([]);
    if (url.endsWith('/admin/ai-models') && method === 'POST') return Response.json(modelWith('m-11', 'GPT Transcribe', 'DOWNLOADED'), { status: 201 });
    return Response.json({});
  });
}

async function openSheet(props: Partial<React.ComponentProps<typeof RegisterModelSheet>> = {}) {
  renderWithProviders(<RegisterModelSheet open onOpenChange={() => {}} initialTab="HUGGINGFACE" {...props} />);
  return screen.findByRole('dialog', { name: 'Register models' });
}

async function typeRepoId(dialog: HTMLElement, value: string) {
  fireEvent.change(within(dialog).getByLabelText(/^repository id/i), { target: { value } });
}

describe('RegisterModelSheet — Hugging Face tab', () => {
  it('asks for a repository id only, shows a read-only summary after the preview, and posts { repoId } alone for an untouched form', async () => {
    const calls = routes();
    const dialog = await openSheet();
    expect(within(dialog).getByRole('tab', { name: 'Hugging Face', selected: true })).toBeDefined();
    // No hyperparameter or identity inputs are shown before "Advanced".
    expect(within(dialog).queryByLabelText(/^name/i)).toBeNull();

    await typeRepoId(dialog, 'org/whisper-ml-en');
    const summary = await within(dialog).findByRole('group', { name: 'Model summary' });
    expect(within(summary).getByText(/3 GB/)).toBeDefined();
    expect(within(summary).getByText('apache-2.0')).toBeDefined();
    expect(within(summary).getByText('Gated')).toBeDefined();
    expect(within(summary).getByText(/automatic speech recognition/i)).toBeDefined();
    expect(calls.find((call) => call.url.includes('hub/preview'))?.url).toContain('repoId=org%2Fwhisper-ml-en');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Register and download' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.url).toBe('/api/hope/admin/ai-models/register-from-hub');
    expect(post.body).toEqual({ repoId: 'org/whisper-ml-en' });
  });

  it('opens Advanced with served-by when the preview has no suggestion (suggested.servedBy null)', async () => {
    routes((url) => (url.includes('/admin/ai-models/hub/preview') ? Response.json({ ...PREVIEW, suggested: { servedBy: null } }) : undefined));
    const dialog = await openSheet();
    await typeRepoId(dialog, 'org/unknown-task');
    await within(dialog).findByRole('group', { name: 'Model summary' });
    await waitFor(() => expect(within(dialog).getByLabelText(/served by/i)).toBeDefined());
  });

  it('sends only the overrides the admin changed under Advanced', async () => {
    const calls = routes();
    const dialog = await openSheet();
    await typeRepoId(dialog, 'org/whisper-ml-en');
    await within(dialog).findByRole('group', { name: 'Model summary' });

    fireEvent.click(within(dialog).getByRole('button', { name: /advanced/i }));
    fireEvent.change(within(dialog).getByLabelText(/^name/i), { target: { value: 'My Whisper' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register and download' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toEqual({ repoId: 'org/whisper-ml-en', name: 'My Whisper' });
  });

  it('opens Advanced and asks for served-by when the gateway answers SERVED_BY_REQUIRED', async () => {
    routes((url, method) =>
      url.endsWith('/register-from-hub') && method === 'POST'
        ? Response.json({ statusCode: 400, message: 'servedBy is required', code: 'SERVED_BY_REQUIRED' }, { status: 400 })
        : undefined,
    );
    const dialog = await openSheet();
    await typeRepoId(dialog, 'org/whisper-ml-en');
    await within(dialog).findByRole('group', { name: 'Model summary' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Register and download' }));
    expect(await within(dialog).findByLabelText(/^served by/i)).toBeDefined();
    expect(within(dialog).getByRole('alert').textContent).toMatch(/served by/i);
  });

  it('a 422 HF_TOKEN_REQUIRED links to AI providers and blocks submit', async () => {
    routes((url) =>
      url.includes('hub/preview') ? Response.json({ statusCode: 422, message: 'gated', code: 'HF_TOKEN_REQUIRED' }, { status: 422 }) : undefined,
    );
    const dialog = await openSheet();
    await typeRepoId(dialog, 'org/private-model');
    const link = await within(dialog).findByRole('link', { name: /hugging face token in ai providers/i });
    expect(link.getAttribute('href')).toBe('/ai-providers');
    expect((within(dialog).getByRole('button', { name: 'Register and download' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('RegisterModelSheet — MLflow tab', () => {
  it('says it is not available yet and offers no inputs or submit', async () => {
    routes();
    const dialog = await openSheet();
    fireEvent.mouseDown(within(dialog).getByRole('tab', { name: 'MLflow' }), { button: 0 });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'MLflow' }));
    expect(await within(dialog).findByText(/registering from the internal mlflow registry is not available yet/i)).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: /^register/i })).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
  });
});

describe('RegisterModelSheet — Local path tab', () => {
  async function openLocal(props: Partial<React.ComponentProps<typeof RegisterModelSheet>> = {}) {
    const dialog = await openSheet({ initialTab: 'LOCAL', ...props });
    return dialog;
  }

  it('picks a folder from the bucket, shows /mnt/models-bucket/<prefix> and the preview, and posts register-from-path', async () => {
    const calls = routes();
    const dialog = await openLocal();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Open folder whisper' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Select folder f16-abc' }));

    expect(await within(dialog).findByText('/mnt/models-bucket/whisper/f16-abc/')).toBeDefined();
    const summary = await within(dialog).findByRole('group', { name: 'Model summary' });
    expect(within(summary).getByText('whisper.cpp')).toBeDefined();
    expect(calls.find((call) => call.url.includes('local/preview'))?.url).toContain('path=whisper%2Ff16-abc%2F');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Register' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.url).toBe('/api/hope/admin/ai-models/register-from-path');
    expect(post.body).toEqual({ path: 'whisper/f16-abc/' });
  });

  it('a suggestion from "In the bucket, not registered" fills the path in one click', async () => {
    routes();
    const dialog = await openLocal();
    fireEvent.click(await within(dialog).findByRole('button', { name: /orphan/ }));
    expect(await within(dialog).findByText('/mnt/models-bucket/orphan/q4-123/')).toBeDefined();
  });

  it('opens with a preselected prefix (the "In bucket, not registered" drawer hand-off)', async () => {
    const calls = routes();
    const dialog = await openLocal({ initialLocalPath: 'orphan/q4-123/' });
    expect(await within(dialog).findByText('/mnt/models-bucket/orphan/q4-123/')).toBeDefined();
    await waitFor(() => expect(calls.some((call) => call.url.includes('local/preview'))).toBe(true));
  });

  it('shows the gateway message for an empty path (404 PATH_EMPTY) and keeps submit disabled', async () => {
    routes((url) => (url.includes('local/preview') ? Response.json({ statusCode: 404, message: 'Nothing under that path', code: 'PATH_EMPTY' }, { status: 404 }) : undefined));
    const dialog = await openLocal({ initialLocalPath: 'nothing/' });
    expect(await within(dialog).findByText(/holds no model files/i)).toBeDefined();
    expect((within(dialog).getByRole('button', { name: 'Register' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('RegisterModelSheet — Cloud provider tab (BUG-099)', () => {
  const openCloud = () => openSheet({ initialTab: 'CLOUD' });

  /** Picks one option of a Radix select; `group` narrows a vendor that serves two capabilities. */
  async function choose(combobox: HTMLElement, option: string, group?: string) {
    fireEvent.click(combobox);
    const scope = group ? within(await screen.findByRole('group', { name: group })) : screen;
    fireEvent.click(await scope.findByRole('option', { name: option }));
  }

  const chooseProvider = (dialog: HTMLElement, option: string, group: string) => choose(within(dialog).getByRole('combobox', { name: /^provider/i }), option, group);

  function fillIdentity(dialog: HTMLElement, wireId = 'gpt-transcribe', name = 'GPT Transcribe') {
    fireEvent.change(within(dialog).getByLabelText(/^vendor model id/i), { target: { value: wireId } });
    fireEvent.change(within(dialog).getByLabelText(/^display name/i), { target: { value: name } });
  }

  const registerButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Register' }) as HTMLButtonElement;

  it('is the last tab of the sheet, after From a provider', async () => {
    routes();
    const dialog = await openSheet();
    expect(within(dialog).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['From a provider', 'Hugging Face', 'MLflow', 'Local path', 'Cloud provider']);
  });

  it('opens from the tab and shows the form', async () => {
    routes();
    const dialog = await openSheet();
    const tab = within(dialog).getByRole('tab', { name: 'Cloud provider' });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
    expect(await within(dialog).findByLabelText(/^vendor model id/i)).toBeDefined();
  });

  it('offers only the cloud vendors of the capabilities a model row can serve, grouped by capability', async () => {
    routes();
    const dialog = await openCloud();
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^provider/i }));
    const groupOptions = async (group: string) => within(await screen.findByRole('group', { name: group })).getAllByRole('option').map((option) => option.textContent);
    expect(await groupOptions('Text generation')).toEqual(['Azure OpenAI', 'Amazon Bedrock', 'OpenAI', 'Anthropic', 'Google Vertex AI']);
    expect(await groupOptions('Speech-to-text')).toEqual(['Azure Speech', 'Azure AI Foundry', 'Sarvam', 'OpenAI']);
    expect(await groupOptions('Text-to-speech')).toEqual(['Azure Speech', 'Sarvam']);
    for (const engine of ['LM Studio', 'Ollama', 'vLLM', 'Qdrant Cloud', 'Hugging Face Hub']) expect(screen.queryByRole('option', { name: engine })).toBeNull();
  });

  it('posts a CLOUD row to the existing route: vendor id on the wire, no weights, a derived slug', async () => {
    const calls = routes();
    const onOpenChange = vi.fn();
    renderWithProviders(<RegisterModelSheet open onOpenChange={onOpenChange} initialTab="CLOUD" />);
    const dialog = await screen.findByRole('dialog', { name: 'Register models' });
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    fillIdentity(dialog);

    const summary = await within(dialog).findByRole('group', { name: 'Model summary' });
    expect(within(summary).getByText('openai-gpt-transcribe')).toBeDefined();

    fireEvent.click(registerButton(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST')!;
    expect(post.url).toBe('/api/hope/admin/ai-models');
    expect(post.body).toEqual({
      name: 'GPT Transcribe',
      slug: 'openai-gpt-transcribe',
      category: 'AUDIO',
      taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
      modelType: 'BASE_MODEL',
      source: 'LOCAL',
      sourceUri: 'gpt-transcribe',
      format: 'CLOUD_API',
      libraryName: 'openai',
      servedBy: 'stt',
      deploymentKind: 'CLOUD',
      wireModelId: 'gpt-transcribe',
      provider: 'openai',
      computeType: 'cloud',
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('keeps the task types to what the chosen capability governs, and resets the task when the capability changes', async () => {
    const calls = routes();
    const dialog = await openCloud();
    const taskType = () => within(dialog).getByRole('combobox', { name: /^task type/i });

    await chooseProvider(dialog, 'Azure OpenAI', 'Text generation');
    expect(taskType().textContent).toMatch(/text generation/i);
    fireEvent.click(taskType());
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Text generation', 'Text-to-text generation', 'Summarization', 'Translation', 'Guardrail screen']);
    fireEvent.click(screen.getByRole('option', { name: 'Summarization' }));
    await waitFor(() => expect(taskType().textContent).toMatch(/summarization/i));

    await chooseProvider(dialog, 'Azure Speech', 'Text-to-speech');
    await waitFor(() => expect(taskType().textContent).toMatch(/text to speech/i));

    fillIdentity(dialog, 'en-US-Ava', 'Ava');
    fireEvent.click(registerButton(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toMatchObject({ taskType: 'TEXT_TO_SPEECH', provider: 'azure', libraryName: 'azure-speech', servedBy: 'tts', category: 'AUDIO', slug: 'azure-en-us-ava' });
  });

  it('asks for no credential: no key field exists, and it says where keys live with a link to AI providers', async () => {
    const calls = routes();
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    fillIdentity(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: /advanced/i }));

    expect(within(dialog).queryByLabelText(/key|secret|token|password|credential/i)).toBeNull();
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Manage keys on AI providers' }).getAttribute('href')).toBe('/ai-providers');

    fireEvent.click(registerButton(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(Object.keys(calls.find((call) => call.method === 'POST')!.body as object).filter((field) => /key|secret|token|credential/i.test(field))).toEqual([]);
  });

  it('keeps Register disabled and says what is missing until every field is usable', async () => {
    const calls = routes();
    const dialog = await openCloud();
    expect(registerButton(dialog).disabled).toBe(true);
    expect(within(dialog).getByText('Choose a provider.')).toBeDefined();

    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    expect(await within(dialog).findByText('Enter the vendor model id.')).toBeDefined();

    fireEvent.change(within(dialog).getByLabelText(/^vendor model id/i), { target: { value: '   ' } });
    expect(within(dialog).getByText('Enter the vendor model id.')).toBeDefined();

    fireEvent.change(within(dialog).getByLabelText(/^vendor model id/i), { target: { value: '***' } });
    expect(within(dialog).getByText('The vendor model id needs at least one letter or digit.')).toBeDefined();

    fireEvent.change(within(dialog).getByLabelText(/^vendor model id/i), { target: { value: 'gpt-transcribe' } });
    expect(within(dialog).getByText('Enter a display name.')).toBeDefined();
    expect(registerButton(dialog).disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText(/^display name/i), { target: { value: 'GPT Transcribe' } });
    expect(registerButton(dialog).disabled).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: /advanced/i }));
    fireEvent.change(within(dialog).getByLabelText(/^slug/i), { target: { value: 'Not A Slug' } });
    expect(within(dialog).getByText(/slug must be lowercase/i)).toBeDefined();
    expect(registerButton(dialog).disabled).toBe(true);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows a refused registration in the sheet and keeps the form, opening Advanced when the slug is the problem', async () => {
    routes((url, method) =>
      url.endsWith('/admin/ai-models') && method === 'POST'
        ? Response.json({ statusCode: 400, message: "Model with slug 'openai-gpt-transcribe' already exists" }, { status: 400 })
        : undefined,
    );
    const onOpenChange = vi.fn();
    renderWithProviders(<RegisterModelSheet open onOpenChange={onOpenChange} initialTab="CLOUD" />);
    const dialog = await screen.findByRole('dialog', { name: 'Register models' });
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    fillIdentity(dialog);
    fireEvent.click(registerButton(dialog));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain("Model with slug 'openai-gpt-transcribe' already exists");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect((within(dialog).getByLabelText(/^vendor model id/i) as HTMLInputElement).value).toBe('gpt-transcribe');
    expect(await within(dialog).findByLabelText(/^slug/i)).toBeDefined();
  });

  it('sends the slug the admin typed under Advanced in place of the derived one', async () => {
    const calls = routes();
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    fillIdentity(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: /advanced/i }));
    fireEvent.change(within(dialog).getByLabelText(/^slug/i), { target: { value: 'transcribe-eu' } });
    fireEvent.click(registerButton(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toMatchObject({ slug: 'transcribe-eu' });
  });

  it('reads the SYSTEM row of the chosen capability and raises no warning when it is enabled and keyed', async () => {
    const calls = routes();
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    expect(await within(dialog).findByText(/openai has a platform key/i)).toBeDefined();
    expect(within(dialog).queryByRole('link', { name: 'Add a key on AI providers' })).toBeNull();
    expect(calls.find((call) => call.url.includes('/admin/providers/stt'))?.url).toContain('tenantId=00000000-0000-0000-0000-000000000000');
  });

  it.each([
    ['no row', 'Azure AI Foundry'],
    ['a keyless row', 'Sarvam'],
    ['a disabled row', 'Azure Speech'],
  ])('says plainly that %s means no platform key, links to AI providers, and does not block registering', async (_case, vendor) => {
    routes();
    const dialog = await openCloud();
    await chooseProvider(dialog, vendor, 'Speech-to-text');
    const notice = await within(dialog).findByText(new RegExp(`${vendor} has no enabled platform connection with a key`, 'i'));
    expect(notice.textContent).toMatch(/only tenants with their own key/i);
    expect(within(dialog).getByRole('link', { name: 'Add a key on AI providers' }).getAttribute('href')).toBe('/ai-providers');
    fillIdentity(dialog);
    expect(registerButton(dialog).disabled).toBe(false);
  });

  describe('Azure OpenAI deployment on the platform connection', () => {
    const azureRow = (deploymentName: string | null) => (url: string) =>
      url.includes('/admin/providers/llm') ? Response.json([{ service: 'llm', provider: 'azure', slug: 'azure', isDefault: true, enabled: true, hasKey: true, deploymentName }]) : undefined;
    const warning = (dialog: HTMLElement) => within(dialog).queryByText(/requests for this model will use/i);

    async function openAzure(deploymentName: string | null, wireId: string) {
      routes(azureRow(deploymentName));
      const dialog = await openCloud();
      await chooseProvider(dialog, 'Azure OpenAI', 'Text generation');
      await within(dialog).findByText(/azure openai has a platform key/i);
      fillIdentity(dialog, wireId, 'Model');
      return dialog;
    }

    it('names the deployment when it differs from the id entered, and does not block registering', async () => {
      const dialog = await openAzure('gpt-4o-prod', 'gpt-5.4-mini');
      const notice = warning(dialog);
      expect(notice?.textContent).toContain('gpt-4o-prod');
      expect(notice?.textContent).toMatch(/not the id entered/i);
      expect(notice?.textContent).toMatch(/serves every platform azure model/i);
      expect(registerButton(dialog).disabled).toBe(false);
    });

    it('says nothing when the deployment matches the id entered', async () => {
      const dialog = await openAzure('gpt-5.4-mini', ' gpt-5.4-mini ');
      expect(warning(dialog)).toBeNull();
    });

    it.each([[null], ['']])('says nothing when the connection has no deployment name (%j)', async (deploymentName) => {
      const dialog = await openAzure(deploymentName, 'gpt-5.4-mini');
      expect(warning(dialog)).toBeNull();
    });

    it('says nothing before an id is entered', async () => {
      const dialog = await openAzure('gpt-4o-prod', '');
      expect(warning(dialog)).toBeNull();
    });

    it('does not apply to another vendor, or to Azure under another capability', async () => {
      routes((url) => {
        const row = { isDefault: true, enabled: true, hasKey: true, deploymentName: 'gpt-4o-prod' };
        if (url.includes('/admin/providers/llm')) return Response.json([{ ...row, service: 'llm', provider: 'openai' }]);
        if (url.includes('/admin/providers/tts')) return Response.json([{ ...row, service: 'tts', provider: 'azure' }]);
        return undefined;
      });
      const dialog = await openCloud();
      await chooseProvider(dialog, 'OpenAI', 'Text generation');
      await within(dialog).findByText(/openai has a platform key/i);
      fillIdentity(dialog, 'gpt-5.4-mini', 'Model');
      expect(warning(dialog)).toBeNull();

      await chooseProvider(dialog, 'Azure Speech', 'Text-to-speech');
      await within(dialog).findByText(/azure speech has a platform key/i);
      expect(warning(dialog)).toBeNull();
    });
  });

  it('does not count a sibling connection as the platform row of the provider', async () => {
    routes((url) =>
      url.includes('/admin/providers/stt') ? Response.json([{ service: 'stt', provider: 'openai', slug: 'openai-eu', isDefault: false, enabled: true, hasKey: true }]) : undefined,
    );
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    expect(await within(dialog).findByText(/openai has no enabled platform connection with a key/i)).toBeDefined();
  });

  it('says it could not check when the connection read fails, rather than claiming either answer', async () => {
    routes((url) => (url.includes('/admin/providers/stt') ? Response.json({ statusCode: 500, message: 'boom' }, { status: 500 }) : undefined));
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    expect(await within(dialog).findByText(/could not check the platform connection/i)).toBeDefined();
    expect(within(dialog).queryByText(/has a platform key/i)).toBeNull();
    expect(within(dialog).queryByText(/has no enabled platform connection/i)).toBeNull();
  });

  it('shows a skeleton while the connection is read', async () => {
    let release: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    stubFetch((url) => (url.includes('/admin/providers/stt') ? pending : Response.json({})));
    const dialog = await openCloud();
    await chooseProvider(dialog, 'OpenAI', 'Speech-to-text');
    expect(await within(dialog).findByRole('status', { name: 'Checking the platform connection' })).toBeDefined();
    release(Response.json(STT_CONNECTIONS));
    expect(await within(dialog).findByText(/openai has a platform key/i)).toBeDefined();
  });

  it('has no axe violations with the form filled and the missing-key notice showing', async () => {
    routes();
    const dialog = await openCloud();
    await chooseProvider(dialog, 'Sarvam', 'Speech-to-text');
    fillIdentity(dialog, 'saaras:v4', 'Saaras v4');
    await within(dialog).findByText(/sarvam has no enabled platform connection with a key/i);
    fireEvent.click(within(dialog).getByRole('button', { name: /advanced/i }));
    await within(dialog).findByLabelText(/^slug/i);
    expect((await axe(dialog)).violations).toHaveLength(0);
  });
});

describe('RegisterModelSheet — a11y', () => {
  it.each(['HUGGINGFACE', 'MLFLOW', 'LOCAL', 'CLOUD'] as const)('has no axe violations on the %s tab', async (tab) => {
    routes();
    const dialog = await openSheet({ initialTab: tab });
    await waitFor(async () => expect((await axe(dialog)).violations).toHaveLength(0));
  });
});
