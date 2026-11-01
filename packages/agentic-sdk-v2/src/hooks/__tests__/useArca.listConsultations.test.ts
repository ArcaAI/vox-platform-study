/**
 * useArca Hook Tests — TASK-1103 T10: listConsultations serialises the gateway query
 *
 * The params ARE the gateway query; the dead `doctorId` / `hasSummary` are @deprecated and sent only when passed.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useArca } from '../useArca';
import { useAgenticStore } from '../../store/agenticStore';
import { createMockLogger } from '../../__tests__/setup';
import { CONSULTATION_ENDPOINTS } from '../../core/constants';

vi.mock('../../store/agenticStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store/agenticStore')>();
  return {
    ...actual,
    useAgenticStore: vi.fn(),
  };
});

function createDefaultMockStore(overrides: Record<string, any> = {}) {
  const mockGet = vi.fn();
  const mockPost = vi.fn();
  const mockPatch = vi.fn();
  const mockDelete = vi.fn();
  const mockLogger = createMockLogger();

  return {
    apiClient: { get: mockGet, post: mockPost, patch: mockPatch, delete: mockDelete },
    logger: mockLogger,
    consultation: null,
    relatedConsultations: [],
    sessionLoading: false,
    sessionError: null,
    context: [],
    contextItems: [],
    contextLoading: false,
    contextError: null,
    summaries: [],
    summaryLoading: false,
    summaryError: null,
    entities: [],
    entityLoading: false,
    entityError: null,
    isCapturing: false,
    isMuted: false,
    audioLevel: 0,
    isSpeaking: false,
    currentTranscript: '',
    audioError: null,
    audioPlugins: {
      noiseFilter: { isSupported: false },
      vad: { isSupported: false },
      stt: { isSupported: false },
    },
    config: null,
    isAudioSource: false,
    transcriptionPipelineState: { status: 'idle' },
    knowledgePipelineState: { status: 'idle' },
    pluginManager: null,
    setConsultation: vi.fn(),
    setRelatedConsultations: vi.fn(),
    setSessionLoading: vi.fn(),
    setSessionError: vi.fn(),
    setContext: vi.fn(),
    addContextItem: vi.fn(),
    setContextLoading: vi.fn(),
    setContextError: vi.fn(),
    setSummaries: vi.fn(),
    setSummaryLoading: vi.fn(),
    setSummaryError: vi.fn(),
    setEntities: vi.fn(),
    setEntityLoading: vi.fn(),
    setEntityError: vi.fn(),
    setAudioLanguage: vi.fn(),
    ...overrides,
    mockGet,
    mockPost,
    mockPatch,
    mockDelete,
  };
}

describe('useArca — TASK-1103 T10: listConsultations query', () => {
  let mockStore: ReturnType<typeof createDefaultMockStore>;

  beforeEach(() => {
    mockStore = createDefaultMockStore();
    mockStore.mockGet.mockResolvedValue({ data: [], count: 0, page: 1, limit: 20 });
    (useAgenticStore as any).mockImplementation((selector?: any) => {
      if (typeof selector === 'function') return selector(mockStore);
      return mockStore;
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function urlFor(params?: Parameters<ReturnType<typeof useArca>['session']['listConsultations']>[0]) {
    const { result } = renderHook(() => useArca());
    await act(async () => {
      await result.current.session.listConsultations(params);
    });
    const url = mockStore.mockGet.mock.calls[0][0] as string;
    const [path, qs = ''] = url.split('?');
    return { path, query: new URLSearchParams(qs) };
  }

  it('serialises every gateway filter and repeats status', async () => {
    const { path, query } = await urlFor({
      from: '2026-01-01',
      to: '2026-01-31',
      departmentId: 'dep-1',
      status: ['STOPPED', 'APPROVED'],
      processing: 'IDLE',
      visitType: 'follow_up',
      q: 'card',
      sort: 'appointmentDate:desc',
      page: 2,
      limit: 25,
      patientId: 'MRN-1',
    });
    expect(path).toBe(CONSULTATION_ENDPOINTS.LIST);
    expect(query.getAll('status')).toEqual(['STOPPED', 'APPROVED']);
    expect(query.get('from')).toBe('2026-01-01');
    expect(query.get('to')).toBe('2026-01-31');
    expect(query.get('departmentId')).toBe('dep-1');
    expect(query.get('processing')).toBe('IDLE');
    expect(query.get('visitType')).toBe('follow_up');
    expect(query.get('q')).toBe('card');
    expect(query.get('sort')).toBe('appointmentDate:desc');
    expect(query.get('page')).toBe('2');
    expect(query.get('limit')).toBe('25');
    expect(query.get('patientId')).toBe('MRN-1');
  });

  it('sends no dead params unless the caller passes them', async () => {
    const { query } = await urlFor({ page: 1, status: ['APPROVED'] });
    expect(query.has('doctorId')).toBe(false);
    expect(query.has('hasSummary')).toBe(false);
    expect(query.has('clinicianUserId')).toBe(false);
  });

  it('omits an empty status list', async () => {
    const { query } = await urlFor({ status: [] });
    expect(query.has('status')).toBe(false);
  });

  it('still sends the deprecated params when a caller passes them', async () => {
    const { query } = await urlFor({ doctorId: 'd-1', hasSummary: true });
    expect(query.get('doctorId')).toBe('d-1');
    expect(query.get('hasSummary')).toBe('true');
  });
});
