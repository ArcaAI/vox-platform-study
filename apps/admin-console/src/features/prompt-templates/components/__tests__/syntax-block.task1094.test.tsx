/**
 * TASK-1094 M12 + minors — Create / Save / Approve are disabled, with a visible reason, while the
 * prompt body does not parse; the list header pluralises; the switches carry accessible names.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { setTemplateEditorValue } from '@/test/template-editor';
import { ApprovePanel } from '../governance-tab';
import { CreateTemplateForm, EditTemplateForm } from '../template-form-dialog';
import type { PromptTemplate } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/shared/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/auth')>()),
  useSession: () => ({ data: { isElevated: true } }),
  usePermissions: () => ({ data: [] }),
}));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: vi.fn(async () => ({ items: [] })),
}));

const BROKEN = 'Summarise {{ topic';

function template(overrides: Partial<PromptTemplate> = {}): PromptTemplate {
  return {
    id: 'pt-1',
    name: 'Cardiology Notes',
    description: undefined,
    content: 'Summarise {{topic}}.',
    category: 'SUMMARY',
    status: 'DRAFT',
    currentVersionNumber: 2,
    declaredVariables: [{ name: 'topic', type: 'string', required: true }],
    tags: [],
    createdAt: '2026-05-01T10:00:00.000Z',
    updatedAt: '2026-07-02T10:00:00.000Z',
    version: 2,
    ...overrides,
  };
}

beforeEach(() => undefined);
afterEach(cleanup);

describe('Create Prompt — syntax gate', () => {
  it('disables Create Prompt while the body does not parse and says why; a valid body re-enables it', () => {
    renderWithProviders(<CreateTemplateForm onCreated={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(document.getElementById('create-template-name')!, { target: { value: 'Broken' } });
    const create = () => screen.getByRole('button', { name: /create prompt/i }) as HTMLButtonElement;

    setTemplateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }), BROKEN);
    expect(create().disabled).toBe(true);
    expect(screen.getByText(/fix the template syntax/i)).toBeTruthy();

    setTemplateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }), 'Summarise {{topic}}.');
    expect(create().disabled).toBe(false);
    expect(screen.queryByText(/fix the template syntax/i)).toBeNull();
  });

  it('the description placeholder describes a prompt, not an agent', () => {
    renderWithProviders(<CreateTemplateForm onCreated={vi.fn()} onCancel={vi.fn()} />);
    const placeholder = (document.getElementById('create-template-description') as HTMLInputElement).placeholder;
    expect(placeholder).not.toMatch(/agent/i);
    expect(placeholder).toMatch(/prompt/i);
  });
});

describe('Edit prompt — Save syntax gate', () => {
  it('disables Save changes while the edited body does not parse', () => {
    renderWithProviders(<EditTemplateForm template={template()} etag='"2"' onSaved={vi.fn()} onReload={vi.fn()} />);
    setTemplateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }), BROKEN);
    expect((screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/fix the template syntax/i)).toBeTruthy();
  });
});

describe('Variables — accessible switch names', () => {
  it('names each Required switch after its variable', () => {
    renderWithProviders(<EditTemplateForm template={template()} etag='"2"' onSaved={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByRole('switch', { name: /required.*topic/i })).toBeTruthy();
  });
});

describe('Test run — Dry run switch', () => {
  it('is announced as Dry run', async () => {
    const { TestRunPanel } = await import('../test-run-panel');
    renderWithProviders(<TestRunPanel template={template()} />);
    expect(await screen.findByRole('switch', { name: 'Dry run' })).toBeTruthy();
  });
});

describe('Approve — syntax gate', () => {
  it('disables Approve for clinical use when the saved body does not parse, with a visible reason', () => {
    renderWithProviders(<ApprovePanel template={template({ content: BROKEN })} etag='"5"' />);
    expect((screen.getByRole('button', { name: /approve for clinical use/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/fix the template syntax/i)).toBeTruthy();
  });
});
