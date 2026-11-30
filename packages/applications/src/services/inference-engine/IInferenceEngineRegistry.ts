import type { AiModelFormat } from '@arcaai/domains';
import type { InferenceEngineResponse, RegisterInferenceEngineRequest, UpdateInferenceEngineRequest } from './dto/inference-engine.dto';
import type { EngineServingState } from './inference-engine.constants';

/**
 * TASK-1188 C-1 — the READ contract of the engine registry, frozen for the eligibility lane (2b).
 * Pure reads of SYSTEM configuration: no privilege gate, safe from any request context.
 */
export const IInferenceEngineRegistry = Symbol('IInferenceEngineRegistry');

export interface IInferenceEngineRegistry {
  /** Every registered engine that is NOT RETIRED (REGISTERED / HEALTHY / DEGRADED), slug order. */
  listRegistered(): Promise<InferenceEngineResponse[]>;

  /**
   * What the registry says about the engine behind one connection:
   *  - `NOT_AN_ENGINE`  — not a SYSTEM self-hosted inference row (a cloud vendor, a tenant BYO row,
   *                       an integration plane, or no such connection);
   *  - `NOT_REGISTERED` — a SYSTEM self-hosted connection no engine owns, or whose engine is RETIRED;
   *  - `UNHEALTHY`      — its engine is DEGRADED;
   *  - `SERVING`        — its engine is REGISTERED or HEALTHY.
   */
  servingStateFor(connectionId: string): Promise<EngineServingState>;
}

/**
 * TASK-1188 C-1 — the platform-admin write surface behind `admin/inference-engines`.
 * SUPER_ADMIN only; any other caller gets 404 on every method (the registry is invisible to it).
 */
export const IInferenceEngineAdminService = Symbol('IInferenceEngineAdminService');

export interface IInferenceEngineAdminService {
  list(options?: { includeRetired?: boolean }): Promise<InferenceEngineResponse[]>;
  get(id: string): Promise<InferenceEngineResponse>;
  /** Creates the engine AND its SYSTEM self-hosted connection in one transaction, or links an existing one. */
  register(request: RegisterInferenceEngineRequest): Promise<InferenceEngineResponse>;
  /** name, servedTasks, acceptedFormats, healthProbe — OCC on `_version`. */
  update(id: string, request: UpdateInferenceEngineRequest, expectedVersion?: number): Promise<InferenceEngineResponse>;
  /** status RETIRED + the owned connection disabled, one transaction. Idempotent on a RETIRED engine. */
  retire(id: string): Promise<InferenceEngineResponse>;
}

/** What a model registration learns from the registry (B1/B2). */
export interface EngineRegistrationTarget {
  engineId: string;
  engineSlug: string;
  connectionId: string;
  acceptedFormats: AiModelFormat[];
}
