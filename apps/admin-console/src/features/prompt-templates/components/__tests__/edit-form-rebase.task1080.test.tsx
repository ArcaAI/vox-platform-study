/**
 * TASK-1080 F07 — reloading the latest template after an OCC conflict must not
 * discard the admin's edits (the alert says they are kept), and F36 — variable
 * rows are keyed stably and validated (identifier shape, duplicates).
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { setTemplateEditorValue, templateEditorValue } from '@/test/template-editor';
import { EditTemplateForm } from '../template-form-dialog';
import type { PromptTemplate } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

function template(overrides: Partial<PromptTemplate> = {}): PromptTemplate {
  return {
    id: 'pt-1',
    name: 'Cardiology Notes',
    content: 'You are a clinical scribe.',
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

const nameInput = () => document.getElementById('edit-template-name') as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: /save changes/i }) as HTMLButtonElement;

function ui(t: PromptTemplate) {
  return <EditTemplateForm template={t} etag={`"${t.version}"`} onSaved={vi.fn()} onReload={vi.fn()} />;
}

afterEach(() => cleanup());

describe('EditTemplateForm — rebase on a refreshed template (F07)', () => {
  it('keeps local edits when the server row moves underneath a dirty form', () => {
    const { rerender } = renderWithProviders(ui(template()));
    fireEvent.change(nameInput(), { target: { value: 'My local rename' } });
    setTemplateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }), 'Local content');

    rerender(ui(template({ version: 3, updatedAt: '2026-07-03T10:00:00.000Z', name: 'Their rename', content: 'Their content' })));

    expect(nameInput().value).toBe('My local rename');
    expect(templateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }))).toBe('Local content');
    // Still dirty relative to the NEW row, so the admin can save on top of it.
    expect(saveButton().disabled).toBe(false);
  });

  it('adopts the new server values when the form was pristine', () => {
    const { rerender } = renderWithProviders(ui(template()));
    rerender(ui(template({ version: 3, updatedAt: '2026-07-03T10:00:00.000Z', name: 'Their rename' })));
    expect(nameInput().value).toBe('Their rename');
  });
});

describe('PromptVariablesEditor — validation (F36)', () => {
  it('flags a duplicate variable name and blocks Save', () => {
    renderWithProviders(ui(template({ declaredVariables: [{ name: 'topic', type: 'string', required: false }] })));
    fireEvent.click(screen.getByRole('button', { name: /add variable/i }));
    fireEvent.change(document.getElementById('variable-name-1')!, { target: { value: 'topic' } });

    expect(screen.getAllByText(/already declared/i).length).toBeGreaterThan(0);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(/fix the variable names/i)).toBeTruthy();
  });

  it('flags a name that is not a valid identifier', () => {
    renderWithProviders(ui(template()));
    fireEvent.change(document.getElementById('variable-name-0')!, { target: { value: 'my topic' } });
    expect(screen.getByText(/letters, digits and underscores/i)).toBeTruthy();
    expect(document.getElementById('variable-name-0')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('keeps a row identity when an earlier row is removed (stable keys)', () => {
    renderWithProviders(
      ui(
        template({
          declaredVariables: [
            { name: 'a', type: 'string', required: false },
            { name: 'b', type: 'string', required: false },
          ],
        }),
      ),
    );
    const second = document.getElementById('variable-name-1') as HTMLInputElement;
    expect(second.value).toBe('b');
    fireEvent.click(screen.getByRole('button', { name: 'Remove a' }));
    // The surviving DOM node is the same element (not remounted into row 0).
    expect(document.getElementById('variable-name-0')).toBe(second);
  });
});
