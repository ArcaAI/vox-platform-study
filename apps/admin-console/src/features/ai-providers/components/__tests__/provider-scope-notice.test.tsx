/**
 * TASK-1166 F-16 — one "Acting on" banner on Providers: the shell session banner names the working
 * tenant and clears it; the per-screen notice keeps only what it adds (this is the tenant's own
 * connections; platform defaults need no working tenant) and no longer repeats the name or the control.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ProviderScopeNotice } from '../provider-scope-notice';
import { NILAVU_ACTING_SCOPE } from './provider-fixtures.task1166';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

afterEach(cleanup);

describe('ProviderScopeNotice (elevated)', () => {
  it('does not repeat the "Acting on" banner or its Clear control, and keeps the per-screen hint', () => {
    renderWithProviders(<ProviderScopeNotice scope={NILAVU_ACTING_SCOPE} />);
    const notice = screen.getByRole('status');
    expect(notice.textContent).not.toMatch(/Acting on/);
    expect(screen.queryByRole('button')).toBeNull();
    expect(notice.textContent).toContain('Nilavu Care Hospital');
    expect(notice.textContent).toMatch(/own provider connections/);
    expect(notice.textContent).toMatch(/Platform defaults are edited with no working tenant/);
  });
});
