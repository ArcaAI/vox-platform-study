'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createServiceAccount,
  getServiceAccount,
  getServiceAccountScopes,
  listServiceAccounts,
  revokeServiceAccount,
  rotateServiceAccount,
  updateServiceAccount,
} from './client';
import { serviceAccountKeys } from './keys';
import type { CreateServiceAccountRequest, UpdateServiceAccountRequest } from './types';

export function useServiceAccountScopes() {
  return useQuery({ queryKey: serviceAccountKeys.scopes(), queryFn: getServiceAccountScopes, staleTime: Infinity });
}

export function useServiceAccounts() {
  return useQuery({ queryKey: serviceAccountKeys.list(), queryFn: listServiceAccounts });
}

export function useServiceAccount(id: string | null) {
  return useQuery({ queryKey: serviceAccountKeys.detail(id ?? ''), queryFn: () => getServiceAccount(id ?? ''), enabled: !!id });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: serviceAccountKeys.root });
}

export function useCreateServiceAccount() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (body: CreateServiceAccountRequest) => createServiceAccount(body), onSuccess: invalidate });
}

export function useUpdateServiceAccount() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, body, etag }: { id: string; body: UpdateServiceAccountRequest; etag: string }) => updateServiceAccount(id, body, etag),
    onSuccess: invalidate,
  });
}

export function useRotateServiceAccount() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => rotateServiceAccount(id), onSuccess: invalidate });
}

export function useRevokeServiceAccount() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => revokeServiceAccount(id), onSuccess: invalidate });
}
