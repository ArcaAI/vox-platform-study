import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SafeSession } from '@/shared/auth/hooks';
import { renderWithProviders } from '@/test/render';
import { TenantSwitcher } from '../tenant-switcher';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

afterEach(cleanup);

describe('TenantSwitcher chip (F-16)', () => {
  it('truncates a long tenant name inside the chip and exposes the full name as a title', () => {
    const long = 'Nilavu Care Hospital and Research Institute of Southern Kerala, Trivandrum Campus';
    const session = { workingTenantId: 'tnt-1', workingTenantName: long, isElevated: true } as unknown as SafeSession;
    renderWithProviders(<TenantSwitcher session={session} />);
    const chip = screen.getByTitle(`Acting on: ${long}`);
    expect(chip.className).toContain('max-w-48');
    expect(chip.querySelector('.truncate')?.textContent).toContain(long);
  });
});
