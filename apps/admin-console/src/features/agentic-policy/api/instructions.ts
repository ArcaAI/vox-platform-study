'use client';

/**
 * The effective agentic instruction set for one tenant (`GET admin/agentic/instructions`), read by the
 * Instructions tab. Moved from the retired `/ai-services` feature (TASK-1168 OD-9). The shape mirrors
 * `AgenticInstructionsResponse` in @arcaai/applications field for field (no server import).
 */
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { agenticPolicyKeys } from './keys';
import type { HarnessPolicySource } from './types';

/** The prompt tier resolution picked (preferred → department → default). */
export interface ResolvedPromptTier {
  template: string;
  promptId: string;
  resolvedFrom: 'preferred' | 'department' | 'default';
  departmentId: string | null;
  promptType: string;
}

/** The vendored PDSQI-9 judge-prompt pin — version/hash only, non-editable. */
export interface JudgePromptPin {
  instrument: string;
  version: string;
  promptHash: string;
  source: string;
  license: string;
  paperDoi: string;
  rubricDimensions: string[];
  editable: boolean;
}

/** The five clinical-loop sensor thresholds from the effective policy. */
export interface SensorThresholds {
  entityFaithfulnessThreshold: number;
  coverageThreshold: number;
  citationPresenceThreshold: number;
  numericDoseThreshold: number;
  groundednessThreshold: number;
}

/** One safety criterion the loop enforces (derived from the effective policy). */
export interface SafetyCriterion {
  key: string;
  label: string;
  enabled: boolean;
  detail: string | null;
}

/** GET /admin/agentic/instructions — the effective instruction set for a tenant. */
export interface AgenticInstructions {
  tenantId: string;
  policySource: HarnessPolicySource;
  promptTier: ResolvedPromptTier;
  judgePrompt: JudgePromptPin;
  sensorThresholds: SensorThresholds;
  safetyCriteria: SafetyCriterion[];
}

/** Query params for the instruction-set read (all optional). */
export interface AgenticInstructionsParams {
  /** Super Admins target a tenant; tenant admins are pinned server-side. */
  tenantId?: string;
  /** Resolve the prompt tier against a department (omit = tenant baseline). */
  departmentId?: string;
  /**
   * A PHASE selector (`pre-summary`, `live`) or a free-text prompt key. It
   * stopped being a closed union at row 3, when visit type was still
   * tenant-admin defined; TASK-882 retired that catalogue outright (workflow
   * authors branch, and tenants align agents by `Agent.tags`), so the field is
   * now simply an open key and never a closed vocabulary.
   */
  promptType?: string;
}

/**
 * Tenant-scoped read: super admins target the working tenant via `?tenantId=`, tenant admins are
 * pinned server-side and a foreign id is 404 (no existence leak).
 */
export function getAgenticInstructions(params: AgenticInstructionsParams = {}): Promise<AgenticInstructions> {
  return getJson('admin/agentic/instructions', { ...params });
}

/**
 * `enabled` keeps the query parked until a working tenant is known, so an elevated session without
 * one never fires a request that can only 400. The tenant is part of the key.
 */
export function useAgenticInstructions(params: AgenticInstructionsParams, enabled: boolean) {
  return useQuery({
    queryKey: [...agenticPolicyKeys.root, 'instructions', params] as const,
    queryFn: () => getAgenticInstructions(params),
    enabled,
  });
}
