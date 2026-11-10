/**
 * TASK-1165 lane C (AC-3, console half) — placement from the console: the request lifecycle stepper
 * (requested → committed → merged → synced → running, or failed) with the MR link, the failure reason
 * and a refresh; the per-pool editor (GPU indices + replicas from the known cards) that says it goes
 * through a Git merge request, and its refusals by name (PLACEMENT_IN_PROGRESS,
 * PLACEMENT_CREDENTIAL_MISSING, PLACEMENT_GIT_FAILED, POOL_SERVICE_MISSING, capacity).
 *
 * Lane T: the GitLab token is the SYSTEM `deployment/gitlab` provider connection a platform admin
 * sets on AI providers, so an unusable credential is a callout LINKING there, not a dead end.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { VllmPlacementView } from '../../api/types';
import { VllmPlacementDialog } from '../vllm-placement-dialog';
import { VllmPlacementStatus } from '../vllm-placement-status';
import { makeCard, makePlacementRequest, makePlacementView, makePool, makeView, refusal } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

function stubFetch(handle: (call: Call) => Response | unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const result = handle(call);
      if (result === undefined) throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return calls;
}

const PLACEMENT_URL = '/api/hope/admin/model-residency/vllm/placement';
const CREDENTIAL_HREF = '/platform-credentials#deployment-repository';
const NO_TOKEN = { configured: false, enabled: true, baseUrl: 'https://git.example', project: 'arca/hope-v2-deployment', env: 'dev' };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function steps() {
  const list = screen.getByRole('list', { name: 'Placement request progress' });
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
}

describe('VllmPlacementStatus — the request lifecycle', () => {
  it.each([
    ['requested', ['Requested — in progress', 'Committed — pending', 'Merged — pending', 'Synced — pending', 'Running — pending']],
    ['committed', ['Requested — done', 'Committed — done', 'Merged — in progress', 'Synced — pending', 'Running — pending']],
    ['merged', ['Requested — done', 'Committed — done', 'Merged — done', 'Synced — in progress', 'Running — pending']],
    ['synced', ['Requested — done', 'Committed — done', 'Merged — done', 'Synced — done', 'Running — in progress']],
    ['running', ['Requested — done', 'Committed — done', 'Merged — done', 'Synced — done', 'Running — done']],
  ] as const)('shows %s as a stepper', (status, expected) => {
    render(<VllmPlacementStatus view={makePlacementView({ request: makePlacementRequest({ status }) })} onRefresh={vi.fn()} refreshing={false} />);
    expect(steps().map((text) => text?.replace(/\s+/g, ' ').trim())).toEqual(expected.map((line) => expect.stringContaining(line)));
  });

  it('marks the current step for assistive tech', () => {
    render(<VllmPlacementStatus view={makePlacementView({ request: makePlacementRequest({ status: 'committed' }) })} onRefresh={vi.fn()} refreshing={false} />);
    const current = screen.getByRole('list', { name: 'Placement request progress' }).querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain('Merged');
  });

  it('links the merge request and says it takes minutes and runs one at a time', () => {
    render(<VllmPlacementStatus view={makePlacementView({ request: makePlacementRequest() })} onRefresh={vi.fn()} refreshing={false} />);
    const link = screen.getByRole('link', { name: /Merge request !42/ });
    expect(link.getAttribute('href')).toBe('https://git.example/arca/hope-v2-deployment/-/merge_requests/42');
    expect(screen.getByText(/usually takes several minutes/)).toBeDefined();
    expect(screen.getByText(/Only one placement change can run at a time/)).toBeDefined();
  });

  it('shows a failed request with the step it failed at and the reason', () => {
    const request = makePlacementRequest({ status: 'failed', failureReason: 'The deployment repo CI failed (kustomize build).', mergeCommitSha: null });
    render(<VllmPlacementStatus view={makePlacementView({ request })} onRefresh={vi.fn()} refreshing={false} />);
    expect(steps()[2]).toContain('Merged — failed');
    expect(screen.getByTestId('vllm-placement-failure').textContent).toContain('The deployment repo CI failed (kustomize build).');
  });

  it('with no GitLab token stored, shows a callout that links to the deployment repository card', () => {
    render(<VllmPlacementStatus view={makePlacementView({ credential: NO_TOKEN })} onRefresh={vi.fn()} refreshing={false} />);
    const callout = screen.getByTestId('vllm-placement-credential');
    expect(callout.textContent).toContain('No GitLab access token is stored for the deployment repository.');
    expect(callout.textContent).toContain('Platform credentials → Deployment repository (GitLab)');
    const link = within(callout).getByRole('link', { name: 'Set up the deployment repository' });
    expect(link.getAttribute('href')).toBe(CREDENTIAL_HREF);
  });

  it.each([
    ['disabled', { ...NO_TOKEN, configured: true, enabled: false }, 'The deployment repository connection is disabled.'],
    ['absent', { configured: false, enabled: false, baseUrl: null, project: null, env: null }, 'The deployment repository connection is not set up.'],
  ])('says why when the connection is %s', (_label, credential, text) => {
    render(<VllmPlacementStatus view={makePlacementView({ credential })} onRefresh={vi.fn()} refreshing={false} />);
    expect(screen.getByTestId('vllm-placement-credential').textContent).toContain(text);
  });

  it('shows no callout when the token is stored and the connection enabled, and names its repo', () => {
    render(<VllmPlacementStatus view={makePlacementView()} onRefresh={vi.fn()} refreshing={false} />);
    expect(screen.queryByTestId('vllm-placement-credential')).toBeNull();
    expect(screen.getByText(/commits to arca\/hope-v2-deployment \(dev\)/)).toBeDefined();
  });

  it('refreshes on demand', () => {
    const onRefresh = vi.fn();
    render(<VllmPlacementStatus view={makePlacementView({ request: makePlacementRequest() })} onRefresh={onRefresh} refreshing={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh placement status' }));
    expect(onRefresh).toHaveBeenCalled();
  });

  it('has no axe violations', async () => {
    const { container } = render(
      <VllmPlacementStatus view={makePlacementView({ request: makePlacementRequest({ status: 'failed', failureReason: 'x' }) })} onRefresh={vi.fn()} refreshing={false} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('VllmPlacementDialog — the per-pool editor', () => {
  const view = makeView({ cards: [makeCard(), makeCard({ index: 1, uuid: 'GPU-1', name: 'NVIDIA A6000', totalMiB: 49152, freeMiB: 40960, pools: [], replicas: [] })] });

  function open(placement: VllmPlacementView = makePlacementView({ placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] }, default: { instances: [] } } })) {
    const onApplied = vi.fn();
    renderWithProviders(<VllmPlacementDialog open onOpenChange={() => undefined} pool={makePool()} view={view} placement={placement} onApplied={onApplied} />);
    return { dialog: screen.getByRole('dialog', { name: 'Place pool asr' }), onApplied };
  }

  it('lists the known cards, pre-selects the current placement, and says it goes through a merge request', () => {
    stubFetch(() => undefined);
    const { dialog } = open();
    const gpu0 = within(dialog).getByRole('checkbox', { name: /GPU 0 · NVIDIA RTX 2000 Ada/ });
    const gpu1 = within(dialog).getByRole('checkbox', { name: /GPU 1 · NVIDIA A6000/ });
    expect(gpu0.getAttribute('aria-checked')).toBe('true');
    expect(gpu1.getAttribute('aria-checked')).toBe('false');
    expect((within(dialog).getByLabelText('Replicas on GPU 0') as HTMLInputElement).value).toBe('1');
    expect(within(dialog).getByText(/opens a merge request in arca\/hope-v2-deployment \(dev\)/)).toBeDefined();
    expect(within(dialog).getByText(/several minutes/)).toBeDefined();
  });

  it('applies the whole placement with this pool changed, and reports the new request', async () => {
    const calls = stubFetch((call) =>
      call.url === PLACEMENT_URL && call.method === 'PUT'
        ? { outcome: 'requested', request: makePlacementRequest({ status: 'committed' }), capacity: 'checked', checkedGpus: [0, 1], unavailableGpus: [], actions: [], keptFiles: [] }
        : undefined,
    );
    const { dialog, onApplied } = open();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /GPU 1 · NVIDIA A6000/ }));
    fireEvent.change(within(dialog).getByLabelText('Replicas on GPU 1'), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'second card' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open merge request' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      placement: {
        asr: {
          instances: [
            { gpu: 0, replicas: 1 },
            { gpu: 1, replicas: 2 },
          ],
        },
        default: { instances: [] },
      },
      reason: 'second card',
    });
  });

  it('says when the repo already holds the placement', async () => {
    stubFetch(() => ({ outcome: 'unchanged', request: null, capacity: 'checked', checkedGpus: [0], unavailableGpus: [], actions: [], keptFiles: [] }));
    const { dialog, onApplied } = open();
    fireEvent.change(within(dialog).getByLabelText('Replicas on GPU 0'), { target: { value: '1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open merge request' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe('The deployment repo already holds this placement; nothing was committed.');
  });

  it('refuses replicas outside 1..4 before sending', () => {
    stubFetch(() => undefined);
    const { dialog } = open();
    fireEvent.change(within(dialog).getByLabelText('Replicas on GPU 0'), { target: { value: '5' } });
    expect(within(dialog).getByText('Replicas must be a whole number from 1 to 4.')).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Open merge request' }).hasAttribute('disabled')).toBe(true);
  });

  it.each([
    [
      'PLACEMENT_IN_PROGRESS',
      refusal(409, { code: 'PLACEMENT_IN_PROGRESS', message: 'm', requestId: 'req-0', status: 'merged', mergeRequestUrl: 'https://git.example/mr/41' }),
      'Another placement change is still merged. Only one placement change can run at a time; wait for it to finish or fail.',
    ],
    [
      'PLACEMENT_CREDENTIAL_MISSING',
      refusal(503, { code: 'PLACEMENT_CREDENTIAL_MISSING', message: 'm' }),
      'A platform admin sets the GitLab token under Platform credentials → Deployment repository (GitLab).',
    ],
    [
      'PLACEMENT_GIT_FAILED',
      refusal(502, { code: 'PLACEMENT_GIT_FAILED', message: 'GitLab refused the change: 403 Forbidden' }),
      'GitLab refused the change: 403 Forbidden',
    ],
    [
      'POOL_SERVICE_MISSING',
      refusal(409, { code: 'POOL_SERVICE_MISSING', message: 'm', pools: ['asr'], servicePools: ['default'] }),
      'The deployment repo has no Service hope-vllm-asr. Add it to the repo base, then to vllm.placement.repo.servicePools.',
    ],
  ])('names %s inline and keeps the dialog open', async (code, response, text) => {
    stubFetch(() => response);
    const { dialog } = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open merge request' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain(code);
    expect(alert.textContent).toContain(text);
    expect(dialog.isConnected).toBe(true);
  });

  it('PLACEMENT_CREDENTIAL_MISSING links to the deployment repository card', async () => {
    stubFetch(() => refusal(503, { code: 'PLACEMENT_CREDENTIAL_MISSING', message: 'm' }));
    const { dialog } = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open merge request' }));
    const alert = await within(dialog).findByRole('alert');
    expect(within(alert).getByRole('link', { name: 'Set up the deployment repository' }).getAttribute('href')).toBe(CREDENTIAL_HREF);
  });

  it('offers force after GPU_INVENTORY_UNAVAILABLE and sends it with the reason', async () => {
    const calls = stubFetch((call) =>
      call.body?.force
        ? { outcome: 'requested', request: makePlacementRequest({ status: 'requested' }), capacity: 'forced', checkedGpus: [], unavailableGpus: [1], actions: [], keptFiles: [] }
        : refusal(409, { code: 'GPU_INVENTORY_UNAVAILABLE', message: 'm', gpus: [{ gpu: 0, reason: 'heartbeat' }] }),
    );
    const { dialog, onApplied } = open();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open merge request' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('GPU 0 (replica heartbeats unreadable)');
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'redis maintenance' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply without a capacity check' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(calls[1].body).toMatchObject({ force: true, reason: 'redis maintenance' });
  });

  it('cannot apply while the credential is missing or a request is in flight, and says why', () => {
    stubFetch(() => undefined);
    open(makePlacementView({ credential: NO_TOKEN }));
    const dialog = screen.getByRole('dialog', { name: 'Place pool asr' });
    expect(within(dialog).getByRole('button', { name: 'Open merge request' }).hasAttribute('disabled')).toBe(true);
    expect(within(dialog).getByText(/No GitLab access token is stored/)).toBeDefined();
    expect(within(dialog).getByRole('link', { name: 'Set up the deployment repository' }).getAttribute('href')).toBe(CREDENTIAL_HREF);
    cleanup();

    open(makePlacementView({ request: makePlacementRequest({ status: 'merged' }) }));
    const busy = screen.getByRole('dialog', { name: 'Place pool asr' });
    expect(within(busy).getByRole('button', { name: 'Open merge request' }).hasAttribute('disabled')).toBe(true);
    expect(within(busy).getByText(/A placement change is still merged/)).toBeDefined();
  });

  it('cannot place a pool the deployment repo has no Service for', () => {
    stubFetch(() => undefined);
    open(makePlacementView({ servicePools: ['default'] }));
    const dialog = screen.getByRole('dialog', { name: 'Place pool asr' });
    expect(within(dialog).getByText(/has no Service hope-vllm-asr/)).toBeDefined();
  });
});
