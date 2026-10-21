'use client';

/**
 * TanStack Query v5 hooks for the document-template catalog. Mutations
 * invalidate the whole ['document-templates'] namespace — an admin console
 * prefers fresh reads over cache cleverness (rule 13).
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createDocumentTemplate,
  deleteDocumentTemplate,
  getEffectiveDocumentTemplate,
  getDocumentTemplate,
  getDocumentTemplateUsage,
  listDocumentTemplateVersions,
  listDocumentTemplates,
  pinDocumentTemplateVersion,
  previewDocumentTemplate,
  publishDocumentTemplate,
  updateDocumentTemplate,
} from './client';
import { documentTemplateKeys } from './keys';
import type { CreateDocumentTemplateRequest, PublishDocumentTemplateRequest, UpdateDocumentTemplateRequest } from './types';

export function useDocumentTemplates() {
  return useQuery({ queryKey: documentTemplateKeys.list(), queryFn: listDocumentTemplates });
}

/** Detail read: `data.data` is the template, `data.etag` feeds the Settings-tab PATCH. */
export function useDocumentTemplate(id: string) {
  return useQuery({ queryKey: documentTemplateKeys.detail(id), queryFn: () => getDocumentTemplate(id), enabled: !!id });
}

/** The server-resolved template for the tenant — feeds the "what is generated today" banner. */
export function useEffectiveDocumentTemplate() {
  return useQuery({ queryKey: documentTemplateKeys.effective(), queryFn: getEffectiveDocumentTemplate, retry: false });
}

export function useDocumentTemplateVersions(id: string) {
  return useQuery({ queryKey: documentTemplateKeys.versions(id), queryFn: () => listDocumentTemplateVersions(id), enabled: !!id });
}

/**
 * TASK-1081 — what still uses the template. Always re-read when a consumer mounts (`staleTime: 0`):
 * it backs a destructive confirm, and a consequence list that is minutes old is worse than none.
 */
export function useDocumentTemplateUsage(id: string) {
  return useQuery({ queryKey: documentTemplateKeys.usage(id), queryFn: () => getDocumentTemplateUsage(id), enabled: !!id, staleTime: 0, retry: false });
}

/** TASK-1082 — read-only preview of a published version; `versionNumber: null` = nothing to preview yet. */
export function useDocumentTemplatePreview(id: string, versionNumber: number | null) {
  return useQuery({
    queryKey: documentTemplateKeys.preview(id, versionNumber),
    queryFn: () => previewDocumentTemplate(id, versionNumber ?? undefined),
    enabled: !!id && versionNumber !== null,
    retry: false,
  });
}

function useInvalidateDocumentTemplates() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: documentTemplateKeys.root });
}

export function useCreateDocumentTemplate() {
  const invalidate = useInvalidateDocumentTemplates();
  return useMutation({ mutationFn: (body: CreateDocumentTemplateRequest) => createDocumentTemplate(body), onSuccess: invalidate });
}

export function useUpdateDocumentTemplate() {
  const invalidate = useInvalidateDocumentTemplates();
  return useMutation({
    mutationFn: ({ id, patch, etag }: { id: string; patch: UpdateDocumentTemplateRequest; etag: string }) => updateDocumentTemplate(id, patch, etag),
    onSuccess: invalidate,
  });
}

export function useDeleteDocumentTemplate() {
  const invalidate = useInvalidateDocumentTemplates();
  return useMutation({ mutationFn: (id: string) => deleteDocumentTemplate(id), onSuccess: invalidate });
}

export function usePublishDocumentTemplate() {
  const invalidate = useInvalidateDocumentTemplates();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PublishDocumentTemplateRequest }) => publishDocumentTemplate(id, body),
    onSuccess: invalidate,
  });
}

export function usePinDocumentTemplateVersion() {
  const invalidate = useInvalidateDocumentTemplates();
  return useMutation({
    mutationFn: ({ id, versionNumber }: { id: string; versionNumber: number }) => pinDocumentTemplateVersion(id, versionNumber),
    onSuccess: invalidate,
  });
}
