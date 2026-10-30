/**
 * TASK-1102 W3 — `useArcaSummary().generateSummaryAsync({ documentTemplateSlug })` and
 * `session.open({ departmentId, documentTemplateSlug })`.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useArcaSummary } from '../useArcaSummary';
import { SUMMARY_ENDPOINTS, CONSULTATION_ENDPOINTS } from '../../core/constants';
import { openSessionOperation } from '../../core/sessionUtils';

const mockPost = vi.fn();
const baseStore = () => ({
  summaries: [],
  dnaStyle: null,
  summaryGenerating: false,
  summaryError: null,
  consultation: { id: 'c-001' },
  apiClient: { get: vi.fn(), post: mockPost, patch: vi.fn() },
  logger: null,
  initialized: true,
  setSummaryGenerating: vi.fn(),
  setSummaryError: vi.fn(),
  addSummary: vi.fn(),
  setSummaries: vi.fn(),
});
let currentStore = baseStore();
vi.mock('../../store', () => ({ useAgenticStore: vi.fn(() => currentStore) }));

describe('generateSummaryAsync — documentTemplateSlug', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentStore = baseStore();
    mockPost.mockResolvedValue({ jobId: 'j1', status: 'pending' });
  });

  async function bodyFor(options?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { result } = renderHook(() => useArcaSummary());
    await act(async () => {
      await result.current.generateSummaryAsync(options);
    });
    expect(mockPost.mock.calls[0]?.[0]).toBe(SUMMARY_ENDPOINTS.GENERATE_ASYNC('c-001'));
    return mockPost.mock.calls[0]?.[1] as Record<string, unknown>;
  }

  it('a string sets the sticky choice', async () => {
    expect(await bodyFor({ documentTemplateSlug: 'surg_soap_new_visit' })).toMatchObject({ documentTemplateSlug: 'surg_soap_new_visit' });
  });

  it('null clears it (sent verbatim)', async () => {
    expect(await bodyFor({ documentTemplateSlug: null })).toHaveProperty('documentTemplateSlug', null);
  });

  it('absent leaves it alone', async () => {
    expect(await bodyFor({ includeNER: true })).not.toHaveProperty('documentTemplateSlug');
  });
});

describe('session.open — department and template choice', () => {
  it('forwards departmentId and documentTemplateSlug to POST /consultations/open', async () => {
    const post = vi.fn().mockResolvedValue({ id: 'c1', isNew: true });
    const store = { setSessionLoading: vi.fn(), setSessionError: vi.fn(), setConsultation: vi.fn(), clearContext: vi.fn(), addContextItem: vi.fn() };
    await openSessionOperation({ post } as never, store as never, undefined, {
      patientId: 'p1',
      departmentId: 'dep-1',
      documentTemplateSlug: 'surg_soap_new_visit',
    });
    expect(post).toHaveBeenCalledWith(CONSULTATION_ENDPOINTS.OPEN, { patientId: 'p1', departmentId: 'dep-1', documentTemplateSlug: 'surg_soap_new_visit' });
  });
});
