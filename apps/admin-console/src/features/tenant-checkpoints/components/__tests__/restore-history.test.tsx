import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { TenantCheckpointRestore } from '../../api/types';
import { RestoreHistory } from '../restore-history';

function restore(warnings: TenantCheckpointRestore['warnings']): TenantCheckpointRestore {
  return {
    id: 'r-1',
    checkpointId: 'cp-1',
    categories: ['USERS_ACCESS'],
    reason: 'Bad import overwrote the tenant',
    status: 'COMPLETED',
    safetyCheckpointId: null,
    counts: null,
    warnings,
    requestedBy: 'u-1',
    createdAt: '2026-11-06T00:00:00.000Z',
    lockAcquiredAt: null,
    lockReleasedAt: null,
    failureReason: null,
    failureDetail: null,
    version: 1,
  };
}

function stubRestores(rows: TenantCheckpointRestore[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: rows, count: rows.length, limit: 20, offset: 0 })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RestoreHistory', () => {
  it('shows what a warning says and which users it names', async () => {
    stubRestores([restore([{ code: 'USER_DELETED_NOT_RESTORED', message: 'Users deleted after this checkpoint were not restored and cannot sign in', detail: { userIds: ['user-9'] } }])]);
    renderWithProviders(<RestoreHistory tenantId="t-1" />);

    fireEvent.click(await screen.findByRole('button', { name: '1 warning' }));

    expect(await screen.findByText('Users deleted after this checkpoint were not restored and cannot sign in')).toBeDefined();
    expect(screen.getByText('user-9')).toBeDefined();
  });

  it('shows no warning control when the restore had none', async () => {
    stubRestores([restore([])]);
    renderWithProviders(<RestoreHistory tenantId="t-1" />);

    await screen.findByText('Bad import overwrote the tenant');
    expect(screen.queryByRole('button', { name: /warning/ })).toBeNull();
  });
});
