'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { playgroundConsultationKeys } from './keys';
import {
  changeConsultationDepartment,
  getConsultationDetail,
  getConsultationDocumentTemplate,
  getConsultationWritingStyle,
  listSelectableDocumentTemplates,
  listSelectableWorkflows,
  type SelectableWorkflow,
} from './personalization';

/**
 * The workflow picker's data for the department a consultation is about to open in. Fails OPEN like the
 * SDK hook it replaces: `workflows` is `null` when the read failed (cannot tell), `[]` when none are
 * published, so a blip never reads as "this hospital has no workflows". Keyed per department, so
 * changing the department refetches.
 */
export function useDepartmentWorkflows(departmentId: string, enabled = true): { workflows: SelectableWorkflow[] | null; isLoading: boolean } {
  const query = useQuery({
    queryKey: playgroundConsultationKeys.selectableWorkflows(departmentId),
    queryFn: () => listSelectableWorkflows(departmentId || undefined),
    enabled,
    retry: false,
  });
  // A disabled query has no data yet: that is "still loading" to the picker, never "none published".
  return { workflows: query.isError ? null : (query.data ?? []), isLoading: !enabled || query.isLoading };
}

export function useConsultationTemplate(consultationId: string | null) {
  return useQuery({
    queryKey: [...playgroundConsultationKeys.personalization(consultationId ?? ''), 'template'],
    queryFn: () => getConsultationDocumentTemplate(consultationId ?? ''),
    enabled: !!consultationId,
    retry: false,
  });
}

export function useSelectableTemplates(consultationId: string | null) {
  return useQuery({
    queryKey: [...playgroundConsultationKeys.personalization(consultationId ?? ''), 'selectable'],
    queryFn: () => listSelectableDocumentTemplates(consultationId ?? ''),
    enabled: !!consultationId,
    retry: false,
  });
}

export function useConsultationWritingStyle(consultationId: string | null) {
  return useQuery({
    queryKey: [...playgroundConsultationKeys.personalization(consultationId ?? ''), 'writing-style'],
    queryFn: () => getConsultationWritingStyle(consultationId ?? ''),
    enabled: !!consultationId,
    retry: false,
  });
}

export function useConsultationDetail(consultationId: string | null) {
  return useQuery({
    queryKey: playgroundConsultationKeys.consultationDetail(consultationId ?? ''),
    queryFn: () => getConsultationDetail(consultationId ?? ''),
    enabled: !!consultationId,
    retry: false,
  });
}

/** PATCH the department while the consultation is OPEN; refreshes the row and every personalization read. */
export function useChangeConsultationDepartment(consultationId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ departmentId, etag }: { departmentId: string; etag: string }) => changeConsultationDepartment(consultationId ?? '', departmentId, etag),
    onSettled: () => {
      if (!consultationId) return;
      void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.consultationDetail(consultationId) });
      void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.personalization(consultationId) });
    },
  });
}
