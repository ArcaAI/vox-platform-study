/** Words for the activity screen, from the AI Platform vocabulary (TASK-1166 contract). */

export const TIER_OPTIONS = [
  { value: 'primary', label: '1 · Selected' },
  { value: 'fallback-agent', label: '2 · Agent fallback' },
  { value: 'fallback-model', label: '2 · Agent fallback model' },
  { value: 'tenant-default', label: '3 · Tenant default' },
  { value: 'platform-default', label: '4 · Platform default' },
] as const;

const TIER_LABEL = new Map<string, string>(TIER_OPTIONS.map((option) => [option.value, option.label]));

export function tierLabel(kind: string | null | undefined): string {
  return kind ? (TIER_LABEL.get(kind) ?? kind) : '—';
}

/** The step name without its number, for the drawer headings. */
export function tierName(kind: string): string {
  return tierLabel(kind).replace(/^\d · /, '');
}

export const STATUS_OPTIONS = [
  { value: 'ok', label: 'Succeeded' },
  { value: 'error', label: 'Failed' },
  { value: 'timeout', label: 'Timed out' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

export function statusLabel(status: string): string {
  return STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

export function statusTone(status: string): 'ok' | 'bad' | 'warn' | 'neutral' {
  return status === 'ok' ? 'ok' : status === 'error' ? 'bad' : status === 'timeout' ? 'warn' : 'neutral';
}

/** Inference services, as the `service` filter names them. */
export const TASK_OPTIONS = [
  { value: 'text', label: 'Text generation' },
  { value: 'stt', label: 'Speech-to-text' },
  { value: 'tts', label: 'Text-to-speech' },
  { value: 'nlp', label: 'Medical NLP' },
  { value: 'guardrail', label: 'Guardrail' },
  { value: 'harness', label: 'Workflow harness' },
] as const;

export function taskLabel(service: string): string {
  return TASK_OPTIONS.find((option) => option.value === service)?.label ?? service;
}

export const WINDOW_OPTIONS = [
  { value: '1h', label: 'Last 1 h', ms: 3_600_000 },
  { value: '6h', label: 'Last 6 h', ms: 21_600_000 },
  { value: '24h', label: 'Last 24 h', ms: 86_400_000 },
  { value: '7d', label: 'Last 7 days', ms: 604_800_000 },
] as const;

export type WindowValue = (typeof WINDOW_OPTIONS)[number]['value'];
export const DEFAULT_WINDOW: WindowValue = '24h';

export function windowLabel(value: string): string {
  return WINDOW_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** `from`/`to` for a preset, anchored at a minute so the query key is stable between renders. */
export function windowRange(value: string, anchorMs: number): { from: string; to: string } {
  const preset = WINDOW_OPTIONS.find((option) => option.value === value) ?? WINDOW_OPTIONS[2];
  const to = Math.floor(anchorMs / 60_000) * 60_000;
  return { from: new Date(to - preset.ms).toISOString(), to: new Date(to).toISOString() };
}

export const COMPUTE_SOURCE_LABEL: Record<string, string> = { measured: 'Measured', apportioned: 'Apportioned', unavailable: 'Unavailable' };

export function computeSourceLabel(source: string | null | undefined): string {
  return source ? (COMPUTE_SOURCE_LABEL[source] ?? source) : 'Unavailable';
}

/** `errorClass` is an exception name; make it readable without inventing a taxonomy. */
export function errorClassLabel(errorClass: string | null, httpStatus: number | null): string {
  if (httpStatus && httpStatus >= 400) return `HTTP ${httpStatus}`;
  if (!errorClass) return '—';
  return errorClass.replace(/Error$|Exception$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** The "no agent" value of the agent filter (the API's `-`). */
export const NO_AGENT = '-';

/** The agent cell: its slug, or "No agent". */
export function agentLabel(slug: string | null | undefined): string {
  return slug ?? 'No agent';
}

/** An attempt's retry number (0-based on the wire): "First", then "Retry n". */
export function retryLabel(attempt: number): string {
  return attempt <= 0 ? 'First' : `Retry ${attempt}`;
}

/** "Retry n" for every attempt after the first. */
export function attemptLabel(attempt: number): string {
  return attempt <= 1 ? '1' : `Retry ${attempt - 1}`;
}

/** The `provider` value the in-process NLP and guardrail models are recorded under. Display only: the stored value is unchanged. */
const IN_PROCESS_PROVIDER = 'built-in';

/** The in-process models: no endpoint and no provider type, whether a row names their connection or not. */
export function isInProcessProvider(provider: string): boolean {
  return provider === IN_PROCESS_PROVIDER;
}

/** A provider as a person reads it; the in-process engine is not called "built-in", which also names a provider kind. */
export function providerDisplayName(provider: string): string {
  return provider === IN_PROCESS_PROVIDER ? 'HOPE in-process models' : provider;
}

const CAPABILITY_LABEL: Record<string, string> = {
  llm: 'Text generation',
  text: 'Text generation',
  stt: 'Speech-to-text',
  tts: 'Text-to-speech',
  embeddings: 'Embeddings',
};

/** The capability a provider row served; engine rows carry none. */
export function capabilityLabel(service: string | null | undefined): string {
  return service ? (CAPABILITY_LABEL[service] ?? taskLabel(service)) : '—';
}
