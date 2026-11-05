/** TASK-1157 AC-24 — the slug follows the name until the author edits it. */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { CreateTemplateForm } from '../create-template-form';

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json([]))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const slug = () => screen.getByLabelText(/^Slug/) as HTMLInputElement;

describe('TASK-1157 AC-24 template slug', () => {
  it('derives an underscore slug from the name', () => {
    renderWithProviders(<CreateTemplateForm onCreated={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Discharge – Summary 2' } });
    expect(slug().value).toBe('discharge_summary_2');
  });

  it('stops following the name once the slug is edited', () => {
    renderWithProviders(<CreateTemplateForm onCreated={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(slug(), { target: { value: 'my_own' } });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Other' } });
    expect(slug().value).toBe('my_own');
  });

  it('reads as an example, not a filled-in value', () => {
    renderWithProviders(<CreateTemplateForm onCreated={vi.fn()} onCancel={vi.fn()} />);
    expect(slug().getAttribute('placeholder')).toMatch(/^e\.g\. /);
  });
});
