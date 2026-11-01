/**
 * useArcaSummary — TASK-1103: versions carry `externalSync`, `setExternalSync` PUTs the record.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useArcaSummary } from '../useArcaSummary';
import { SUMMARY_ENDPOINTS } from '../../core/constants';

const { apiClient } = vi.hoisted(() => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('../../store', () => {
  const mockStore = {
    summaries: [],
    dnaStyle: null,
    summaryGenerating: false,
    summaryError: null,
    consultation: { id: 'c-1' },
    apiClient,
    logger: null,
    initialized: true,
    setSummaryGenerating: vi.fn(),
    setSummaryError: vi.fn(),
    addSummary: vi.fn(),
    setSummaries: vi.fn(),
  };
  return { useAgenticStore: vi.fn(() => mockStore) };
});

describe('useArcaSummary — TASK-1103 external sync', () => {
  beforeEach(() => vi.clearAllMocks());

  it('getSummaryHistory returns versions with externalSync', async () => {
    const versions = [
      {
        id: 'v2',
        contextItemId: 'ctx',
        versionNumber: 2,
        content: 'x',
        createdAt: 't',
        externalSync: [{ target: 'behive', status: 'COMMITTED', syncedAt: 't', externalRef: null }],
      },
    ];
    apiClient.get.mockResolvedValue(versions);
    const { result } = renderHook(() => useArcaSummary());
    const got = await result.current.getSummaryHistory('ctx');
    expect(apiClient.get).toHaveBeenCalledWith(SUMMARY_ENDPOINTS.VERSIONS('c-1', 'ctx'));
    expect(got[0]?.externalSync?.[0]?.status).toBe('COMMITTED');
  });

  it('setExternalSync PUTs the version external-sync endpoint', async () => {
    apiClient.put.mockResolvedValue({ target: 'behive', status: 'FAILED', syncedAt: 't', externalRef: null, versionNumber: 3 });
    const { result } = renderHook(() => useArcaSummary());
    const body = { target: 'behive', status: 'FAILED' as const, syncedAt: '2026-10-26T09:12:00Z' };
    const res = await result.current.setExternalSync('ctx', 3, body);
    expect(apiClient.put).toHaveBeenCalledWith(SUMMARY_ENDPOINTS.EXTERNAL_SYNC('c-1', 'ctx', 3), body);
    expect(SUMMARY_ENDPOINTS.EXTERNAL_SYNC('c-1', 'c/x', 3)).toBe('/consultations/c-1/summary/c%2Fx/versions/3/external-sync');
    expect(res.versionNumber).toBe(3);
  });
});
