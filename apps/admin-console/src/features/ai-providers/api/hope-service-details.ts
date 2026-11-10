'use client';

/**
 * TASK-1168 OD-12 — the per-service documents the HOPE service detail page shows (recovered from the
 * retired `/ai-services` screen). Guardrail and NLP documents are UPSTREAM-OWNED, proxied verbatim by
 * the gateway: they are typed as open records on purpose and rendered defensively. Never add a
 * schema or a fixed interface for them; an upstream rename must degrade the panel, not crash it.
 */
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { providerConnectionKeys } from './keys';

const BASE = 'admin/ai-services';

export type GuardrailStatus = Record<string, unknown>;
export type NlpStatus = Record<string, unknown>;

export interface GuardrailConfig {
  medicalValidation: Record<string, unknown>;
  analysisTypes: Record<string, unknown>;
}

export type HopeModelReadiness = 'ready' | 'loadable' | 'engine_down' | 'weights_missing' | 'credential_missing' | 'unknown';

export interface HopeReadinessModel {
  id: string;
  slug: string;
  taskType: string;
  provider: string | null;
  providerClass: string | null;
  readiness: HopeModelReadiness;
  detail: string | null;
}

/** Only the part this page reads; the gateway sends engines and services too. */
export interface HopeReadinessDocument {
  checkedAt: string | null;
  models: HopeReadinessModel[];
}

export const hopeServiceDetailKeys = {
  guardrailStatus: () => [...providerConnectionKeys.root, 'hope-service', 'guardrail', 'status'] as const,
  guardrailConfig: () => [...providerConnectionKeys.root, 'hope-service', 'guardrail', 'config'] as const,
  nlpStatus: () => [...providerConnectionKeys.root, 'hope-service', 'nlp', 'status'] as const,
  readiness: () => [...providerConnectionKeys.root, 'hope-service', 'readiness'] as const,
};

export function useGuardrailStatus() {
  return useQuery({ queryKey: hopeServiceDetailKeys.guardrailStatus(), queryFn: () => getJson<GuardrailStatus>(`${BASE}/guardrail/status`), retry: false });
}

export function useGuardrailConfig() {
  return useQuery({ queryKey: hopeServiceDetailKeys.guardrailConfig(), queryFn: () => getJson<GuardrailConfig>(`${BASE}/guardrail/config`), retry: false });
}

export function useNlpStatus() {
  return useQuery({ queryKey: hopeServiceDetailKeys.nlpStatus(), queryFn: () => getJson<NlpStatus>(`${BASE}/nlp/status`), retry: false });
}

/** The stored observation: a plain read, it triggers no probe (Refresh on the page does). */
export function useHopeServiceReadiness() {
  return useQuery({ queryKey: hopeServiceDetailKeys.readiness(), queryFn: () => getJson<HopeReadinessDocument>(`${BASE}/readiness`), retry: false, staleTime: 15_000 });
}
