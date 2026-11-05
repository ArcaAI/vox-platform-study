/**
 * TASK-1150 — a provider can list far more models than a connection may declare (OpenRouter lists
 * 418; the route takes 100). Derive used to add them all, and only Save said no.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ConnectionModelsEditor } from '../connection-models-editor';

const LISTED = Array.from({ length: 150 }, (_, i) => `vendor/model-${i}`);

function declared(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `m-${i}`,
    slug: `openai-${i}`,
    name: `Model ${i}`,
    wireModelId: `declared/model-${i}`,
    taskType: 'TEXT_GENERATION',
    capabilities: {},
  }));
}

function stubFetch(capture: { body?: unknown } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/session') return Response.json({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, isElevated: false });
      if (url.includes('/models')) {
        capture.body = init?.body ? JSON.parse(String(init.body)) : undefined;
        return Response.json({ provider: 'openai', models: [] });
      }
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return capture;
}

function render(models: ReturnType<typeof declared>, discoveredModels = LISTED) {
  return renderWithProviders(
    <ConnectionModelsEditor service="llm" slug="openai" label="OpenAI" tenantId="t-1" models={models} discoveredModels={discoveredModels} />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ConnectionModelsEditor, a listing larger than the limit', () => {
  it('asks which models to add instead of adding them all', async () => {
    stubFetch();
    render([]);

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/150 models listed/i)).toBeTruthy();
    expect(within(dialog).getByText(/up to 100/i)).toBeTruthy();
    expect(screen.queryAllByLabelText(/model \/ deployment id/i)).toHaveLength(0);
  });

  it('adds only what was chosen, found by search, and saves exactly that', async () => {
    const capture = stubFetch();
    render([]);

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText(/search models/i), { target: { value: 'model-149' } });
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'vendor/model-149' }));

    fireEvent.change(within(dialog).getByLabelText(/search models/i), { target: { value: 'model-7' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'vendor/model-7' }));

    fireEvent.click(within(dialog).getByRole('button', { name: /add 2 models/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getAllByLabelText(/model \/ deployment id/i)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: /save model list for openai/i }));
    await waitFor(() => expect(capture.body).toBeDefined());
    expect((capture.body as { models: { wireModelId: string }[] }).models.map((m) => m.wireModelId)).toEqual(['vendor/model-149', 'vendor/model-7']);
  });

  it('cannot choose past what the connection has room for', async () => {
    stubFetch();
    render(declared(99));

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/up to 1 more/i)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'vendor/model-0' }));

    expect((within(dialog).getByRole('checkbox', { name: 'vendor/model-1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('checkbox', { name: 'vendor/model-0' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says the list is full when there is no room left, and opens nothing', async () => {
    stubFetch();
    render(declared(100));

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByLabelText(/model \/ deployment id/i)).toHaveLength(100);
  });

  it('refuses to save more than the limit and says how many to remove', () => {
    stubFetch();
    render(declared(102), []);

    fireEvent.click(screen.getByRole('button', { name: /add model/i }));

    const save = screen.getByRole('button', { name: /save model list for openai/i }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText(/at most 100 models\. remove 3/i)).toBeTruthy();
  });

  it('still adds a listing that fits without asking', () => {
    stubFetch();
    render(declared(98), ['vendor/a', 'vendor/b']);

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByLabelText(/model \/ deployment id/i)).toHaveLength(100);
  });

  it('the picker has no axe violations', async () => {
    stubFetch();
    render([]);

    fireEvent.click(screen.getByRole('button', { name: /derive from provider/i }));
    const dialog = await screen.findByRole('dialog');

    expect((await axe(dialog)).violations).toEqual([]);
  });
});
