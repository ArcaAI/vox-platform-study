import { AiInferenceAttemptPageResponse, ListInferenceAttemptsQuery, RecordInferenceAttemptsResponse } from './dto/inference-attempt.dto';

export interface IAiInferenceAttemptService {
  /** Validate and append a batch for one tenant. All or nothing; a duplicate is not an error. */
  recordBatch(tenantId: string, items: readonly unknown[]): Promise<RecordInferenceAttemptsResponse>;
  /** One tenant's attempts, newest first, by keyset. */
  list(tenantId: string, query: Omit<ListInferenceAttemptsQuery, 'tenantId'>): Promise<AiInferenceAttemptPageResponse>;
}

export const IAiInferenceAttemptService = Symbol('IAiInferenceAttemptService');
