/**
 * `CreateDefinitionForm` — TASK-1094 (TASK-1093 minor): the slug rule was only discovered by
 * submitting, and its error rendered under the whole form instead of under the Slug field.
 * The rule is stated before the admin types, the error appears under the field as soon as the
 * value breaks it, and a server refusal of the slug lands there too.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { CreateDefinitionForm } from '../create-definition-form';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

function installFetch(createResponse: () => Response = () => Response.json({ id: 'def-1' }, { status: 201 })) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('workflow-nodes')) return Response.json({ registryChecksum: 'chk', nodes: [] });
      return (init?.method ?? 'GET') === 'POST' ? createResponse() : Response.json({});
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

/** The text the slug input is described by (its `aria-describedby` targets). */
function slugDescription(): string {
  const input = screen.getByLabelText('Slug *');
  return (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

describe('CreateDefinitionForm — slug rule (TASK-1094)', () => {
  it('states the slug rule before anything is typed, tied to the field', () => {
    installFetch();
    renderWithProviders(<CreateDefinitionForm />);

    expect(slugDescription()).toMatch(/2-48 lowercase letters, digits or underscores/i);
  });

  it('flags a value that breaks the rule under the Slug field as it is typed — no submit needed', () => {
    installFetch();
    renderWithProviders(<CreateDefinitionForm />);

    fireEvent.change(screen.getByLabelText('Slug *'), { target: { value: 'Discharge-Summary' } });

    expect(screen.getByLabelText('Slug *').getAttribute('aria-invalid')).toBe('true');
    expect(slugDescription()).toMatch(/lowercase letters, digits or underscores/i);
    expect(screen.getByRole('alert').textContent).toMatch(/lowercase letters, digits or underscores/i);

    fireEvent.change(screen.getByLabelText('Slug *'), { target: { value: 'discharge_summary' } });
    expect(screen.getByLabelText('Slug *').getAttribute('aria-invalid')).not.toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refusal of the slug by the gateway under the Slug field', async () => {
    installFetch(() => Response.json({ message: 'A workflow with slug "discharge_summary" already exists.' }, { status: 409 }));
    renderWithProviders(<CreateDefinitionForm />);

    fireEvent.change(screen.getByLabelText('Slug *'), { target: { value: 'discharge_summary' } });
    fireEvent.change(screen.getByLabelText('Name *'), { target: { value: 'Discharge Summary' } });
    fireEvent.change(await screen.findByLabelText('Palette key *'), { target: { value: 'core' } });
    fireEvent.click(screen.getByRole('button', { name: /create draft/i }));

    await waitFor(() => expect(slugDescription()).toMatch(/already exists/i));
  });
});
