/**
 * TASK-1150 AC-36 — one form adds or edits a custom endpoint.
 *
 * The decisions pinned here: the form writes ONE connection per ticked service under the SAME slug;
 * a partial failure is reported per service and nothing is silently lost; the key field exists only
 * for a bearer token and the `not-needed` stand-in never appears; server refusals of the address are
 * shown at the address; the patient-data notice is on the form; and "Test connection" is its own
 * action whose failure never blocks Save.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { ProviderConnection } from '../../api/types';
import { EndpointFormDialog } from '../endpoint-form-dialog';
import { endpointRow, stubGateway, TENANT, type RecordedCall } from './self-host-fixtures.task1150';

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

function renderForm(props: Partial<React.ComponentProps<typeof EndpointFormDialog>> = {}) {
  const onOpenChange = vi.fn();
  const view = renderWithProviders(
    <EndpointFormDialog open onOpenChange={onOpenChange} tenantId={TENANT} initialService="llm" takenSlugs={[]} {...props} />,
  );
  return { onOpenChange, ...view };
}

function fill(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function puts(calls: RecordedCall[]) {
  return calls.filter((call) => call.method === 'PUT');
}

describe('EndpointFormDialog — the form', () => {
  it('carries the patient-data notice, and says the connection id is permanent', async () => {
    stubGateway();
    renderForm();

    expect(await screen.findByText(/carry patient data with no redaction/i)).toBeDefined();
    expect(screen.getByText(/Only add a server your organization controls/i)).toBeDefined();
    expect(screen.getByText(/Permanent/)).toBeDefined();
  });

  it('shows the token field only for a bearer token, and never the not-needed stand-in', async () => {
    stubGateway();
    renderForm();

    const dialog = await screen.findByRole('dialog', { name: 'Add custom endpoint' });
    expect(within(dialog).getByLabelText('Token')).toBeDefined();

    fireEvent.click(within(dialog).getByRole('radio', { name: 'No key' }));
    expect(within(dialog).queryByLabelText('Token')).toBeNull();
    expect(dialog.textContent).not.toContain('not-needed');
  });

  it('refuses a malformed, reserved or already-used connection id before anything is sent', async () => {
    const calls = stubGateway();
    renderForm({ takenSlugs: ['lab'] });
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));

    for (const [slug, message] of [
      ['Lab Box', /lowercase letters/i],
      ['openai-compatible', /reserved/i],
      ['lab', /already/i],
    ] as const) {
      fill(/Connection id/, slug);
      fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(message);
    }
    expect(puts(calls)).toHaveLength(0);
  });
});

describe('EndpointFormDialog — saving (AC-36)', () => {
  it('writes one connection per ticked service under the same slug, then closes', async () => {
    const calls = stubGateway();
    const { onOpenChange } = renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Research GPU box');
    fill(/Connection id/, 'research-gpu');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Text-to-speech' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const written = puts(calls).filter((call) => !call.url.endsWith('/models'));
    expect(written.map((call) => new URL(call.url, 'http://x').pathname).sort()).toEqual([
      '/api/hope/admin/providers/llm/research-gpu',
      '/api/hope/admin/providers/tts/research-gpu',
    ]);
    for (const call of written) {
      expect(call.ifMatch).toBe('"0"');
      expect(call.body).toMatchObject({
        provider: 'openai-compatible',
        name: 'Research GPU box',
        baseUrl: 'https://llm.example.org/v1',
        extraJson: { authMode: 'none' },
        enabled: true,
      });
      expect(call.body).not.toHaveProperty('apiKey');
    }
  });

  it('sends the token, and bearer mode, for a bearer endpoint', async () => {
    const calls = stubGateway();
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fill('Token', 's3cret-token');
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(puts(calls)).toHaveLength(1));
    expect(puts(calls)[0]!.body).toMatchObject({ apiKey: 's3cret-token', extraJson: { authMode: 'bearer' } });
  });

  it('asks for the token before it sends a bearer endpoint', async () => {
    const calls = stubGateway();
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/token/i);
    expect(puts(calls)).toHaveLength(0);
  });

  it('needs at least one service ticked', async () => {
    const calls = stubGateway();
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Text generation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/at least one service/i);
    expect(puts(calls)).toHaveLength(0);
  });

  it('reports a partial failure per service, keeps the form open, and loses nothing', async () => {
    const calls = stubGateway({ putFails: { tts: { status: 400, body: { statusCode: 400, message: 'Text-to-speech endpoints need a voice list.' } } } });
    const { onOpenChange } = renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Text-to-speech' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    const report = await screen.findByRole('alert');
    expect(report.textContent).toMatch(/Text generation: saved/);
    expect(report.textContent).toMatch(/Text-to-speech: not saved/);
    expect(report.textContent).toMatch(/need a voice list/);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    // What was typed is still there.
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Lab');

    // Retrying writes only what is still unsaved.
    const before = puts(calls).length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry unsaved' }));
    await waitFor(() => expect(puts(calls).length).toBe(before + 1));
    expect(new URL(puts(calls).at(-1)!.url, 'http://x').pathname).toBe('/api/hope/admin/providers/tts/lab');
  });

  it('shows a refused address at the address field, in the server’s words', async () => {
    stubGateway({
      putFails: {
        llm: {
          status: 400,
          body: { statusCode: 400, code: 'CONNECTION_CLOUD_VENDOR_HOST', message: 'api.openai.com is a cloud vendor. Add it as a cloud provider instead.' },
        },
      },
    });
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://api.openai.com/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    const field = screen.getByLabelText('Base URL');
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'));
    const message = document.getElementById(field.getAttribute('aria-describedby')!.split(' ').at(-1)!)!;
    expect(message.textContent).toMatch(/cloud vendor/);
  });

  it('lets the admin acknowledge a refused vendor host, and sends that host on retry', async () => {
    const calls = stubGateway({
      putFails: { llm: { status: 400, body: { statusCode: 400, code: 'CONNECTION_CLOUD_VENDOR_HOST', message: 'openrouter.ai is a cloud vendor.' } } },
    });
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://OpenRouter.ai/api/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    const acknowledgement = await screen.findByRole('checkbox', { name: /no pseudonymization/i });
    // Beside the buttons and the refusal: in a long dialog the URL field is scrolled out of view.
    expect(acknowledgement.compareDocumentPosition(screen.getByRole('button', { name: 'Retry unsaved' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Text generation/i }).compareDocumentPosition(acknowledgement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const refused = calls.filter((call) => call.method === 'PUT').length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry unsaved' }));
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(refused);
    fireEvent.click(acknowledgement);
    fireEvent.click(screen.getByRole('button', { name: 'Retry unsaved' }));

    await waitFor(() => expect(JSON.stringify(calls)).toContain('"acknowledgedCloudVendorHost":"openrouter.ai"'));
  });

  it('refuses http:// before it is sent', async () => {
    const calls = stubGateway();
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'http://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/https/i);
    expect(puts(calls)).toHaveLength(0);
  });

  it('explains a platform withdrawal in words', async () => {
    stubGateway({
      putFails: {
        llm: {
          status: 403,
          body: { statusCode: 403, code: 'TENANT_SELF_HOSTED_INFERENCE_DISABLED', message: 'Self-hosted inference is not available for this tenant.' },
        },
      },
    });
    renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/not available/i);
  });
});

describe('EndpointFormDialog — Test connection is separate from Save (AC-36)', () => {
  it('probes the drafted address and reports the models it listed, without saving', async () => {
    const calls = stubGateway({
      probe: { llm: { ok: true, message: 'Reachable', probe: 'reachability', source: 'request', discoveredModels: ['qwen3', 'llama3'] } },
    });
    renderForm();
    await screen.findByRole('dialog');

    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    const status = await screen.findByRole('status', { name: 'Test result' });
    await waitFor(() => expect(status.textContent).toMatch(/2 models listed/));
    const probe = calls.find((call) => call.url.includes('/test'))!;
    expect(new URL(probe.url, 'http://x').pathname).toBe('/api/hope/admin/providers/llm/lab/test');
    expect(probe.body).toMatchObject({ provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1', authMode: 'none' });
    expect(puts(calls)).toHaveLength(0);
  });

  it('lets a failed test be saved anyway', async () => {
    const calls = stubGateway({ probe: { llm: { ok: false, message: 'Connection refused', probe: 'reachability', source: 'request' } } });
    const { onOpenChange } = renderForm();
    await screen.findByRole('dialog');

    fill('Name', 'Lab');
    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect((await screen.findByRole('status', { name: 'Test result' })).textContent).toMatch(/Connection refused/);

    const save = screen.getByRole('button', { name: 'Save endpoint' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(puts(calls)).toHaveLength(1);
  });

  it('says plainly when the server answers but does not list its models', async () => {
    stubGateway({ probe: { llm: { ok: true, message: 'Reachable', probe: 'reachability', source: 'request' } } });
    renderForm();
    await screen.findByRole('dialog');

    fill(/Connection id/, 'lab');
    fill('Base URL', 'https://llm.example.org/v1');
    fireEvent.click(screen.getByRole('radio', { name: 'No key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    expect((await screen.findByRole('status', { name: 'Test result' })).textContent).toMatch(/does not list its models/i);
  });
});

describe('EndpointFormDialog — editing', () => {
  const llm = endpointRow('llm', 'lab', { name: 'Lab', version: 4, extraJson: { authMode: 'bearer', note: 'keep-me' }, hasKey: true }) as unknown as ProviderConnection;

  it('holds the connection id fixed and keeps the stored token when the field is left blank', async () => {
    const calls = stubGateway({ rows: { llm: { lab: llm as never } } });
    const { onOpenChange } = renderForm({ editing: { slug: 'lab', rows: { llm } } });

    const dialog = await screen.findByRole('dialog', { name: 'Edit custom endpoint' });
    expect((within(dialog).getByLabelText(/Connection id/) as HTMLInputElement).readOnly).toBe(true);
    expect(within(dialog).getByText(/leave blank to keep/i)).toBeDefined();

    fill('Base URL', 'https://llm2.example.org/v1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const put = puts(calls)[0]!;
    expect(put.ifMatch).toBe('"4"');
    expect(put.body).toMatchObject({ baseUrl: 'https://llm2.example.org/v1', extraJson: { authMode: 'bearer', note: 'keep-me' } });
    expect(put.body).not.toHaveProperty('apiKey');
    expect(put.body).not.toHaveProperty('provider');
  });

  it('adds a service the endpoint did not serve yet as a create, and leaves the served ones ticked', async () => {
    const calls = stubGateway({ rows: { llm: { lab: llm as never } } });
    renderForm({ editing: { slug: 'lab', rows: { llm } } });

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: 'Text generation' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Speech-to-text' }));

    // A new service has no stored token to keep, so a bearer endpoint must be given one.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save endpoint' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/token/i);
    expect(puts(calls)).toHaveLength(0);

    fill('Token', 'tok-1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(puts(calls).length).toBe(2));
    const stt = puts(calls).find((call) => call.url.includes('/providers/stt/lab'))!;
    expect(stt.ifMatch).toBe('"0"');
    expect(stt.body).toMatchObject({ provider: 'openai-compatible', baseUrl: 'https://llm.example.org/v1', apiKey: 'tok-1', extraJson: { authMode: 'bearer' } });
  });
});

describe('EndpointFormDialog — accessibility', () => {
  it('has no axe violations', async () => {
    stubGateway();
    renderForm();
    const dialog = await screen.findByRole('dialog');
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
