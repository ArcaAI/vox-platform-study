import type { AssembledPrompt } from '../prompt/prompt-assembly.service';

export interface LegacyTextSummaryResponse {
  summary: string;
  llmProvider?: string;
  modelName?: string;
  processingTimeMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheHit?: boolean;
  qualityScore?: number;
}

interface TextGeneratePayload {
  prompt: string;
  system_prompt?: string;
  provider?: string;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  /** TASK-1001 OD-10 — OMITTED when unauthored, so TEXT applies the platform default. */
  frequency_penalty?: number;
  presence_penalty?: number;
  stream: false;
  response_format?: AssembledPrompt['responseFormat'];
  context?: Record<string, unknown>;
  /** TASK-1181 — set by a NOTE-writing caller only: TEXT's output-language guard enforces `tag`. */
  output_language?: { tag: string; enforce: boolean };
}

interface TextGenerateResponse {
  summary?: string;
  content?: string;
  llmProvider?: string;
  provider?: string;
  modelName?: string;
  model?: string;
  processingTimeMs?: number;
  latency_ms?: number;
  inputTokens?: number;
  outputTokens?: number;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  cacheHit?: boolean;
  cache_hit?: boolean;
  cached?: boolean;
  qualityScore?: number;
  quality_score?: number;
}

function pickNumber(source: Record<string, unknown> | undefined, ...keys: string[]): number | undefined {
  if (!source) {
    return undefined;
  }

  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }

  return undefined;
}

function pickString(source: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!source) {
    return undefined;
  }

  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
}

function shouldForwardResponseFormat(provider: string | undefined): boolean {
  if (!provider) {
    return false;
  }

  const normalized = provider.trim().toLowerCase();
  return normalized !== 'ollama';
}

/**
 * TASK-1012 item 11 — the `options` keys {@link buildTextGeneratePayload} reads as an ENGINE
 * selection. On a caller's opaque `options` bag they are an agent-resolution bypass: the model is
 * the tenant's TEXT_GENERATION agent, so they are dropped before the resolved pair is merged in.
 */
const CALLER_MODEL_SELECTION_KEYS = ['provider', 'textProvider', 'model', 'textModel'] as const;

/** A caller's `options` without the keys that would select the engine (see above). */
export function withoutCallerModelSelection(options: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!options) return options;
  const rest = { ...options };
  for (const key of CALLER_MODEL_SELECTION_KEYS) delete rest[key];
  return rest;
}

export function buildTextGeneratePayload(
  assembledPrompt: AssembledPrompt,
  options?: Record<string, unknown>,
  contextExtras?: Record<string, unknown>,
): TextGeneratePayload {
  const context = {
    ...(options ?? {}),
    ...(contextExtras ?? {}),
  };

  const temperature = pickNumber(options, 'temperature') ?? pickNumber(assembledPrompt.hyperparameters, 'temperature');
  const maxTokens = pickNumber(options, 'max_tokens', 'maxTokens') ?? pickNumber(assembledPrompt.hyperparameters, 'max_tokens', 'maxTokens');
  const topP = pickNumber(options, 'top_p', 'topP') ?? pickNumber(assembledPrompt.hyperparameters, 'top_p', 'topP');
  // TASK-1001 OD-10 — same precedence as `top_p`. Spread only when present: an absent key is what
  // tells TEXT to apply `text.generation.*Penalty`, so it must not travel as `undefined`/`null`.
  const frequencyPenalty =
    pickNumber(options, 'frequency_penalty', 'frequencyPenalty') ??
    pickNumber(assembledPrompt.hyperparameters, 'frequency_penalty', 'frequencyPenalty');
  const presencePenalty =
    pickNumber(options, 'presence_penalty', 'presencePenalty') ?? pickNumber(assembledPrompt.hyperparameters, 'presence_penalty', 'presencePenalty');
  const provider = pickString(options, 'provider', 'textProvider');

  return {
    prompt: assembledPrompt.userPrompt,
    system_prompt: assembledPrompt.systemPrompt,
    provider,
    model: pickString(options, 'model', 'textModel'),
    temperature,
    max_tokens: maxTokens,
    top_p: topP,
    ...(frequencyPenalty !== undefined ? { frequency_penalty: frequencyPenalty } : {}),
    ...(presencePenalty !== undefined ? { presence_penalty: presencePenalty } : {}),
    stream: false,
    response_format: shouldForwardResponseFormat(provider) ? (assembledPrompt.responseFormat ?? undefined) : undefined,
    context: Object.keys(context).length > 0 ? context : undefined,
  };
}

export function mapTextGenerateResponse(responseData: TextGenerateResponse): LegacyTextSummaryResponse {
  return {
    summary: responseData.summary ?? responseData.content ?? '',
    llmProvider: responseData.llmProvider ?? responseData.provider,
    modelName: responseData.modelName ?? responseData.model,
    processingTimeMs: responseData.processingTimeMs ?? responseData.latency_ms,
    inputTokens: responseData.inputTokens ?? responseData.usage?.prompt_tokens,
    outputTokens: responseData.outputTokens ?? responseData.usage?.completion_tokens,
    cacheHit: responseData.cacheHit ?? responseData.cache_hit ?? responseData.cached,
    qualityScore: responseData.qualityScore ?? responseData.quality_score,
  };
}
