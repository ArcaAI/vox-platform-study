import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { SYSTEM_TENANT_ID, type AiDeploymentKind, type AiModelEntity } from '@arcaai/domains';
import { IActiveUserContext } from '../../../interfaces';
import { derivedLocalPath } from '../../ai-model/constants';
import { PlatformTaskModelUnavailableException, platformTaskVerdict } from '../../ai-model/platform-task-gate';
import { IAiRoutingPolicyService } from '../../ai-routing-policy/IAiRoutingPolicyService';
import type { EntityHygieneConfig, LabelRule } from '../live-documentation/realtime/entity-hygiene';

/** The routing-policy task key clinical NER selects through (SUPER_ADMIN-only, SYSTEM-row resolution only). */
export const NLP_NER_TASK_KEY = 'nlp.ner';

/** The `_metadata` key the NER plane's configuration lives under. */
export const CLINICAL_TAXONOMY_METADATA_KEY = 'clinicalTaxonomy';

/** What the two clinical NER callers spread into the `/classify/tokens` body. */
export interface NerModelInjection {
  model_name: string;
  /**
   * TASK-1055 follow-up — `derivedLocalPath(row)`, the SAME derivation the residency
   * load and the agent-invocation path send. `apps/nlp` caches a classifier by
   * `(model_name, model_path)`, so a name-only call that loaded first made a copy an
   * admin load could not recognise. Omitted when the row has no published path.
   */
  model_path?: string;
  /** Present only when the selected row declares one — never an invented default. */
  clinical_taxonomy?: Record<string, unknown>;
}

/**
 * Pull `clinicalTaxonomy` off the registry row's `_metadata`, or `undefined`.
 *
 * Deliberately only a SHAPE check (a JSON object, not an array or a scalar):
 * validating the contents belongs to the executor that applies them, and a
 * gateway that silently dropped a section it did not recognise would make an
 * admin's stored value unreachable without saying so. A non-object is dropped
 * because it cannot be spread into a JSON body at all.
 */
export function readClinicalTaxonomy(metadata: unknown): Record<string, unknown> | undefined {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return undefined;
  const candidate = (metadata as Record<string, unknown>)[CLINICAL_TAXONOMY_METADATA_KEY];
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined;
  return candidate as Record<string, unknown>;
}

/** TASK-1074 — the `_metadata.labelTaxonomy` key whose per-label term lists correct a mislabelled mention. */
export const NER_LABEL_LEXICON_KEY = 'lexicon';

/**
 * TASK-1074 (owner decision a) — the NER label-correction rules declared on the selected model's
 * label taxonomy: `labelTaxonomy.lexicon` is `{ <TARGET_LABEL>: { terms: string[], from?: string[] } }`,
 * read as "a mention whose normalised text is one of `terms`, labelled one of `from` (any label when
 * absent), is a `<TARGET_LABEL>`". A property OF THE CHECKPOINT (which surface forms it mislabels),
 * so it rides on the row like `clinicalTaxonomy`, never in gateway code.
 *
 * Absent, non-object or malformed ⇒ `[]` (no correction), never an invented default; a malformed
 * entry is dropped on its own. Applied by `sanitizeLiveEntities`, never sent to `apps/nlp`.
 */
export function readNerLabelRules(metadata: unknown): LabelRule[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  const taxonomy = (metadata as Record<string, unknown>).labelTaxonomy;
  if (!taxonomy || typeof taxonomy !== 'object' || Array.isArray(taxonomy)) return [];
  const lexicon = (taxonomy as Record<string, unknown>)[NER_LABEL_LEXICON_KEY];
  if (!lexicon || typeof lexicon !== 'object' || Array.isArray(lexicon)) return [];
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
  const rules: LabelRule[] = [];
  for (const [to, entry] of Object.entries(lexicon as Record<string, unknown>)) {
    if (!to.trim() || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const terms = strings((entry as Record<string, unknown>).terms);
    if (terms.length === 0) continue;
    const from = strings((entry as Record<string, unknown>).from);
    rules.push({ terms, ...(from.length > 0 ? { from } : {}), to });
  }
  return rules;
}

/**
 * TASK-1075 — every entity-hygiene setting the selected NER row declares on `_metadata.labelTaxonomy`:
 * the TASK-1074 `lexicon` (→ `labelRules`), `stoplist` (normalised surface forms that are never a
 * finding on their own unless the lexicon labels them), `fillerWords` (words a span may add without
 * becoming more specific), `minChars` (a positive integer: shorter
 * digit-free spans are dropped) and `labelPrecedence` (which label a text keeps when NER gives it
 * several). Config on the row, never a list in code; an absent or malformed value is simply not set.
 * Applied by `sanitizeLiveEntities`, never sent to `apps/nlp`.
 *
 * TASK-1077 — plus `dropLabels` (labels that are no finding unless the span holds a lexicon term),
 * `allergyLabel` + `allergyCues` (+ optional `allergyFrom`: a mention the note states as an allergy
 * takes that label — set only when BOTH a label and cues are present) and `valueContextCues` (a bare
 * ratio is served only with the cue the note names before it, "BP 150/95").
 * TASK-1078 — plus `vitalLabel` + `vitalPrefix` (set only together): a blood pressure is served as
 * `"<vitalPrefix> N/M"` under that label.
 */
export function readNerEntityHygiene(metadata: unknown): EntityHygieneConfig & { labelRules: LabelRule[] } {
  const labelRules = readNerLabelRules(metadata);
  const taxonomy =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>).labelTaxonomy : undefined;
  if (!taxonomy || typeof taxonomy !== 'object' || Array.isArray(taxonomy)) return { labelRules };
  const t = taxonomy as Record<string, unknown>;
  const strings = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : undefined;
  const stoplist = strings(t.stoplist);
  const fillerWords = strings(t.fillerWords);
  const labelPrecedence = strings(t.labelPrecedence);
  const minChars = typeof t.minChars === 'number' && Number.isInteger(t.minChars) && t.minChars > 0 ? t.minChars : undefined;
  const dropLabels = strings(t.dropLabels);
  const allergyLabel = typeof t.allergyLabel === 'string' && t.allergyLabel.trim().length > 0 ? t.allergyLabel.trim() : undefined;
  const allergyCues = strings(t.allergyCues);
  const allergyFrom = strings(t.allergyFrom);
  const valueContextCues = strings(t.valueContextCues);
  const vitalLabel = typeof t.vitalLabel === 'string' && t.vitalLabel.trim().length > 0 ? t.vitalLabel.trim() : undefined;
  const vitalPrefix = typeof t.vitalPrefix === 'string' && t.vitalPrefix.trim().length > 0 ? t.vitalPrefix.trim() : undefined;
  const allergy =
    allergyLabel && allergyCues && allergyCues.length > 0
      ? { allergyLabel, allergyCues, ...(allergyFrom && allergyFrom.length > 0 ? { allergyFrom } : {}) }
      : {};
  return {
    labelRules,
    ...(stoplist && stoplist.length > 0 ? { stoplist } : {}),
    ...(fillerWords && fillerWords.length > 0 ? { fillerWords } : {}),
    ...(minChars !== undefined ? { minChars } : {}),
    ...(labelPrecedence && labelPrecedence.length > 0 ? { labelPrecedence } : {}),
    ...(dropLabels && dropLabels.length > 0 ? { dropLabels } : {}),
    ...allergy,
    ...(valueContextCues && valueContextCues.length > 0 ? { valueContextCues } : {}),
    ...(vitalLabel && vitalPrefix ? { vitalLabel, vitalPrefix } : {}),
  };
}

/** TASK-1074 — one `nlp.ner` read: the wire injection plus the selected row's label-correction rules. */
export interface NerModelSelection {
  injection: NerModelInjection;
  labelRules: LabelRule[];
  /** TASK-1075 — the row's full entity-hygiene config ({@link readNerEntityHygiene}); `labelRules` is its lexicon part. */
  hygiene: EntityHygieneConfig;
  /**
   * TASK-1188 — `AiModel.deploymentKind` of the SAME selected row, for the `ner.extract` usage row's
   * `deployment` (the `/text-analyses` routes already stamp it, J6). `null` = the row states none;
   * the usage builder then keeps `SELF_HOSTED`, the platform's in-process weights.
   */
  deploymentKind: AiDeploymentKind | null;
}

/** {@link resolveNerModelInjection} plus {@link readNerLabelRules} of the SAME selected row. Same fail-closed posture. */
export async function resolveNerModelSelection(
  routingPolicies: IAiRoutingPolicyService | undefined,
  cls: ClsService<IActiveUserContext> | undefined,
  logger: Logger,
): Promise<NerModelSelection> {
  const model = await resolveSystemTaskModel(routingPolicies, cls, logger, NLP_NER_TASK_KEY);
  const hygiene = readNerEntityHygiene(model.metaData);
  return { injection: nerInjectionOf(model), labelRules: hygiene.labelRules, hygiene, deploymentKind: model.deploymentKind ?? null };
}

function nerInjectionOf(model: AiModelEntity): NerModelInjection {
  const clinicalTaxonomy = readClinicalTaxonomy(model.metaData);
  const modelPath = derivedLocalPath(model);
  return {
    model_name: model.sourceUri,
    ...(modelPath ? { model_path: modelPath } : {}),
    ...(clinicalTaxonomy ? { clinical_taxonomy: clinicalTaxonomy } : {}),
  };
}

/**
 * Resolve the effective `nlp.ner` model for injection into a clinical
 * `/api/v1/classify/tokens` call — the SAME resolution `AiInferenceController`
 * (`apps/api/src/modules/ai-inference/ai-inference.controller.ts`) applies to
 * the Agent-Playground NER tab. Without this, a super admin re-pointing
 * `nlp.ner` only changes the playground; every clinical NER caller keeps
 * silently using the NLP service's env default. Shared by the two clinical
 * callers: `summary.service.ts` (synchronous extract-entities) and
 * `live-tool-registry.ts`'s `NlpExtractionTool` (the live plane's NER tool).
 *
 * FAIL-CLOSED, matching `AiInferenceController.resolveDefaultModelSelection`
 * and model SELECTION platform-wide: an unresolved key (service not wired, no
 * CLS scope, resolver error, no ENABLED model) throws
 * `ServiceUnavailableException` NAMING the key. This branch used to fail-OPEN
 * — return `{}` and let the NLP service apply its own env default — but that
 * fallback no longer exists: `POST /api/v1/classify/tokens` now REQUIRES
 * `model_name` and answers 503 without it
 * (`apps/nlp/src/nlp/api/v1/rest/classify.py`), and the env-owned model id was
 * removed. Fail-open therefore produced the SAME failure one hop later,
 * attributed to the NLP service instead of to the unresolved key.
 *
 * SYSTEM-PIN — `nlp.*` is SUPER_ADMIN_ONLY (system-row-only resolution;
 * `isSuperAdminOnlyTaskKey('nlp.ner')` in `ai-routing-policy/constants.ts`, made
 * explicit here as `resolveDefault(…, { systemOnly: true })`), but
 * the three callers run in worker/event/in-request contexts whose ambient CLS
 * tenant is the CALLING tenant — or, in a service-token/event context, no
 * tenant at all. Reading a SYSTEM-only key must not depend on what that
 * ambient tenant happens to be. Pin the read to a NESTED CLS scope with
 * `tenantId=SYSTEM_TENANT_ID` for the duration of this call only — mirrors
 * `EffectiveConfigController`'s out-of-band CLS re-establishment (F-026). The
 * caller's own CLS scope (real tenant, real user) is restored the moment this
 * resolver returns: nestjs-cls's default `ifNested: 'inherit'` starts the
 * nested store from a COPY of the currently active one, so overwriting
 * `tenantId` inside the copy never touches the outer store the caller resumes
 * with, and Node's `AsyncLocalStorage` restores the outer store automatically
 * once the nested `run()` callback settles. An ABSENT `cls` is therefore a
 * refusal like any other: without a scope to pin, the SYSTEM read cannot be
 * established at all, and reading under the ambient tenant would be the very
 * cross-tenant leak the pin exists to prevent.
 *
 * CLINICAL TAXONOMY — the same read also carries the NER
 * plane's configuration. `apps/nlp` used to hold an ontology vocabulary, vitals
 * plausibility bands, a ConText/NegEx trigger lexicon and its NER contract
 * (`TOKEN_CLASSIFIER_*` / `NLP_LINKER_*`) as Python literals and env fields;
 * rule 00 names a threshold, taxonomy or label set as neither. They now live on
 * `AiModel._metadata.clinicalTaxonomy` of the SELECTED row — beside
 * `labelTaxonomy`, which the guardrail plane already treats the same way — and
 * this resolver forwards the blob VERBATIM as `clinical_taxonomy`.
 *
 * Verbatim matters: normalising or merging here would make the effective
 * configuration a function of gateway code rather than of what the admin
 * stored, which is the "half-wired config that reads as done" this ticket
 * exists to remove. The executor validates the shape and declares its own fail
 * posture (`nlp/schemas/clinical_taxonomy.py`): an absent section DISABLES the
 * pass it governs, never substitutes a literal. So an unconfigured row omits the
 * field entirely — it never ships an invented default — while model SELECTION
 * stays fail-closed below.
 *
 * It rides on the SELECTION rather than on a settings-registry key because it
 * is a property OF THE CHECKPOINT (which labels it emits meaning "nothing", how
 * its subword pieces aggregate, which surface forms its NER produces); a knob
 * keyed by service name would drift from the model the moment an admin
 * re-points `nlp.ner`.
 *
 * @throws ServiceUnavailableException when `nlp.ner` cannot be resolved to an
 * ENABLED model.
 */
export async function resolveNerModelInjection(
  routingPolicies: IAiRoutingPolicyService | undefined,
  cls: ClsService<IActiveUserContext> | undefined,
  logger: Logger,
): Promise<NerModelInjection> {
  return nerInjectionOf(await resolveSystemTaskModel(routingPolicies, cls, logger, NLP_NER_TASK_KEY));
}

/**
 * The catalogue model the SYSTEM election for a platform-only task key names —
 * the SYSTEM-pinned, fail-closed read behind {@link resolveNerModelInjection},
 * shared with the harness worker's internal model resolve so both planes select
 * the same model the same way.
 *
 * Only for SUPER_ADMIN-only keys (`isSuperAdminOnlyTaskKey`): the read is
 * `systemOnly`, so a tenant row is never consulted.
 *
 * TASK-1188 C-5 — the elected model then passes the PLATFORM-TASK gate
 * (`routingPolicies.openPlatformTaskGate`): a model on an engine that is not
 * registered, retired or degraded is refused with the same 503, its body naming
 * the reason as the code (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`). One
 * election, no fallback tier: the task fails closed rather than running on a
 * model the registry says is not serving. A cloud or in-process model is not an
 * engine and is admitted.
 *
 * @throws ServiceUnavailableException naming `taskKey` when it cannot be
 * resolved to an ENABLED model with a `sourceUri`, or its engine is not serving.
 */
export async function resolveSystemTaskModel(
  routingPolicies: IAiRoutingPolicyService | undefined,
  cls: ClsService<IActiveUserContext> | undefined,
  logger: Logger,
  taskKey: string,
): Promise<AiModelEntity> {
  if (!routingPolicies) {
    throw new ServiceUnavailableException(`SYSTEM routing election for '${taskKey}' is unavailable (AiRoutingPolicyService not wired).`);
  }
  if (!cls) {
    throw new ServiceUnavailableException(`SYSTEM routing election for '${taskKey}' is unavailable (no CLS scope to pin the SYSTEM-only read to).`);
  }
  try {
    const resolved = await cls.run(async () => {
      cls.set('tenantId', SYSTEM_TENANT_ID);
      return routingPolicies.resolveDefault(SYSTEM_TENANT_ID, taskKey, { systemOnly: true });
    });
    const model = resolved.model;
    if (!model?.sourceUri) {
      throw new ServiceUnavailableException(`SYSTEM routing election for '${taskKey}' is missing or names no ENABLED model. Run db:seed.`);
    }
    // TASK-1188 Phase 2 follow-up — a routing service that cannot open the gate fails closed (503
    // `ELIGIBILITY_GATE_UNAVAILABLE`, a ServiceUnavailableException, rethrown below as is).
    const verdict = await platformTaskVerdict(routingPolicies, model);
    if (!verdict.available) {
      logger.warn({
        message: `Routing election '${taskKey}' refused by the platform-task gate (fail-closed)`,
        modelSlug: model.slug,
        reason: verdict.reason,
      });
      throw new PlatformTaskModelUnavailableException(verdict.reason, model.slug, taskKey);
    }
    return model;
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    logger.warn({
      message: `Routing election '${taskKey}' resolution failed (fail-closed)`,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new ServiceUnavailableException(`SYSTEM routing election for '${taskKey}' could not be resolved.`);
  }
}
