/**
 * TASK-1161 — the gateway → guardrail calls of a guard model test: `POST /api/v1/guardrail/models/dry-run` and
 * `GET /api/v1/guardrail/models/builtin-set`. The shape of `GuardrailJudgeDryRunClient`: the shared internal token and
 * the mandatory `X-Tenant-Id`, always SYSTEM, because a test judges platform draft configuration. Any failure is a
 * `GuardrailDryRunUnavailableError`. Case text is never logged.
 */
import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { TENANTLESS, internalServiceHeaders, resolveInternalAccessToken } from '../../common';
import { IAppSettingsService } from '../baseServices/_meta/appSettings/IAppSettingsService';
import { SecretsService } from '../baseServices/_meta/secrets/SecretsService';
import { GUARDRAIL_JUDGE_DEFAULTS, GUARDRAIL_JUDGE_TIMEOUT_KEY } from '../settings-registry/descriptors/guardrail-judge.descriptors';
import type { GuardExpectedOutcome } from './dto';
import { GuardrailDryRunUnavailableError } from './guardrail-judge-dry-run.client';

export const GUARD_MODEL_DRY_RUN_PATH = '/api/v1/guardrail/models/dry-run';
export const GUARD_MODEL_BUILTIN_SET_PATH = '/api/v1/guardrail/models/builtin-set';

export interface GuardDryRunCase {
  readonly caseId: string;
  readonly text: string;
}

export interface GuardDryRunCall {
  readonly taskKey: string;
  readonly modelSlug: string;
  readonly threshold?: number;
  readonly cases: readonly GuardDryRunCase[];
}

export interface GuardBuiltInSet {
  readonly version: string;
  readonly cases: ReadonlyArray<GuardDryRunCase & { readonly expected: GuardExpectedOutcome }>;
}

/** Guardrail answered and refused this model or call. `code` names why, and a test reports it as the verdict's reason. */
export class GuardModelDryRunRefusedError extends Error {
  constructor(readonly code: string) {
    super(`Guardrail refused the model test: ${code}.`);
    this.name = 'GuardModelDryRunRefusedError';
  }
}

/** 409 `MODEL_NOT_RESIDENT`, 404 `GUARD_MODEL_NOT_FOUND`, 503 `GUARD_MODEL_UNREADABLE`, 422 an invalid call. */
const REFUSAL_STATUSES: ReadonlySet<number> = new Set([404, 409, 422, 503]);

function refusalCode(error: unknown): string | null {
  const response = (error as { response?: { status?: number; data?: { code?: unknown; detail?: { code?: unknown } } } } | null)?.response;
  if (!response?.status || !REFUSAL_STATUSES.has(response.status)) return null;
  const code = response.data?.detail?.code ?? response.data?.code;
  if (typeof code === 'string') return code;
  return response.status === 422 ? 'GUARD_MODEL_TEST_REJECTED' : null;
}

@Injectable()
export class GuardModelTestClient {
  private readonly logger = new Logger(GuardModelTestClient.name);
  private readonly guardrailUrl: string;

  constructor(
    private readonly httpService: HttpService,
    configService: ConfigService,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    @Optional() @Inject(IAppSettingsService) private readonly appSettings?: IAppSettingsService,
  ) {
    // Bootstrap TRANSPORT address (rule 00): the only sanctioned env default.
    this.guardrailUrl = configService.get<string>('GUARDRAIL_URL') ?? 'http://localhost:8863';
  }

  /** The gateway only ever calls this for a model residency reports loaded, and says so: guardrail refuses it otherwise (AC-9). */
  async dryRun(call: GuardDryRunCall): Promise<ReadonlyArray<Record<string, unknown>>> {
    const body = await this.request(async (config) => {
      const timeout = (this.peerTimeoutSeconds() + 5) * 1000 * call.cases.length;
      return this.httpService.axiosRef.post(`${this.guardrailUrl}${GUARD_MODEL_DRY_RUN_PATH}`, { ...call, resident: true }, { ...config, timeout });
    });
    return Array.isArray(body.results) ? (body.results as Array<Record<string, unknown>>) : [];
  }

  async builtInSet(taskKey: string): Promise<GuardBuiltInSet> {
    const body = await this.request(async (config) =>
      this.httpService.axiosRef.get(`${this.guardrailUrl}${GUARD_MODEL_BUILTIN_SET_PATH}`, {
        ...config,
        params: { taskKey },
        timeout: (this.peerTimeoutSeconds() + 5) * 1000,
      }),
    );
    if (!Array.isArray(body.cases)) throw new GuardrailDryRunUnavailableError(`Guardrail has no built-in set for '${taskKey}'.`);
    return body as unknown as GuardBuiltInSet;
  }

  private peerTimeoutSeconds(): number {
    return (
      this.appSettings?.getValueWithDefault<number>(GUARDRAIL_JUDGE_TIMEOUT_KEY, GUARDRAIL_JUDGE_DEFAULTS[GUARDRAIL_JUDGE_TIMEOUT_KEY]) ??
      GUARDRAIL_JUDGE_DEFAULTS[GUARDRAIL_JUDGE_TIMEOUT_KEY]
    );
  }

  private async request(send: (config: { headers: Record<string, string> }) => Promise<{ data: unknown }>): Promise<Record<string, unknown>> {
    try {
      const headers = internalServiceHeaders({
        serviceToken: await resolveInternalAccessToken(this.secretsService, 'GUARDRAIL_SERVICE_TOKEN'),
        tenantId: SYSTEM_TENANT_ID,
        // Never used: the tenant id above is always set. Required by the helper's signature.
        tenantlessReason: TENANTLESS.CONTROL_PLANE,
      });
      const { data } = await send({ headers });
      if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('not an object');
      return data as Record<string, unknown>;
    } catch (error) {
      const code = refusalCode(error);
      if (code) throw new GuardModelDryRunRefusedError(code);
      this.logger.warn({ message: 'guardrail.model_test.unavailable', error: error instanceof Error ? error.name : 'unknown' });
      throw new GuardrailDryRunUnavailableError('The guardrail model test is unavailable.');
    }
  }
}
