/**
 * TASK-1178 lane C1 — Services tab and service sheet (AC-3). Data: the frozen C-2 fixture.
 * The sheet's Scaling tab, the release confirms and the attach sheet are C-5 seams (lane C2):
 * these tests pin only that the sheet mounts them with the right target.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import servicesFixture from '../../../../../../../tests/contracts/model-residency-services.fixture.json';
import type { ServicesResponse } from '../../api/workspace-types';
import { ServicesTab } from '../services/services-tab';

const SERVICES = servicesFixture.response as ServicesResponse;

const spies = vi.hoisted(() => ({ release: vi.fn(), attach: vi.fn() }));

vi.mock('../release/release-dialogs', () => ({
  ReleaseDialog: (props: { open: boolean; target: unknown }) => {
    spies.release(props);
    return props.open ? <div data-testid="release-dialog" /> : null;
  },
}));
vi.mock('../attach/attach-model-sheet', () => ({
  AttachModelSheet: (props: { open: boolean; serviceKey: string | null }) => {
    spies.attach(props);
    return props.open ? <div data-testid="attach-sheet" /> : null;
  },
}));

function stubFetch(services: ServicesResponse | Response = SERVICES) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/admin/model-residency/services')) return services instanceof Response ? services : Response.json(services);
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function renderTab(searchParams = '', onUrlUpdate?: (event: { searchParams: URLSearchParams }) => void) {
  stubFetch();
  const view = renderWithProviders(<ServicesTab />, { searchParams, onUrlUpdate });
  // `hidden`: a sheet opened from the URL makes the page behind it aria-hidden.
  const table = await screen.findByRole('table', { name: 'Services', hidden: true });
  return { table, ...view };
}

function serviceRow(table: HTMLElement, name: string) {
  return within(table).getByRole('row', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}(\\s|$)`) });
}

describe('ServicesTab — AC-3 rows', () => {
  it('groups model servers then services, each in the contract order', async () => {
    const { table } = await renderTab();
    const rows = within(table).getAllByRole('row').slice(1);
    const labels = rows.map((row) => row.getAttribute('data-group') ?? row.getAttribute('data-service'));
    expect(labels).toEqual([
      'model-server',
      'vllm:asr',
      'vllm:chat',
      'lmstudio:lab',
      'ollama:gpu-2',
      'tts',
      'service',
      'stt',
      'stt-worker',
      'nlp',
      'guardrail',
      'text',
      'harness',
    ]);
    expect(within(table).getByRole('rowheader', { name: 'Model servers 5' })).toBeDefined();
    expect(within(table).getByRole('rowheader', { name: 'Services 6' })).toBeDefined();
  });

  it('shows health, replicas, resources, models, load and scaling per row', async () => {
    const { table } = await renderTab();
    const asr = serviceRow(table, 'vLLM · asr');
    const cells = within(asr).getAllByRole('cell');
    expect(cells[0]!.textContent).toMatch(/Healthy/);
    expect(cells[1]!.textContent).toBe('2/2');
    expect(cells[2]!.textContent).toMatch(/GPU 0 · GPU 1/);
    expect(cells[2]!.textContent).toMatch(/20 GiB reserved/);
    expect(cells[3]!.textContent).toMatch(/whisper-large-v3/);
    expect(cells[4]!.textContent).toMatch(/10\.6 req\/s/);
    // C-2 amendment: load.limit is null; concurrency carries the limit.
    expect(cells[4]!.textContent).toMatch(/7 of 8 in flight/);
    expect(cells[5]!.textContent).toMatch(/Autoscale policy · not enforced/);
    expect(within(cells[5]!).getByText('Scale up recommended')).toBeDefined();

    const stt = within(serviceRow(table, 'Speech-to-text')).getAllByRole('cell');
    expect(stt[2]!.textContent).toMatch(/8 cores/);
    expect(stt[3]!.textContent).toMatch(/Uses vLLM · asr/);
    expect(stt[4]!.textContent).toMatch(/18 sessions/);
    expect(stt[5]!.textContent).toMatch(/Manual/);

    expect(within(serviceRow(table, 'Ollama (GPU-2)')).getAllByRole('cell')[0]!.textContent).toMatch(/Unreachable/);
    expect(within(serviceRow(table, 'NLP')).getAllByRole('cell')[0]!.textContent).toMatch(/Stale/);
    expect(within(serviceRow(table, 'vLLM · chat')).getAllByRole('cell')[4]!.textContent).toBe('—');
  });

  it('summarises health above the table', async () => {
    await renderTab();
    expect(screen.getByText('11 services · 8 healthy · 1 starting · 1 unreachable · 1 stale')).toBeDefined();
  });

  it('shows an error with retry when the read fails', async () => {
    stubFetch(Response.json({ message: 'boom' }, { status: 500 }));
    renderWithProviders(<ServicesTab />);
    expect(await screen.findByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('has no axe violations', async () => {
    const { container } = await renderTab();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('ServicesTab — service sheet', () => {
  it('a row opens the sheet with its four tabs and puts the service in the URL', async () => {
    const onUrlUpdate = vi.fn();
    const { table } = await renderTab('', onUrlUpdate);
    fireEvent.click(within(serviceRow(table, 'vLLM · asr')).getByRole('button', { name: 'vLLM · asr' }));
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    expect(within(sheet).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Resources', 'Models1', 'Scaling', 'Activity']);
    expect(onUrlUpdate.mock.calls.at(-1)![0].searchParams.get('sheet')).toBe('vllm:asr');
  });

  it('opens from the URL (linkable) and the Scaling tab mounts the C2 scaling panel', async () => {
    await renderTab('?sheet=vllm:asr');
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    fireEvent.mouseDown(within(sheet).getByRole('tab', { name: 'Scaling' }));
    fireEvent.click(within(sheet).getByRole('tab', { name: 'Scaling' }));
    expect(sheet.querySelector('[data-slot="service-scaling-tab"]')).not.toBeNull();
  });

  it('Resources lists the reserved cards; Remove instance opens the release confirm for that card', async () => {
    await renderTab('?sheet=vllm:asr');
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    const cards = within(sheet).getByRole('list', { name: 'Cards' });
    expect(within(cards).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/GPU 0.*10 GiB reserved/),
      expect.stringMatching(/GPU 1.*10 GiB reserved/),
    ]);
    fireEvent.click(within(within(cards).getAllByRole('listitem')[1]!).getByRole('button', { name: 'Remove instance on GPU 1' }));
    expect(screen.getByTestId('release-dialog')).toBeDefined();
    expect(spies.release.mock.calls.at(-1)![0]).toMatchObject({ open: true, target: { kind: 'instance', serviceKey: 'vllm:asr', cardIndex: 1 } });
  });

  it('Edit replicas moves to the Scaling tab; no replica or removal controls without placement', async () => {
    await renderTab('?sheet=vllm:asr');
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Edit replicas' }));
    expect(sheet.querySelector('[data-slot="service-scaling-tab"]')).not.toBeNull();
    cleanup();

    await renderTab('?sheet=lmstudio:lab');
    const lab = await screen.findByRole('dialog', { name: 'LM Studio (lab)' });
    expect(within(lab).queryByRole('button', { name: 'Edit replicas' })).toBeNull();
    expect(within(lab).queryByRole('button', { name: /Remove instance/ })).toBeNull();
  });

  it('Models lists each model with its state; Unload and Attach model open the C2 seams', async () => {
    await renderTab('?sheet=lmstudio:lab');
    const sheet = await screen.findByRole('dialog', { name: 'LM Studio (lab)' });
    fireEvent.mouseDown(within(sheet).getByRole('tab', { name: /Models/ }));
    fireEvent.click(within(sheet).getByRole('tab', { name: /Models/ }));
    const models = within(sheet).getByRole('list', { name: 'Models on LM Studio (lab)' });
    expect(within(models).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/gemma-4-e2b-it-qat.*Loaded/),
      expect.stringMatching(/medgemma-7b-q4.*Loaded/),
    ]);
    fireEvent.click(within(models).getByRole('button', { name: 'Unload medgemma-7b-q4' }));
    expect(spies.release.mock.calls.at(-1)![0]).toMatchObject({ open: true, target: { kind: 'unload', serviceKey: 'lmstudio:lab', modelKey: 'medgemma-7b-q4' } });

    fireEvent.click(within(sheet).getByRole('button', { name: 'Attach model' }));
    expect(spies.attach.mock.calls.at(-1)![0]).toMatchObject({ open: true, serviceKey: 'lmstudio:lab' });
  });

  it('closing the sheet clears the URL', async () => {
    const onUrlUpdate = vi.fn();
    await renderTab('?sheet=vllm:asr', onUrlUpdate);
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    expect(onUrlUpdate.mock.calls.at(-1)![0].searchParams.get('sheet')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'vLLM · asr' })).toBeNull());
  });
});
