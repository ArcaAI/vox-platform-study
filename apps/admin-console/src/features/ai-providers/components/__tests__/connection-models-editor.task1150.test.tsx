/**
 * TASK-1150 AC-37 — models on a custom endpoint carry their task and capabilities.
 *
 * The standard `/models` listing reports only ids, so everything else is the admin's to confirm:
 * discovered ids prefill the list (and any context size the engine reported), each model says what
 * it does and what it can do, an id the admin typed is marked as typed, and a server with no listing
 * is explained rather than left as a disabled button.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ConnectionModelsEditor } from '../connection-models-editor';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

function stubModelsRoute(capture: { body?: { models: Record<string, unknown>[] } } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/session') return Response.json({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, isElevated: false });
      if (url.includes('/models')) {
        capture.body = JSON.parse(String(init?.body));
        return Response.json({ provider: 'openai-compatible', models: [] });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return capture;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const SAVED_LLM = {
  id: 'm-1',
  slug: 'lab-qwen3',
  name: 'Qwen 3',
  wireModelId: 'qwen3',
  taskType: 'TEXT_GENERATION',
  capabilities: { contextLength: 32768, supportsStreaming: true, structuredOutput: 'json_object' as const },
};

describe('ConnectionModelsEditor on a custom endpoint — capabilities (AC-37)', () => {
  it('shows what an LLM can do, and round-trips what the server holds', () => {
    stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="lab" label="Lab" models={[SAVED_LLM]} selfHost />);

    expect((screen.getByLabelText('Context size') as HTMLInputElement).value).toBe('32768');
    expect(screen.getByRole('checkbox', { name: 'Streams responses' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('Structured output').textContent).toMatch(/JSON object/);
    // Speech-only fields stay out of a text model.
    expect(screen.queryByLabelText('Voices')).toBeNull();
  });

  it('shows voices and audio formats for a speech-synthesis model, and no context size', () => {
    stubModelsRoute();
    renderWithProviders(
      <ConnectionModelsEditor
        service="tts"
        slug="lab"
        label="Lab"
        selfHost
        models={[{ ...SAVED_LLM, taskType: 'TEXT_TO_SPEECH', wireModelId: 'kokoro', capabilities: { voices: ['alloy', 'nova'], audioFormats: ['mp3'] } }]}
      />,
    );

    expect((screen.getByLabelText('Voices') as HTMLInputElement).value).toBe('alloy, nova');
    expect(screen.getByRole('checkbox', { name: 'MP3' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('checkbox', { name: 'WAV' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByLabelText('Context size')).toBeNull();
    expect(screen.queryByLabelText('Structured output')).toBeNull();
  });

  it('sends the capabilities with the whole list on save, parsing the voice list', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(
      <ConnectionModelsEditor
        service="tts"
        slug="lab"
        label="Lab"
        selfHost
        models={[{ ...SAVED_LLM, taskType: 'TEXT_TO_SPEECH', wireModelId: 'kokoro', capabilities: {} }]}
      />,
    );

    fireEvent.change(screen.getByLabelText('Voices'), { target: { value: 'alloy,  nova ,' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'WAV' }));
    fireEvent.click(screen.getByRole('button', { name: /save model list for lab/i }));

    await waitFor(() => expect(capture.body).toBeDefined());
    expect(capture.body!.models[0]).toMatchObject({
      wireModelId: 'kokoro',
      taskType: 'TEXT_TO_SPEECH',
      capabilities: { voices: ['alloy', 'nova'], audioFormats: ['wav'] },
    });
  });

  it('sends a typed context size as a number', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="lab" label="Lab" selfHost models={[{ ...SAVED_LLM, capabilities: {} }]} />);

    fireEvent.change(screen.getByLabelText('Context size'), { target: { value: '8192' } });
    fireEvent.click(screen.getByRole('button', { name: /save model list for lab/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect((capture.body!.models[0]!.capabilities as Record<string, unknown>).contextLength).toBe(8192);
  });

  it('drops a context size that was cleared', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="lab" label="Lab" selfHost models={[SAVED_LLM]} />);

    fireEvent.change(screen.getByLabelText('Context size'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save model list for lab/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect(capture.body!.models[0]!.capabilities).not.toHaveProperty('contextLength');
  });

  it('refuses a context size that is not a whole number above zero', () => {
    stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="lab" label="Lab" selfHost models={[{ ...SAVED_LLM, capabilities: {} }]} />);

    fireEvent.change(screen.getByLabelText('Context size'), { target: { value: '-4' } });
    expect((screen.getByRole('button', { name: /save model list for lab/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/context size/i);
  });

  it('offers only the task types the service governs', async () => {
    stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="stt" slug="lab" label="Lab" selfHost models={[]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Add model to Lab' }));
    fireEvent.click(screen.getByRole('combobox', { name: /task for/i }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Speech recognition', 'Speaker diarization']);
  });
});

describe('ConnectionModelsEditor on a custom endpoint — discovery (AC-37)', () => {
  it('prefills discovered ids with the context size the engine reported, and marks them discovered', () => {
    stubModelsRoute();
    renderWithProviders(
      <ConnectionModelsEditor
        service="llm"
        slug="lab"
        label="Lab"
        selfHost
        models={[]}
        discoveredModels={['qwen3', 'llama3']}
        discoveredCapabilities={{ qwen3: { contextLength: 40960, engineCapabilities: ['chat'] } }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));

    const contexts = screen.getAllByLabelText('Context size') as HTMLInputElement[];
    expect(contexts.map((input) => input.value)).toEqual(['40960', '']);
    expect(screen.getAllByText('Discovered')).toHaveLength(2);
    expect(screen.queryByText('Typed')).toBeNull();
  });

  it('marks an id the admin typed as typed, once the server’s list is known', () => {
    stubModelsRoute();
    renderWithProviders(
      <ConnectionModelsEditor
        service="llm"
        slug="lab"
        label="Lab"
        selfHost
        models={[SAVED_LLM, { ...SAVED_LLM, id: 'm-2', wireModelId: 'my-private-finetune', name: 'Private' }]}
        discoveredModels={['qwen3']}
      />,
    );

    expect(within(screen.getByRole('group', { name: 'Model qwen3' })).getByText('Discovered')).toBeDefined();
    expect(within(screen.getByRole('group', { name: 'Model my-private-finetune' })).getByText('Typed')).toBeDefined();
  });

  it('explains a server with no model listing, and still lets ids be typed', () => {
    stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="lab" label="Lab" selfHost models={[]} listingMissing />);

    expect(screen.getByText(/does not list its models/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Add model to Lab' }));
    expect(screen.getAllByLabelText(/model \/ deployment id/i)).toHaveLength(1);
  });

  it('has no axe violations with the capability fields open', async () => {
    stubModelsRoute();
    const { container } = renderWithProviders(
      <ConnectionModelsEditor service="llm" slug="lab" label="Lab" selfHost models={[SAVED_LLM]} discoveredModels={['qwen3']} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ConnectionModelsEditor on a cloud connection — context size', () => {
  // A note cannot be planned on a model with no declared window (NOTE_MODEL_CONTEXT_UNDECLARED), and the
  // listing cannot supply it, so the admin is told at the form, not by a failed note.
  describe('a text model with no context size', () => {
    const WARNING = /can't write clinical notes/i;
    const row = (capabilities: Record<string, unknown>) => ({ ...SAVED_LLM, capabilities });

    it.each(['openai-compatible', 'azure'])('warns on %s, tied to the field, and clears when one is typed', (slug) => {
      stubModelsRoute();
      renderWithProviders(
        <ConnectionModelsEditor service="llm" slug={slug} label="Lab" tenantId="t-1" models={[row({})]} selfHost={slug === 'openai-compatible'} />,
      );
      const warning = screen.getByText(WARNING);
      const field = screen.getByLabelText(/context size/i);
      expect(field.getAttribute('aria-describedby')).toBe(warning.id);
      fireEvent.change(field, { target: { value: '32768' } });
      expect(screen.queryByText(WARNING)).toBeNull();
      expect(field.getAttribute('aria-describedby')).toBeNull();
    });

    it('does not warn when one is held, or on a blank new row, and never blocks the save', async () => {
      const capture = stubModelsRoute();
      renderWithProviders(<ConnectionModelsEditor service="llm" slug="azure" label="Lab" tenantId="t-1" models={[SAVED_LLM]} />);
      expect(screen.queryByText(WARNING)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /add model/i }));
      expect(screen.queryByText(WARNING)).toBeNull();
      cleanup();
      renderWithProviders(<ConnectionModelsEditor service="llm" slug="azure" label="Lab" tenantId="t-1" models={[row({})]} />);
      fireEvent.change(screen.getByLabelText(/display name/i), { target: { value: 'Qwen 3 lab' } });
      fireEvent.click(screen.getByRole('button', { name: /save model list/i }));
      await waitFor(() => expect(capture.body).toBeDefined());
    });

    it('does not warn on a speech model', () => {
      stubModelsRoute();
      renderWithProviders(<ConnectionModelsEditor service="stt" slug="azure" label="Lab" tenantId="t-1" models={[row({})]} />);
      expect(screen.queryByText(WARNING)).toBeNull();
    });
  });

  it('sends a typed context size for a cloud text model, so it can be a note-plan fallback', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="openai" label="OpenAI" models={[{ ...SAVED_LLM, capabilities: {} }]} />);

    fireEvent.change(screen.getByLabelText('Context size'), { target: { value: '128000' } });
    fireEvent.click(screen.getByRole('button', { name: /save model list for openai/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect(capture.body!.models[0]).toMatchObject({ wireModelId: 'qwen3', capabilities: { contextLength: 128000 } });
  });

  it('keeps showing and resending the context size the server already holds', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(<ConnectionModelsEditor service="llm" slug="openai" label="OpenAI" models={[SAVED_LLM]} />);

    expect((screen.getByLabelText('Context size') as HTMLInputElement).value).toBe('32768');
    // Cloud rows have no streaming or structured-output controls.
    expect(screen.queryByRole('checkbox', { name: 'Streams responses' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save model list for openai/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect(capture.body!.models[0]!.capabilities).toMatchObject({ contextLength: 32768 });
  });

  it('sends no capabilities for a cloud speech model', async () => {
    const capture = stubModelsRoute();
    renderWithProviders(
      <ConnectionModelsEditor service="tts" slug="azure" label="Azure" models={[{ ...SAVED_LLM, taskType: 'TEXT_TO_SPEECH', wireModelId: 'v', capabilities: {} }]} />,
    );

    expect(screen.queryByLabelText('Context size')).toBeNull();
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save model list for azure/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect(capture.body!.models[0]).not.toHaveProperty('capabilities');
  });
});
