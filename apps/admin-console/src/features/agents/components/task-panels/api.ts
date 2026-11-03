/**
 * TASK-1114 W2 (L-AGENT-MEDIA) — the calls and shapes the per-task test panels need that the
 * agents feature API does not carry yet. Every shape mirrors the merged backend:
 *  - draft test `result`  — `packages/applications/src/services/agent/dto/agent-test-ack.response.ts`
 *    (`AgentTestTaskResultResponse`) and `dto/test-agent.request.ts` (`AgentTestOverridesRequest`)
 *  - ASR detail           — `packages/applications/src/services/stt/job/dto/job-detail.response.ts`
 *  - TTS blob             — `apps/api/src/modules/agent/tts-blob-delivery.ts` (`SpeechBlobResponse`)
 *  - NER fields           — README §Frozen W1 interfaces "NER"
 */
import { GatewayError, getJson, hopeUrl, request } from '@/shared/api';
import type { TranscriptionJobDetail, TtsBlobMetrics } from '@/shared/run-inspector';
import type { AgentNerEntity, AgentTestAck } from '../../api';

// ---------------------------------------------------------------------------------------------
// NER (AC-16) — additive fields on the entity, plus vitals and metrics on the answer.
// ---------------------------------------------------------------------------------------------

export type NerAssertion = 'PRESENT' | 'ABSENT' | 'HISTORICAL' | 'FAMILY' | 'HYPOTHETICAL';

export interface NerCodes {
  snomed?: string | null;
  icd?: string | null;
  rxnorm?: string | null;
  loinc?: string | null;
  umls?: string | null;
}

export interface TaskNerEntity extends AgentNerEntity {
  assertion?: NerAssertion | null;
  normalizedText?: string | null;
  codes?: NerCodes | null;
}

export interface NerVital {
  name: string;
  value: number | string;
  unit?: string;
}

export interface NerMetrics {
  inferenceMs?: number | null;
  device?: string | null;
  charCount?: number | null;
  modelVersion?: string | null;
  latencyMs?: number | null;
  provider?: string | null;
  model?: string | null;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------------------------
// TTS (AC-15) — `delivery: 'blob'`.
// ---------------------------------------------------------------------------------------------

export interface SpeechBlob {
  mediaId: string;
  url: string;
  expiresAt: string;
  format: string;
  sampleRate: number | null;
  durationMs: number | null;
  metrics?: TtsBlobMetrics;
}

// ---------------------------------------------------------------------------------------------
// Draft test, non-text (OD-9) — `POST admin/agents/:id/test` with `dryRun: false`.
// ---------------------------------------------------------------------------------------------

/** OD-13 — this run only; the gateway never writes them to the agent version. */
export interface TaskTestOverrides {
  voice?: string;
  speed?: number;
  language?: string;
  languageMode?: string;
}

export interface TaskDraftTestRequest {
  input?: Record<string, unknown>;
  mediaId?: string;
  overrides?: TaskTestOverrides;
}

export type DraftTaskResult =
  | {
      kind: 'ner';
      entities: TaskNerEntity[];
      vitals: NerVital[] | null;
      assertionComputed?: boolean;
      rejectedEntities?: TaskNerEntity[];
      metrics: NerMetrics;
    }
  | ({ kind: 'tts' } & SpeechBlob & { metrics: TtsBlobMetrics })
  | { kind: 'stt'; jobId: string };

export type TaskDraftTestAck = Omit<AgentTestAck, 'mode'> & { mode: AgentTestAck['mode'] | 'run'; result?: DraftTaskResult };

/** Drop empty override keys so an unset field never reaches the wire as `""`. */
export function compactOverrides(overrides: TaskTestOverrides | undefined): TaskTestOverrides | undefined {
  if (!overrides) return undefined;
  const out: TaskTestOverrides = {};
  if (overrides.voice?.trim()) out.voice = overrides.voice.trim();
  if (typeof overrides.speed === 'number' && Number.isFinite(overrides.speed)) out.speed = overrides.speed;
  if (overrides.language?.trim()) out.language = overrides.language.trim();
  if (overrides.languageMode?.trim()) out.languageMode = overrides.languageMode.trim();
  return Object.keys(out).length ? out : undefined;
}

export async function runDraftTaskTest(agentId: string, body: TaskDraftTestRequest, signal?: AbortSignal): Promise<DraftTaskResult> {
  const overrides = compactOverrides(body.overrides);
  const { data: ack } = await request<TaskDraftTestAck>(`admin/agents/${encodeURIComponent(agentId)}/test`, {
    method: 'POST',
    body: {
      dryRun: false,
      ...(body.input ? { input: body.input } : {}),
      ...(body.mediaId ? { mediaId: body.mediaId } : {}),
      ...(overrides ? { overrides } : {}),
    },
    signal,
  });
  if (!ack.result) throw new GatewayError(502, 'The draft test returned no result.');
  return ack.result;
}

// ---------------------------------------------------------------------------------------------
// The published (ACTIVE) TTS path in blob mode — `POST agents/:slug/speech {delivery:'blob'}`.
// The business-plane route takes `text` / `ssml` only: overrides are a draft-test feature.
// ---------------------------------------------------------------------------------------------

export async function synthesizeSpeechBlob(slug: string, input: { text?: string; ssml?: string }, signal?: AbortSignal): Promise<SpeechBlob> {
  const response = await fetch(hopeUrl(`agents/${encodeURIComponent(slug)}/speech`), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ...input, delivery: 'blob' }),
    signal,
  });
  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    let code: string | undefined;
    let body: unknown;
    try {
      body = await response.json();
      const record = body as { message?: string | string[]; error?: string; code?: string };
      message = (Array.isArray(record.message) ? record.message.join('; ') : record.message) || message;
      code = record.code ?? record.error;
    } catch {
      // not JSON — keep the status line
    }
    throw new GatewayError(response.status, message, code, body);
  }
  return (await response.json()) as SpeechBlob;
}

// ---------------------------------------------------------------------------------------------
// ASR (AC-14) — the admin-plane job detail. Masked unless `reveal`; a reveal is audited.
// ---------------------------------------------------------------------------------------------

export type { TranscriptionJobDetail };

export function getTranscriptionJobDetail(jobId: string, reveal = false): Promise<TranscriptionJobDetail> {
  return getJson(`admin/audio/transcription-jobs/${encodeURIComponent(jobId)}/detail`, reveal ? { reveal: true } : undefined);
}

/** `GET audio/transcription-jobs/language-modes` — the backend-authoritative catalogue (`SttLanguageModeCatalog`). */
export interface LanguageMode {
  id: string;
  label: string;
  kind: 'single' | 'code_switch' | 'auto';
  effective?: 'native' | 'degraded' | 'unsupported';
}

export async function getLanguageModes(agentSlug?: string): Promise<LanguageMode[]> {
  const catalog = await getJson<{ modes?: LanguageMode[] }>('audio/transcription-jobs/language-modes', agentSlug ? { agentSlug } : undefined);
  return Array.isArray(catalog?.modes) ? catalog.modes : [];
}
