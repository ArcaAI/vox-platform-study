/**
 * TASK-1102 W3 — the browser SDK's tiered-personalization hooks: the consultation's resolved
 * template + selectable set, writing-style provenance, the set-aware workflow picker and the
 * doctor's own bindings.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useDocumentTemplateResolution } from '../useDocumentTemplateResolution';
import { useWritingStyleProvenance } from '../useWritingStyleProvenance';
import { useDocumentTemplatePreferences } from '../useDocumentTemplatePreferences';
import { useSelectableConsultationWorkflows } from '../useSelectableConsultationWorkflows';
import { AgenticError } from '../../types/common';

const get = vi.fn();
const putWithIfMatch = vi.fn();
const deleteWithIfMatch = vi.fn();
let sessionConsultation: { id: string } | null = { id: 'c-1' };

vi.mock('../../store', () => ({
  useAgenticStore: vi.fn((selector?: (s: unknown) => unknown) => {
    const state = { consultation: sessionConsultation };
    return typeof selector === 'function' ? selector(state) : state;
  }),
  selectConsultation: (s: { consultation: { id: string } | null }) => s.consultation,
}));

// A STABLE `execute`, like the real hook's `useCallback`: a fresh function per render would
// re-create every `refresh` and re-run the mount effect forever.
const apiOperation = {
  execute: async <T>(_name: string, fn: (client: unknown) => Promise<T>) => fn({ get, putWithIfMatch, deleteWithIfMatch }),
  isLoading: false,
  error: null,
};
vi.mock('../useApiOperation', () => ({ useApiOperation: () => apiOperation }));

const RESOLVED = {
  slug: 'surg_soap_new_visit',
  name: 'Surgery SOAP',
  versionNumber: 2,
  documentTemplateVersionId: 'v-1',
  resolvedFrom: 'department',
  resolvedVia: 'binding',
  matchedVisitTypeKey: 'new-visit',
  visitTypeKey: 'new-visit',
  overrideSlug: null,
  enforced: true,
};
const SELECTABLE = { data: [{ slug: 'soap', name: 'SOAP', tier: 'default', visitTypeKeys: [], isTenantDefault: false }], departmentId: 'dep-1', overrideSlug: null };

beforeEach(() => {
  vi.clearAllMocks();
  sessionConsultation = { id: 'c-1' };
});

describe('useDocumentTemplateResolution', () => {
  it('reads the resolved template and the selectable set of the open consultation', async () => {
    get.mockImplementation(async (url: string) => (url.endsWith('/document-template') ? RESOLVED : SELECTABLE));
    const { result } = renderHook(() => useDocumentTemplateResolution());

    await waitFor(() => expect(result.current.resolved).toEqual(RESOLVED));
    await waitFor(() => expect(result.current.selectable).toEqual(SELECTABLE.data));
    expect(get).toHaveBeenCalledWith('/consultations/c-1/document-template');
    expect(get).toHaveBeenCalledWith('/consultations/c-1/document-templates/selectable');
    expect(result.current.overrideSlug).toBeNull();
  });

  it('before a consultation exists it lists the tenant set and resolves nothing', async () => {
    sessionConsultation = null;
    get.mockResolvedValue(SELECTABLE);
    const { result } = renderHook(() => useDocumentTemplateResolution());

    await waitFor(() => expect(result.current.selectable).toEqual(SELECTABLE.data));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/tenants/me/document-templates');
    expect(result.current.resolved).toBeNull();
  });

  it('an explicit consultation id wins over the session', async () => {
    get.mockResolvedValue(RESOLVED);
    renderHook(() => useDocumentTemplateResolution('c-9'));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/consultations/c-9/document-template'));
  });

  it('FAILS OPEN: a failed read leaves null (unknown), never an empty set, and refresh resolves', async () => {
    get.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useDocumentTemplateResolution());

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current.resolved).toBeNull();
    expect(result.current.selectable).toBeNull();
    await expect(result.current.refresh()).resolves.toBeUndefined();
  });
});

describe('useWritingStyleProvenance', () => {
  it('reads consultations/:id/writing-style (provenance only)', async () => {
    const prov = { resolvedFrom: 'department', profileKind: 'house', profileId: 'p-1', styleApplied: true, rulesApplied: false };
    get.mockResolvedValue(prov);
    const { result } = renderHook(() => useWritingStyleProvenance());

    await waitFor(() => expect(result.current.provenance).toEqual(prov));
    expect(get).toHaveBeenCalledWith('/consultations/c-1/writing-style');
  });

  it('stays null with no consultation and on failure', async () => {
    sessionConsultation = null;
    const { result } = renderHook(() => useWritingStyleProvenance());
    await waitFor(() => expect(result.current.provenance).toBeNull());
    expect(get).not.toHaveBeenCalled();

    sessionConsultation = { id: 'c-1' };
    get.mockRejectedValue(new Error('503'));
    const second = renderHook(() => useWritingStyleProvenance());
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(second.result.current.provenance).toBeNull();
  });
});

describe('useSelectableConsultationWorkflows — department sets', () => {
  const ITEMS = [
    { slug: 'surg_a', name: 'A', description: null, isTenantDefault: false, tier: 'department', isDefault: true },
    { slug: 'gen', name: 'G', description: null, isTenantDefault: true, tier: 'tenant', isDefault: true },
  ];

  it('passes departmentId and exposes tier/isDefault, preferring the department default', async () => {
    get.mockResolvedValue({ data: ITEMS });
    const { result } = renderHook(() => useSelectableConsultationWorkflows({ departmentId: 'dep 1' }));

    await waitFor(() => expect(result.current.workflows).toEqual(ITEMS));
    expect(get).toHaveBeenCalledWith('/consultations/workflows?departmentId=dep%201');
    expect(result.current.workflows?.[0]).toMatchObject({ tier: 'department', isDefault: true });
    expect(result.current.defaultWorkflow?.slug).toBe('surg_a');
    expect(result.current.tenantDefault?.slug).toBe('gen');
  });

  it('re-reads when the department changes', async () => {
    get.mockResolvedValue({ data: ITEMS });
    const { rerender } = renderHook(({ id }: { id?: string }) => useSelectableConsultationWorkflows({ departmentId: id }), {
      initialProps: { id: 'dep-1' } as { id?: string },
    });
    await waitFor(() => expect(get).toHaveBeenCalledWith('/consultations/workflows?departmentId=dep-1'));
    rerender({ id: 'dep-2' });
    await waitFor(() => expect(get).toHaveBeenCalledWith('/consultations/workflows?departmentId=dep-2'));
  });
});

describe('useDocumentTemplatePreferences', () => {
  const ROW = {
    id: 'a1', clinicianUserId: 'u1', departmentId: null, visitTypeKey: 'new-visit',
    documentTemplateSlug: 'surg_soap_new_visit', version: 4, createdAt: 't', updatedAt: 't',
  };

  it('loads the clinician bindings on mount', async () => {
    get.mockResolvedValue([ROW]);
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(result.current.bindings).toEqual([ROW]));
    expect(get).toHaveBeenCalledWith('/users/me/document-template-assignments');
  });

  it('refresh({ departmentId }) narrows the list', async () => {
    get.mockResolvedValue([]);
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(result.current.bindings).toEqual([]));
    await act(async () => {
      await result.current.refresh({ departmentId: 'dep-1' });
    });
    expect(get).toHaveBeenLastCalledWith('/users/me/document-template-assignments?departmentId=dep-1');
  });

  it('set: PUTs with If-Match from the loaded binding version and updates the list', async () => {
    get.mockResolvedValue([ROW]);
    putWithIfMatch.mockResolvedValue({ ...ROW, documentTemplateSlug: 'x_template', version: 5 });
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(result.current.bindings).toEqual([ROW]));

    await act(async () => {
      await result.current.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'x_template' });
    });
    expect(putWithIfMatch).toHaveBeenCalledWith('/users/me/document-template-assignments/new-visit', { documentTemplateSlug: 'x_template' }, '"4"');
    expect(result.current.bindings?.[0]).toMatchObject({ documentTemplateSlug: 'x_template', version: 5 });
  });

  it('set: creates with If-Match "0" when no binding exists (department in the query, `any` for the any-visit binding)', async () => {
    get.mockResolvedValueOnce([]).mockRejectedValueOnce(new AgenticError('NOT_FOUND', 'none'));
    putWithIfMatch.mockResolvedValue({ ...ROW, departmentId: 'dep-1', visitTypeKey: '' });
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(result.current.bindings).toEqual([]));

    await act(async () => {
      await result.current.set({ visitTypeKey: '', departmentId: 'dep-1', documentTemplateSlug: 'surg_soap_new_visit' });
    });
    expect(putWithIfMatch).toHaveBeenCalledWith(
      '/users/me/document-template-assignments/any?departmentId=dep-1',
      { documentTemplateSlug: 'surg_soap_new_visit' },
      '"0"',
    );
  });

  it('clear: DELETEs with If-Match and drops the row from the list', async () => {
    get.mockResolvedValue([ROW]);
    deleteWithIfMatch.mockResolvedValue({ ...ROW, version: 5 });
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(result.current.bindings).toEqual([ROW]));

    await act(async () => {
      await result.current.clear({ visitTypeKey: 'new-visit' });
    });
    expect(deleteWithIfMatch).toHaveBeenCalledWith('/users/me/document-template-assignments/new-visit', '"4"');
    expect(result.current.bindings).toEqual([]);
  });

  it('a failed list read leaves bindings null (unknown) and does not reject', async () => {
    get.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useDocumentTemplatePreferences());
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(result.current.bindings).toBeNull();
  });
});
