import { BadRequestException } from '@nestjs/common';
import { ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { ModelTaskType } from '@arcaai/domains';
import { DISCOVERABLE_ENGINE_PROVIDER_IDS, HOPE_MODELS_BUCKET, HOPE_MODELS_MOUNT } from '@arcaai/types';

/**
 * Model-registry vocabularies (TASK-860). Declared ONCE here for the
 * application + API layers; `packages/database/.../seed/ai-models/shared.ts`
 * carries a mirror because that package is a dependency leaf and cannot import
 * this one. Parity between the two is pinned by
 * `tests/contracts/ai-model-providers.contract.test.ts`.
 */

/**
 * Canonical runtime provider ids for registry rows (`AiModel.provider`).
 *
 * `ollama` is selectable with no platform-seeded catalog rows — the provider
 * logic stays, the model catalog went (owner decision 2026-08-17).
 */
export const AI_MODEL_PROVIDERS = [
  // The self-host engines (`ollama`, `lm-studio`, `vllm`, `llama-cpp`; OpenAI-compatible `/v1`
  // wire). TASK-1166 AC-A6 — derived from `PROVIDER_TYPES`, never spelled here.
  ...DISCOVERABLE_ENGINE_PROVIDER_IDS,
  'azure',
  'bedrock',
  'built-in',
  'sarvam',
  'openai',
  // Cloud tenant-BYO ASR vendors — distinct from the LLM-plane `azure` above
  // (different resource, different credential, different residency posture).
  // `CLOUD_BYO_PROVIDERS.stt` names these two; a catalogue row that said
  // `azure` instead resolved no BYO credential at all (TASK-888).
  'azure-speech',
  'azure-foundry',
  // Cloud tenant-BYO LLM providers.
  'anthropic',
  'vertex',
  // TASK-1150 — a tenant's own OpenAI-compatible service. Tenant rows only (`buildByoModelProps`).
  'openai-compatible',
] as const;

/**
 * The subset of providers whose models live on a server we can
 * ENUMERATE (`admin/ai-models/discovery`). Cloud providers have nothing to
 * "discover".
 */
export const DISCOVERABLE_AI_MODEL_PROVIDERS = DISCOVERABLE_ENGINE_PROVIDER_IDS;

/**
 * The serving-library vocabulary (`AiModel.libraryName`) — the Hugging Face
 * Hub's `library_name` facet, restricted to what this platform can load. It
 * replaces the overloaded `format` + `provider` pair for loader selection.
 */
export const AI_MODEL_LIBRARIES = [
  // Self-hosted — apps/stt
  'faster-whisper',
  'whisper.cpp',
  'ctranslate2',
  'parakeet.cpp',
  'nemo',
  'onnxruntime',
  'pyrnnoise',
  'deepfilternet',
  'speechbrain',
  'pyannote-audio',
  'cadence-punctuation',
  // Self-hosted — apps/nlp / apps/tts / shared
  'transformers',
  'gliner2',
  'llama.cpp',
  'kokoro',
  'parler-tts',
  // Engine hosts (OpenAI-compatible `/v1`)
  'lm-studio',
  'ollama',
  'vllm',
  // Cloud vendors
  'azure-speech',
  'azure-foundry',
  'azure-openai',
  'openai',
  'sarvam',
  'bedrock',
  'anthropic',
  'vertex',
  // TASK-1150 — a tenant's own OpenAI-compatible service.
  'openai-compatible',
] as const;

export type AiModelLibrary = (typeof AI_MODEL_LIBRARIES)[number];

/**
 * The workload that executes a registry row (`AiModel.servedBy`). Cloud rows
 * are GOVERNED by the gateway (credentials, cascade — TASK-862) and EXECUTED
 * by the owning service, so they name that service, not the gateway.
 */
export const AI_MODEL_SERVED_BY = [
  'stt',
  'stt-worker',
  'nlp',
  'tts',
  'tts-worker',
  'lmstudio',
  'text',
  'gateway-proxy',
  // TASK-1010 (OD-9) — the vLLM inference service. Its rows are their own registry entries
  // (readiness and inventory stay per serving target), reached through an agent. TASK-1021 renamed
  // it from `asr-vllm` when `apps/asr-vllm` became `apps/vllm` (D-13).
  'vllm',
] as const;

export type AiModelServedBy = (typeof AI_MODEL_SERVED_BY)[number];

/**
 * Libraries whose loaders read a Hugging Face HUB CACHE directory
 * (`hf/hub/models--<org>--<repo>/snapshots/<sha>/…`) rather than a flat
 * `<slug>/<version>/` prefix. The publisher lays these out as a verbatim HF
 * cache (README §3.3) so `HF_HOME=/mnt/models-bucket/hf` + `HF_HUB_OFFLINE=1`
 * serves them without any per-library path plumbing.
 */
export const HF_CACHE_LIBRARIES: ReadonlySet<string> = new Set<AiModelLibrary>([
  'transformers',
  'gliner2',
  'speechbrain',
  'pyannote-audio',
  'kokoro',
  'parler-tts',
  'cadence-punctuation',
]);

/**
 * `AiModel.taskType` → the Hugging Face `pipeline_tag` (kebab-case). The
 * Prisma/TS identifier stays `taskType` (parallel-safety deviation 1 of the
 * TASK-860 brief); the DTO derives `pipelineTag` from this table.
 *
 * The three HOPE extensions map onto the nearest Hub tag: the two diarization
 * members are audio-classification heads; `GUARDRAIL` types the granite-guardian
 * screen, which the Hub tags `text-generation` (it is an LLM).
 */
export const MODEL_TASK_TYPE_TO_PIPELINE_TAG: Record<ModelTaskType, string> = Object.values(ModelTaskType).reduce(
  (acc, taskType) => {
    acc[taskType] = taskType.toLowerCase().replace(/_/g, '-');
    return acc;
  },
  {
    [ModelTaskType.GUARDRAIL]: 'text-generation',
    [ModelTaskType.SPEAKER_DIARIZATION]: 'audio-classification',
    [ModelTaskType.SPEAKER_EMBEDDING]: 'audio-classification',
    [ModelTaskType.UNKNOWN]: 'other',
  } as Record<ModelTaskType, string>,
);

/**
 * The `hope-models` bucket — see `infrastructure/docker/minio/README.md`.
 * A bucket name, not tenant/environment config: every other consumer of this
 * bucket (STT's `StoragePathResolver`, harness) hardcodes the same literal, and
 * MinIO credentials/endpoint — the part that actually varies per environment —
 * resolve through the existing `IS3Service`, never a new env var here.
 */
// TASK-1023 OD-8: declared once in `@arcaai/types` (shared with the console); re-exported here so
// existing call sites keep their import path.
export { HOPE_MODELS_BUCKET, HOPE_MODELS_MOUNT };

/**
 * `localPath` is DERIVED (TASK-860 D-2): the mount + the bucket prefix, plus
 * the primary object for single-file loaders (whisper.cpp, llama.cpp). Never
 * an operator free-text field — the create/update DTOs reject it.
 */
export function deriveLocalPath(bucketPrefix: string, primaryObject?: string | null): string {
  const prefix = bucketPrefix.replace(/^\/+/, '').replace(/\/+$/, '');
  const base = `${HOPE_MODELS_MOUNT}/${prefix}/`;
  return primaryObject ? `${base}${primaryObject.replace(/^\/+/, '')}` : base;
}

/**
 * `bucketPrefix` must be RELATIVE to the `hope-models` bucket root, never
 * bucket-qualified (TASK-960 D2): `HOPE_MODELS_MOUNT` already IS that bucket's
 * root inside every serving pod, so a stored value of `hope-models/x` (or an
 * `s3://hope-models/x` URI pasted in from a `sourceUri` field) makes
 * `deriveLocalPath()` produce `/mnt/models-bucket/hope-models/x` — a path
 * that does not exist. Applied to `bucketPrefix` on both `CreateModelRequest`
 * and `UpdateModelRequest` via `@Validate(BucketRelativePrefixConstraint)`.
 *
 * An empty string is deliberately ACCEPTED: it is the documented sentinel the
 * update DTO uses to CLEAR `bucketPrefix` (+ `primaryObject`), not a value to
 * validate as a path. Presence/absence and other shape checks (`@IsString`,
 * `@MaxLength`) are the other decorators' job — this constraint answers only
 * "is this bucket-relative?".
 */
@ValidatorConstraint({ name: 'bucketRelativePrefix', async: false })
export class BucketRelativePrefixConstraint implements ValidatorConstraintInterface {
  /** Ensures a single trailing slash, without asserting anything about validity. */
  static normalize(value: string): string {
    const trimmed = value.replace(/^\/+/, '');
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  }

  validate(value: unknown): boolean {
    if (typeof value !== 'string' || value === '') return true;
    if (/^s3:\/\//i.test(value)) return false;
    const normalized = BucketRelativePrefixConstraint.normalize(value);
    // The mount path is REJECTED, not rewritten: this validator answers "is this bucket-relative?",
    // and a stored `/mnt/models-bucket/x` would derive `/mnt/models-bucket/mnt/models-bucket/x`.
    // Callers that accept a pasted path normalise it first (`normaliseBucketPath`).
    const mount = `${HOPE_MODELS_MOUNT.replace(/^\/+/, '')}/`;
    if (normalized === mount || normalized.startsWith(mount)) return false;
    return normalized !== `${HOPE_MODELS_BUCKET}/` && !normalized.startsWith(`${HOPE_MODELS_BUCKET}/`);
  }

  defaultMessage(): string {
    return (
      `bucketPrefix must be a path relative to the '${HOPE_MODELS_BUCKET}' bucket root — do not repeat the bucket ` +
      `name or the mount path, or use an 's3://' scheme. The bucket is already mounted at '${HOPE_MODELS_MOUNT}', so a ` +
      `bucket-qualified value resolves to a path that does not exist.`
    );
  }
}

/**
 * A path in the models bucket, however it was pasted, as the bucket-relative prefix it names —
 * with ONE trailing slash. Accepts the mount a serving pod sees (`/mnt/models-bucket/x`), a
 * bucket-qualified path (`hope-models/x`), an S3 URI (`s3://hope-models/x`) or a bare prefix
 * (`x`); each of those is stripped ONCE, in that order.
 *
 * Throws 400 `PATH_INVALID` for an empty result (the bucket root is not a model), a `.` or `..`
 * segment, or an S3 URI naming another bucket.
 */
export function normaliseBucketPath(input: string): string {
  const invalid = (reason: string) =>
    new BadRequestException({ code: 'PATH_INVALID', message: `'${input}' is not a path in the models bucket: ${reason}` });

  let path = (input ?? '').trim();
  const s3 = /^s3:\/\/([^/]*)(\/|$)/i.exec(path);
  if (s3) {
    if (s3[1] !== HOPE_MODELS_BUCKET) throw invalid(`only the '${HOPE_MODELS_BUCKET}' bucket holds models.`);
    path = path.slice(s3[0].length);
  }
  const mount = HOPE_MODELS_MOUNT.replace(/\/+$/, '');
  if (path === mount || path.startsWith(`${mount}/`)) path = path.slice(mount.length);
  path = path.replace(/^\/+/, '');
  if (path === HOPE_MODELS_BUCKET || path.startsWith(`${HOPE_MODELS_BUCKET}/`)) path = path.slice(HOPE_MODELS_BUCKET.length);

  const segments = path.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) throw invalid('choose a folder or a file inside the bucket.');
  if (segments.some((segment) => segment === '.' || segment === '..')) throw invalid("'.' and '..' segments are not allowed.");
  return `${segments.join('/')}/`;
}

/**
 * The row shape `derivedLocalPath` needs. Structural on purpose: the entity, a
 * `ModelResponse` and a plain projection all satisfy it, and none of them has to
 * import the other.
 */
export interface BucketIdentity {
  bucketPrefix?: string | null;
  primaryObject?: string | null;
  /** Decides whether the derived path names the primary OBJECT or its DIRECTORY. */
  libraryName?: string | null;
}

/**
 * Libraries whose loader opens ONE file, so the derived `localPath` names the
 * primary object rather than the directory holding it.
 *
 * Declared HERE rather than in the publish processor (TASK-890 L1) because the
 * derivation and the publish job must agree by construction: they used to agree
 * only because the job wrote the value into a column every reader then trusted.
 * With the column gone, one shared set is what keeps a multi-file loader from
 * being handed a file path.
 */
export const SINGLE_FILE_LIBRARIES: ReadonlySet<string> = new Set(['whisper.cpp', 'llama.cpp', 'onnxruntime', 'parakeet.cpp']);

/**
 * TASK-890 §3.11 — `localPath` as a DERIVATION, never a column read.
 *
 * The three bookkeeping columns (`downloadStatus`, `downloadedAt`, `fileSizeMb`)
 * and `localPath` itself are dropped by L2. `localPath` survives as a WIRE field
 * on the resolved specs, because `apps/stt` still reads `local_path` as the
 * highest-precedence weight location — so the VALUE must not change, only where
 * it comes from. This function is that "where": the bucket identity, and
 * nothing else. A row with no `bucketPrefix` derives `null`, which is exactly
 * what makes the downstream resolvers fall back to `sourceUri` scheme dispatch.
 *
 * Deliberately does NOT fall back to a stored `localPath` even when one is
 * present: a fallback would keep the column alive in behaviour after L2 removes
 * it in schema, and the two would then disagree silently.
 */
export function derivedLocalPath(row: BucketIdentity | null | undefined): string | null {
  if (!row?.bucketPrefix) return null;
  const singleFile = row.libraryName ? SINGLE_FILE_LIBRARIES.has(row.libraryName) : false;
  return deriveLocalPath(row.bucketPrefix, singleFile ? (row.primaryObject ?? null) : null);
}

/**
 * TASK-1166 AC-B2–B4 — the named refusals of `POST admin/ai-models/register-from-provider`. Thrown as
 * `{ code, message, ...detail }` so the register wizard branches on the code, not the prose.
 */
export const REGISTER_FROM_PROVIDER_ERROR_CODES = Object.freeze({
  /** 404 — no platform (SYSTEM) connection with that id. */
  CONNECTION_NOT_FOUND: 'PROVIDER_CONNECTION_NOT_FOUND',
  /** 400 — the connection is not a platform self-hosted provider (`openai-compatible` with a type). */
  PROVIDER_NOT_REGISTRABLE: 'PROVIDER_NOT_REGISTRABLE',
  /** 400 — the same wire id twice in one request. */
  DUPLICATE_ENTRY: 'MODEL_ENTRY_DUPLICATED',
  /** 400 — a task type the connection's service does not serve. */
  TASK_TYPE_MISMATCH: 'MODEL_TASK_TYPE_MISMATCH',
  /** 400 — Ollama / LM Studio need an explicit context length; carries `wireModelIds`. */
  CONTEXT_LENGTH_REQUIRED: 'MODEL_CONTEXT_LENGTH_REQUIRED',
  /** 400 — `limitedToPlans` names a plan that is not offered (TRIAL, OD-3). */
  PLAN_NOT_OFFERED: 'MODEL_PLAN_NOT_OFFERED',
  /** 409 — one or more ids are already registered on the connection, or their slug is taken; carries `conflicts`. */
  ALREADY_REGISTERED: 'MODEL_ALREADY_REGISTERED',
} as const);
