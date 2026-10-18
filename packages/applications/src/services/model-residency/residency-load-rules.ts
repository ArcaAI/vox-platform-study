import { AiModelAvailability, ModelTaskType } from '@arcaai/domains';
import { ASR_SPEC_ROLE_TASK_TYPE, type AsrSpecModelRole } from '@arcaai/types';
import { derivedLocalPath } from '../ai-model/constants';

/**
 * TASK-1055 — the residency load rules that depend on the catalogue ROW alone: which nlp cache a row
 * loads into, and why a row cannot be loaded at all. Pure (no repository, no Nest), so the catalogue
 * view states the same refusal the load-spec builder throws (`residency-load-spec.builder.ts` holds the
 * full derivation order and the run-time halves: reported slots, the `nlp.diagnosis` / `nlp.ner`
 * elections).
 */

export const SEQ_CLS_GUARD = 'nlp_seq_cls_guard';
export const JUDGE_GUARD = 'nlp_judge_guard';
/** nlp caches whose slot needs nothing beyond `{cache, model_path}`. */
const SIMPLE_NLP_CACHES = new Set(['nlp_token_classifier', 'nlp_text_classifier', 'nlp_gliner2_guard', SEQ_CLS_GUARD, JUDGE_GUARD]);
export const SUGGESTER = 'nlp_medical_suggester';
export const ENTAILMENT = 'nlp_entailment_scorer';
/** Every cache `apps/nlp/src/nlp/residency.py#_plan` accepts. */
export const NLP_CACHES = new Set([...SIMPLE_NLP_CACHES, SUGGESTER, ENTAILMENT]);
/** The one judge protocol nlp's `/guard/judge` has a runtime for (`api/v1/rest/guard.py`). */
const NLP_JUDGE_PROTOCOL = 'qwen3guard_native';
/** `/guard/classify` runtimes by `libraryName` (guardrail `external_nlp_client.py`); `gliner2` is matched first. */
const GUARD_CLASSIFY_LIBRARIES: Record<string, string> = { transformers: SEQ_CLS_GUARD };
/**
 * TASK-1055 wave 3 — the `ResolvedAsrSpec` role an stt row loads in, from its `taskType`: the spec's own
 * role → taskType map inverted, plus `SPEAKER_DIARIZATION` → `embedding` (the diarization stage loads its
 * speaker-embedding model).
 */
const STT_ROLE_BY_TASK_TYPE: Readonly<Record<string, AsrSpecModelRole>> = Object.freeze({
  ...Object.fromEntries(Object.entries(ASR_SPEC_ROLE_TASK_TYPE).map(([role, taskType]) => [taskType, role as AsrSpecModelRole])),
  SPEAKER_DIARIZATION: 'embedding',
});

export type NlpRow = {
  id: string;
  sourceUri: string;
  taskType?: unknown;
  libraryName?: string | null;
  architecture?: string | null;
  metaData?: unknown;
  bucketPrefix?: string | null;
  primaryObject?: string | null;
};
export const isRec = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The slice of a catalogue row the static rules read. `AiModelEntity` satisfies it. */
export type LoadSpecRow = Omit<NlpRow, 'id' | 'sourceUri'> & { slug?: string; sourceUri?: string };

/** TASK-1055 FU-3 — the inventory's measured verdict (`ModelInventoryService`). `AiModelEntity` carries it. */
export type AvailabilityFacts = {
  availability?: unknown;
  availabilityCheckedAt?: Date | string | null;
  availabilityDetail?: unknown;
};

/**
 * TASK-1055 FU-3 — a row whose weights the inventory MEASURED as absent cannot load (seen live:
 * `qwen3guard-gen-0.6b` with no GGUF on the LM Studio tier, a whisper.cpp q8_0 row whose snapshot holds
 * only the f16 file). Only a CHECKED `MISSING` blocks: an unmeasured row, `PARTIAL`, `AVAILABLE` and
 * `NOT_APPLICABLE` never do.
 */
export function availabilityBlockedReason(row: AvailabilityFacts): string | null {
  if (row.availability !== AiModelAvailability.MISSING || !row.availabilityCheckedAt) return null;
  const reason = isRec(row.availabilityDetail) && typeof row.availabilityDetail.reason === 'string' ? row.availabilityDetail.reason : null;
  return reason ? `Weights are not published to the models bucket — ${reason}` : 'Weights are not published to the models bucket';
}

/**
 * What the row ALONE says about the nlp slot: a cache, a refusal, or "a text classifier — the SYSTEM
 * `nlp.diagnosis` election decides whether it is the suggester". Pure; no repository read.
 */
export type StaticNlpSlot = { cache: string } | { refusal: string; underivable?: true } | { electionDecides: true };

/**
 * TASK-1074 — a `labelTaxonomy` that DECLARES classification (`labels` / `tasks` / `threshold` /
 * `benignLabels`) marks a guardrail classifier. A NER row's label-correction `lexicon` alone does not.
 */
function declaresClassifierTaxonomy(taxonomy: unknown): boolean {
  if (taxonomy === undefined) return false;
  if (!isRec(taxonomy)) return true;
  return ['labels', 'tasks', 'threshold', 'benignLabels'].some((key) => taxonomy[key] !== undefined);
}

export function staticNlpSlot(row: LoadSpecRow): StaticNlpSlot {
  const ref = row.sourceUri ?? row.slug ?? 'this model';
  const meta = isRec(row.metaData) ? row.metaData : {};
  if (row.libraryName === 'gliner2' || row.architecture === 'gliner2') return { cache: 'nlp_gliner2_guard' };
  if (meta.entailment !== undefined) {
    if (!isRec(meta.entailment)) {
      return {
        refusal: `nlp_entailment_scorer for '${ref}' needs its calibration (AiModel _metadata.entailment), which the catalogue row does not declare; nlp refuses to load the scorer without it.`,
      };
    }
    if (!derivedLocalPath(row as never)) {
      return {
        refusal: `nlp_entailment_scorer for '${ref}' needs the model's local path, and the catalogue row has none (not published to the models bucket); the scorer never auto-downloads.`,
      };
    }
    return { cache: ENTAILMENT };
  }
  if (meta.judge !== undefined) {
    const protocol = isRec(meta.judge) ? meta.judge.protocol : undefined;
    if (protocol === NLP_JUDGE_PROTOCOL) return { cache: JUDGE_GUARD };
    return {
      refusal: `'${ref}' is a guard judge (AiModel _metadata.judge) with protocol '${String(protocol)}', and nlp's /guard/judge runs only '${NLP_JUDGE_PROTOCOL}'; serve it from LM Studio (servedBy lmstudio) or change its protocol.`,
    };
  }
  if (declaresClassifierTaxonomy(meta.labelTaxonomy)) {
    const cache = row.libraryName ? GUARD_CLASSIFY_LIBRARIES[row.libraryName] : undefined;
    if (cache) return { cache };
    return {
      refusal: `'${ref}' is a guardrail classifier (AiModel _metadata.labelTaxonomy) on library '${String(row.libraryName)}', and nlp's /guard/classify runs only gliner2 and transformers; nlp would refuse it.`,
    };
  }
  if (row.taskType === ModelTaskType.TOKEN_CLASSIFICATION) return { cache: 'nlp_token_classifier' };
  if (row.taskType === ModelTaskType.TEXT_CLASSIFICATION) return { electionDecides: true };
  return {
    underivable: true,
    refusal: `nlp slot for '${ref}' cannot be derived from its catalogue row (taskType ${String(row.taskType)}); load it once through the serving path so nlp reports its cache.`,
  };
}

/** TASK-1055 wave 3 — the spec role an stt row loads in, or why no pipeline role loads it. */
export function sttSpecRoleFor(row: LoadSpecRow & { taskType?: unknown }): { role: AsrSpecModelRole } | { refusal: string } {
  const role = STT_ROLE_BY_TASK_TYPE[String(row.taskType)];
  if (role) return { role };
  return {
    refusal: `'${row.slug ?? row.sourceUri}' is a ${String(row.taskType)} model, and no speech-to-text pipeline role (${[...new Set(Object.values(STT_ROLE_BY_TASK_TYPE))].join(', ')}) loads that kind; stt cannot hold it.`,
  };
}

/**
 * TASK-1055 — why a catalogue model cannot be loaded from the console, when the ROW alone says so
 * (`null` = nothing static stands in the way; the load may still be refused at run time, e.g. a
 * suggester with no `nlp.ner` election). The same words the builder throws. Wave 3: an stt stage row
 * (VAD, denoise, diarization, embedding) loads on its own, so only a kind no pipeline role takes is refused.
 * FU-3: a measured-MISSING row is refused first, on any service (`availabilityBlockedReason`).
 */
export function loadBlockedReasonFor(service: string, row: LoadSpecRow & AvailabilityFacts & { taskType?: unknown }): string | null {
  const unpublished = availabilityBlockedReason(row);
  if (unpublished) return unpublished;
  if (service === 'nlp') {
    const slot = staticNlpSlot(row);
    // A row that does not carry `taskType` at all (a partial projection) has not said its slot is underivable.
    if ('underivable' in slot && row.taskType === undefined) return null;
    return 'refusal' in slot ? slot.refusal : null;
  }
  if (service === 'stt' && row.taskType !== undefined && row.taskType !== null) {
    const role = sttSpecRoleFor(row);
    return 'refusal' in role ? role.refusal : null;
  }
  return null;
}
