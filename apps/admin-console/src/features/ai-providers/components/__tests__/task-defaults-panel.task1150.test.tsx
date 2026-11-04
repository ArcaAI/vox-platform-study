/**
 * TASK-1150 AC-38 — a tenant's default model and provider for a task.
 *
 * The routing plane that stores these is SUPER_ADMIN-only on the gateway today, so the cases pin both
 * halves honestly: what the panel does when the write is allowed (author, activate and elect, in
 * that order, reusing a configuration that already binds the same model) and what it says when it is
 * not — in words, without an empty control.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { TaskDefaultsPanel } from '../task-defaults-panel';
import { declaredModel, endpointRow, stubGateway, TENANT, type RecordedCall } from './self-host-fixtures.task1150';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const LAB = endpointRow('llm', 'lab', { name: 'Research GPU box' });
const MODELS = { 'llm/lab': [declaredModel({ id: 'mdl-qwen', name: 'Qwen 3' })] };

function routingCalls(calls: RecordedCall[]) {
  return calls.filter((call) => call.method === 'POST' && call.url.includes('/admin/routing-policies'));
}

function card(label: string) {
  return screen.getByRole('group', { name: label });
}

describe('TaskDefaultsPanel — what it shows', () => {
  it('does not offer a model the task key would refuse with a 409', async () => {
    stubGateway({
      rows: { llm: { lab: LAB } },
      models: { 'llm/lab': [declaredModel({ id: 'mdl-qwen', name: 'Qwen 3' }), declaredModel({ id: 'mdl-sum', name: 'Summarizer', taskType: 'SUMMARIZATION' })] },
    });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);
    const select = (await within(await screen.findByRole('group', { name: 'Text generation' })).findByLabelText('Default model')) as HTMLSelectElement;
    await waitFor(() => expect(Array.from(select.options).map((option) => option.text).join()).toMatch(/Qwen 3/));
    expect(Array.from(select.options).map((option) => option.text).join()).not.toMatch(/Summarizer/);
  });

  it('lists the three tasks and says in what order a default is used', async () => {
    stubGateway({ rows: { llm: { lab: LAB } }, models: MODELS });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Task defaults' })).toBeDefined();
    for (const label of ['Text generation', 'Speech-to-text', 'Text-to-speech']) expect(await screen.findByRole('group', { name: label })).toBeDefined();
    expect(screen.getByText(/the model an agent selects, then the default you set here, then the platform default/i)).toBeDefined();
  });

  it('names the current default, and says the platform default applies when there is none', async () => {
    stubGateway({
      rows: { llm: { lab: LAB } },
      models: MODELS,
      routing: [
        {
          id: 'cfg-1',
          tenantId: TENANT,
          taskKey: 'text.generation',
          displayName: 'Qwen 3 · Research GPU box',
          providerConnectionId: LAB.id,
          modelId: 'mdl-qwen',
          isDefault: true,
          enabled: true,
          status: 'ACTIVE',
          version: 3,
        },
      ],
    });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    expect(await within(await screen.findByRole('group', { name: 'Text generation' })).findByText('Qwen 3 · Research GPU box')).toBeDefined();
    expect(within(card('Speech-to-text')).getByText(/No default set/i)).toBeDefined();
  });

  it('offers only models declared on the tenant’s own connections, labelled with the connection', async () => {
    stubGateway({ rows: { llm: { lab: LAB } }, models: MODELS });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const select = await within(await screen.findByRole('group', { name: 'Text generation' })).findByLabelText('Default model');
    await waitFor(() => expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a model', 'Qwen 3 · Research GPU box']));
  });

  it('asks for a model to be declared first when there is nothing to choose', async () => {
    stubGateway({});
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const text = await within(await screen.findByRole('group', { name: 'Text generation' })).findByText(/declare a model on one of your connections/i);
    expect(text).toBeDefined();
    expect((within(card('Text generation')).getByRole('button', { name: /^Set default/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('TaskDefaultsPanel — electing a default', () => {
  async function choose() {
    const group = await screen.findByRole('group', { name: 'Text generation' });
    const select = (await within(group).findByLabelText('Default model')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: `${LAB.id}|mdl-qwen` } });
    return group;
  }

  it('authors, activates and elects, each step carrying the version the last one returned', async () => {
    const calls = stubGateway({ rows: { llm: { lab: LAB } }, models: MODELS });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const group = await choose();
    fireEvent.click(within(group).getByRole('button', { name: /^Set default/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [create, activate, elect] = routingCalls(calls);
    expect(create!.body).toMatchObject({ taskKey: 'text.generation', providerConnectionId: LAB.id, modelId: 'mdl-qwen', enabled: true });
    expect(new URL(activate!.url, 'http://x').pathname).toBe('/api/hope/admin/routing-policies/cfg-new/activate');
    expect(activate!.ifMatch).toBe('"1"');
    expect(new URL(elect!.url, 'http://x').pathname).toBe('/api/hope/admin/routing-policies/cfg-new/default');
    expect(elect!.ifMatch).toBe('"2"');
  });

  it('reuses a configuration that already binds the same model and connection', async () => {
    const calls = stubGateway({
      rows: { llm: { lab: LAB } },
      models: MODELS,
      routing: [
        {
          id: 'cfg-old',
          tenantId: TENANT,
          taskKey: 'text.generation',
          providerConnectionId: LAB.id,
          modelId: 'mdl-qwen',
          isDefault: false,
          enabled: true,
          status: 'ACTIVE',
          version: 5,
        },
      ],
    });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const group = await choose();
    fireEvent.click(within(group).getByRole('button', { name: /^Set default/ }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const posts = routingCalls(calls);
    expect(posts).toHaveLength(1);
    expect(new URL(posts[0]!.url, 'http://x').pathname).toBe('/api/hope/admin/routing-policies/cfg-old/default');
    expect(posts[0]!.ifMatch).toBe('"5"');
  });
});

describe('TaskDefaultsPanel — when it cannot be done', () => {
  it('says plainly that the plane is the platform’s, and offers no control, when the list is forbidden', async () => {
    stubGateway({ rows: { llm: { lab: LAB } }, models: MODELS, routing: null });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    expect(await screen.findByText(/set by a platform administrator/i)).toBeDefined();
    expect(screen.queryByLabelText('Default model')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Set default/ })).toBeNull();
  });

  it('reports a refused write as not saved, in the server’s words', async () => {
    stubGateway({
      rows: { llm: { lab: LAB } },
      models: MODELS,
      routingFails: { create: { status: 403, body: { statusCode: 403, message: 'Routing configurations are managed by super administrators only.' } } },
    });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const group = await screen.findByRole('group', { name: 'Text generation' });
    const select = (await within(group).findByLabelText('Default model')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: `${LAB.id}|mdl-qwen` } });
    fireEvent.click(within(group).getByRole('button', { name: /^Set default/ }));

    const alert = await within(group).findByRole('alert');
    expect(alert.textContent).toMatch(/Nothing was saved/);
    expect(alert.textContent).toMatch(/super administrators only/);
  });

  it('says what was and was not done when a later step fails', async () => {
    stubGateway({
      rows: { llm: { lab: LAB } },
      models: MODELS,
      routingFails: { activate: { status: 400, body: { statusCode: 400, message: 'The candidate list is unusable.' } } },
    });
    renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);

    const group = await screen.findByRole('group', { name: 'Text generation' });
    const select = (await within(group).findByLabelText('Default model')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: `${LAB.id}|mdl-qwen` } });
    fireEvent.click(within(group).getByRole('button', { name: /^Set default/ }));

    const alert = await within(group).findByRole('alert');
    expect(alert.textContent).toMatch(/created but not activated/i);
    expect(alert.textContent).toMatch(/Nothing is the default yet/i);
  });
});

describe('TaskDefaultsPanel — accessibility', () => {
  it('has no axe violations', async () => {
    stubGateway({ rows: { llm: { lab: LAB } }, models: MODELS });
    const { container } = renderWithProviders(<TaskDefaultsPanel tenantId={TENANT} />);
    const select = (await within(await screen.findByRole('group', { name: 'Text generation' })).findByLabelText('Default model')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    expect(await axe(container)).toHaveNoViolations();
  });
});
