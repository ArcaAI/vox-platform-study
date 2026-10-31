/**
 * TASK-933 — the consultation REALTIME lifecycle: opening a consultation,
 * driving its recording, and reading the four live planes it publishes.
 *
 * Everything here is served by
 * `apps/api/src/modules/consultation/consultation.controller.ts`. The types are
 * hand-mirrored from the gateway DTOs (`OpenConsultationRequest`,
 * `ConsultationResponse`, `recording.dto.ts`, `live-summary.dto.ts`,
 * `realtime/dto/section-patch.dto.ts`) rather than generated, exactly like the
 * rest of `src/types/**` — the generated surface in this package is
 * `resources/admin/**` and nothing else.
 *
 * ## The one shape a caller must get right
 *
 * `GET :id/live-summary/stream` is a MULTIPLEXED channel. Three payload kinds
 * ride it, and they are told apart by the `event` field IN THE JSON. The
 * legacy whole-document snapshot carries no `event` at all, which is why its
 * absence is the discriminator for that arm.
 *
 * The gateway ALSO names the SSE frame after that field (since TASK-932 L-2):
 * a `section.patch` arrives as `event: section.patch` and a `presummary` as
 * `event: presummary`, while the snapshot and its terminal `closed: true` stay
 * on the default `message` frame. That is a convenience for an `EventSource`
 * consumer (`addEventListener('section.patch', …)`); the JSON `event` field is
 * the discriminator this SDK dispatches on, because it reads the same on a
 * gateway that predates the frame names.
 */

import type { GoverningRunSummary } from '@arcaai/types';
import type { ConsultationStatus } from './consultation';
import type { LanguageModeId } from './language';

// -----------------------------------------------------------------------------
// open
// -----------------------------------------------------------------------------

/**
 * Body of `POST /api/v1/consultations/open` — the get-or-create entry point.
 * Mirrors `OpenConsultationRequest`
 * (`packages/applications/src/services/consultation/consultation/dto/open-consultation.request.ts`).
 *
 * The gateway validates this body with `whitelist + forbidNonWhitelisted`, so
 * an undeclared field rejects the whole open with a 400 rather than being
 * ignored. This interface is closed on purpose.
 *
 * Generic on `TContext` so a caller who ran `vox-codegen --tenant` can pass the
 * generated `OpenConsultationContext` type and have `context` checked at the call site instead
 * of accepting an arbitrary `Record<string, unknown>`. Defaults to `Record<string, unknown>`,
 * so an untyped caller sees no change.
 */
export interface OpenConsultationRequest<TContext extends Record<string, unknown> = Record<string, unknown>> {
  /** The tenant's own patient identifier. Required. */
  patientId: string;
  /**
   * The clinician this consultation belongs to — it lands on
   * `Consultation.doctorId`, and every downstream consumer (DNA writing style,
   * the redaction gate, the doctor's report, prompt tier, audit) reads it from
   * that row rather than from the caller.
   *
   * **Required when this client authenticates as a SERVICE ACCOUNT, and
   * refused when it does not** (TASK-933) — UNLESS the tenant's context schema
   * names a user-identity field and `context` carries it (TASK-950), in which
   * case HOPE resolves (or provisions) the clinician from that value instead
   * and this field may be omitted. A machine has no clinician identity of its
   * own, so it must supply one or the other; a human caller already IS the
   * clinician, and naming a different one would be an impersonation the
   * gateway answers with a 400. A user the tenant does not have — or one that
   * may not own a consultation — is a 404, not a 403: HOPE's cross-tenant
   * posture applies to the id space here as everywhere else.
   *
   * When BOTH this field and the schema's identity value are sent, they MUST
   * agree — a mismatch is a 400 `CLINICIAN_MISMATCH`. A service-account
   * caller that sends neither gets 400 `CLINICIAN_REQUIRED`.
   */
  clinicianUserId?: string;
  /** `YYYY-MM-DD`. Defaults to today server-side. */
  appointmentDate?: string;
  /**
   * The department the visit belongs to. This is what SELECTS the governing
   * workflow (`WorkflowAssignment` resolves DEPARTMENT → TENANT), the
   * department SOAP shape, the department-scoped context schema, the document
   * template and the writing style (TASK-1102).
   *
   * **Omitted**, the clinician's DEFAULT department is used (their primary
   * membership); a clinician with no membership runs at tenant tier. The
   * effective department is fixed at open. It must be one of the clinician's
   * departments: 400 `DEPARTMENT_NOT_ASSIGNED` otherwise, and 400
   * `DEPARTMENT_REQUIRED` when the clinician has memberships but no default. A
   * `workflowDefinitionSlug` outside the department's and the tenant's set is
   * 400 `WORKFLOW_NOT_IN_DEPARTMENT`. List the set with
   * {@link ConsultationsResource.listWorkflows}.
   */
  departmentId?: string;
  /**
   * Explicit document template for this consultation, kept for every later write (sticky). `null`
   * clears an earlier choice; omit to leave it. Must be in `hope.documentTemplates.listSelectable()`
   * (400 `TEMPLATE_NOT_SELECTABLE`, checked before the consultation is created); 409
   * `CONSULTATION_APPROVED` when `open` returns an approved consultation.
   */
  documentTemplateSlug?: string | null;
  /**
   * The PRIOR consultation, when this visit is a revisit or a referral. An
   * explicit parent always wins.
   *
   * **Visit type and encounter identity travel as schema-marked context
   * fields, not as request fields** (TASK-1020). The tenant's context schema
   * marks which field carries the encounter/event id (`externalRef`, e.g.
   * `context.encounter.event_id` for ArcaAI) and which carries the visit type;
   * HOPE reads them out of {@link context} at open. Read the outcome off the
   * response: {@link ConsultationOpenResponse.visitType},
   * {@link ConsultationOpenResponse.externalRef} and
   * {@link ConsultationOpenResponse.parentConsultationId}.
   *
   * The open key follows from that:
   * - **With an `externalRef`**, the same ref returns the same encounter and a
   *   NEW ref creates a new consultation — so a patient seen again the same
   *   day is a second consultation, chained to the first. The same ref bound
   *   to a different patient is a 409 `EXTERNAL_REF_CONFLICT`.
   * - **A `revisit` open that names no parent** gets a server-derived one: the
   *   same patient's latest consultation on the same tenant-local day.
   * - **Without an `externalRef`** the legacy key `(patientId, clinician,
   *   appointmentDate)` applies, and a terminal match (`SIGNED`,
   *   `CLOSED_COMPLETE`) is returned as-is with `recordable: false` rather than
   *   spawning a visit. To start a follow-up there, send a new `externalRef`
   *   (or an explicit parent).
   * - The parent must belong to the same patient: 400 `PARENT_PATIENT_MISMATCH`.
   */
  parentConsultationId?: string;
  /**
   * BUG-069 — several previous visits of the same patient for a revisit (at most 5,
   * `parentConsultationId` included). The NEWEST becomes the parent (and is the one closed when it
   * is still open); the others are carried as context for the pre-summary. Each must be in the
   * caller's tenant (404) and of the same patient (400 `PARENT_PATIENT_MISMATCH`); more than 5 is
   * 400 `PREVIOUS_VISITS_TOO_MANY`.
   */
  previousConsultationIds?: string[];
  /**
   * An explicit workflow override, authorized against the tenant's own
   * published `consultation`-palette definitions.
   *
   * **Prefer omitting it.** The department assignment cascade is the intended
   * selector; an override that names a slug this tenant cannot see is a 404
   * and one it may not use to govern a consultation is a 403.
   */
  workflowDefinitionSlug?: string;
  /**
   * The consultation's SOURCE language — what is spoken — as a BCP-47 tag
   * (`en`, `ml`, `en-IN`) or an STT code-switch mode such as `ml-en`
   * ("Malayalam-led, English mixed"), which is accepted.
   *
   * It does NOT choose the language the note is written in (HOPE TASK-1001,
   * owner decision 2026-09-23). The pre-summary, live summary and final
   * summary are written in the tenant's configured output language, or in the
   * platform default (`consultation.summary.outputLanguage`, English) when the
   * tenant has none — never in the language declared here.
   */
  language?: string;
  /**
   * The same SOURCE language as {@link language}, as a catalog mode id (e.g. `'ml-en'`) rather
   * than a BCP-47 tag. TASK-1004: preferred over {@link language} — when both are sent this one
   * wins; the gateway normalizes either into the same stored mode. Every live/batch entry point
   * this consultation's recordings reach (`hope.stt.createStreamSession`, `hope.agents.transcribe`)
   * inherits this value when it declares no mode of its own. Change it after open with
   * {@link ConsultationsResource.updateLanguage}.
   */
  languageMode?: LanguageModeId;
  /**
   * The consultation-context payload for this open, `{ [kindKey]: payload }`
   * — the same shape as the agent-invocation `context` (TASK-950). It is
   * validated per kind against the DEPARTMENT-effective schema (what
   * {@link TenantsResource.contextSchema} advertises and `vox-codegen --tenant`
   * types); a violation is a 400 `CONTEXT_SCHEMA_VIOLATION` carrying
   * `problems[]`.
   *
   * When the effective schema declares a `userIdentity` field on a kind and
   * this payload carries it, a SERVICE-ACCOUNT caller gets the clinician
   * resolved from that value instead of (or in agreement with)
   * `clinicianUserId` — see that field's doc for the agreement rule. Value
   * problems surface as 400 `USER_IDENTITY_INVALID`, an unresolved
   * department as 400 `USER_IDENTITY_DEPARTMENT_UNRESOLVED`, no match with
   * auto-provisioning disabled for the tenant as 404 `USER_IDENTITY_UNKNOWN`,
   * a match on a user who may not act as clinician as 404
   * `USER_IDENTITY_NOT_USABLE`, more than one match as 409
   * `USER_IDENTITY_AMBIGUOUS`, and a full seat quota as a 409 with the quota
   * error shape. For a JWT or API-key caller the field is validated as
   * ordinary content and otherwise ignored — that caller already IS the
   * clinician.
   *
   * Since TASK-951, a schema may mark up to four MORE roles beside
   * `userIdentity`, each on at most one `STRUCTURED`, `cardinality: 'ONE'`
   * kind's property (`ContextKindDeclaration`), and HOPE MAPS every one of
   * them at `open()` — never merely validates them:
   *
   * - `department: { field, by: 'code' | 'name' }` — resolves the submitted
   *   value against the tenant's own departments (by the unique `code`, or
   *   by `name`, case-insensitively) and SELECTS the consultation's
   *   `departmentId`, exactly as if it had been sent directly. An unknown
   *   value is 404 `DEPARTMENT_UNKNOWN`; more than one `name` match is 400
   *   `DEPARTMENT_AMBIGUOUS`; disagreement with an explicit `departmentId`
   *   on this same request is 400 `DEPARTMENT_MISMATCH`.
   * - `visitType: { field }` — the submitted value (matched through the
   *   platform's visit-type catalogue, aliases included) is recorded on the
   *   consultation and wins over the `parentConsultationId`-derived signal
   *   at every downstream read site. An unmatched value is 400
   *   `VISIT_TYPE_INVALID`.
   * - `externalRef: { field }` — persisted on the consultation's metadata.
   *   NOT part of the get-or-create idempotency key, so it never changes
   *   which row `open()` returns.
   * - `materializeAs: 'CASE_NOTE'` on a kind — every array entry of that
   *   kind's payload is ALSO written as one `CASE_NOTE` context item,
   *   beyond the ordinary PRE context item the kind already becomes, so the
   *   warm-start pre-summary sees client-supplied prior notes without a
   *   separate write.
   *
   * Every validated kind in this payload — marked or not — is persisted as
   * a PRE context item, and the whole payload is threaded into the
   * governing workflow's trigger context (`trigger.context.<kindKey>.*`).
   */
  context?: TContext;
  metadata?: Record<string, unknown>;
}

/**
 * Response of `POST /api/v1/consultations/open`. Mirrors `ConsultationResponse`.
 *
 * A PARTIAL VIEW in the same spirit as {@link ConsultationGetResponse}: the
 * server DTO additionally carries the `doctor`/`department` expansions and
 * `contextItems`, which this SDK has no reason to model.
 */
export interface ConsultationOpenResponse {
  id: string;
  patientId: string;
  /** The acting clinician — the `clinicianUserId` that was named, for a service-account caller. */
  doctorId: string;
  departmentId?: string;
  /** `YYYY-MM-DD`. */
  appointmentDate: string;
  /** The parent visit — the explicit one, or the server-derived same-day predecessor. Absent (or `null`) for a first visit. */
  parentConsultationId?: string | null;
  /** Lifecycle status — the `ConsultationStatus` column. Read {@link recordable} before recording. */
  status: ConsultationStatus;
  /** `'revisit'` when the visit has a parent, else `'new-visit'`. Selects the governing graph's branch. */
  visitType: 'new-visit' | 'revisit';
  /** The encounter/event id that keyed this open (the schema's `externalRef`-marked field); `null` when none was supplied. */
  externalRef: string | null;
  /**
   * Whether `recording.start` can succeed on this consultation.
   *
   * `false` for a consultation that is already signed or closed (`SIGNED`, `CLOSED_COMPLETE`,
   * `CLOSED_INCOMPLETE`, `TIMED_OUT`, `REOPENED`, `CLOSED`) — `recording.start` there is a 409
   * `CONSULTATION_NOT_RECORDABLE`, so do not call it. Show the existing note, or start a return
   * visit by opening again with a NEW `externalRef` (or an explicit `parentConsultationId`).
   */
  recordable: boolean;
  /** As DECLARED at open; absent = undeclared. */
  language?: string;
  metadata?: Record<string, unknown>;
  /** Row `_version` (OCC counter), mirrored onto the response `ETag`. */
  version?: number;
  createdAt: string;
  updatedAt: string;
  /**
   * The consultation's governing workflow run, derived from the persisted
   * `metadata.governingEngine` marker — never a live call to the harness. `null` when the
   * consultation is ungoverned (no workflow dispatched, or dispatch could not resolve one).
   * Read this instead of `metadata.governingEngine` directly: the raw marker's shape is an
   * implementation detail this field is the stable view of.
   */
  governingRun: GoverningRunSummary | null;
  /**
   * `true` when this call CREATED the consultation, `false` when it returned
   * an existing one for the same visit (same `externalRef`, or — without one —
   * the same `(patientId, doctorId, appointmentDate)`). Open is get-or-create,
   * so this is how to tell; {@link recordable} says whether you may record.
   */
  isNew?: boolean;
}

// -----------------------------------------------------------------------------
// close (TASK-972 Lane 5)
// -----------------------------------------------------------------------------

/**
 * Body of `POST /api/v1/consultations/:id/close` — the bookend to
 * {@link OpenConsultationRequest}. OCC — requires `If-Match`; see
 * `CloseConsultationOptions.ifMatch` on `ConsultationsResource.close`.
 *
 * Legal only from `SIGNED` or `TIMED_OUT` (409 otherwise — `PENDING_REVIEW`
 * has no direct edge to a closed state, so `summaries.approve()` must
 * succeed first). Reachable by BOTH machine credential classes.
 */
export interface CloseConsultationRequest {
  /**
   * Same rule as {@link OpenConsultationRequest.clinicianUserId} /
   * `ApproveSummaryRequest.clinicianUserId`: REQUIRED for a service-account
   * caller (400 otherwise), refused for a non-admin human caller (400), a
   * clinician outside the tenant is a 404. Named here only so the finishing
   * call of a machine-driven consultation carries the same identity as the
   * `open()`/`approve()` calls that preceded it — closing itself performs no
   * further attribution.
   */
  clinicianUserId?: string;
}

// -----------------------------------------------------------------------------
// language (TASK-1004)
// -----------------------------------------------------------------------------

/**
 * Body of `PATCH /api/v1/consultations/:id` — the only field this route accepts today. OCC —
 * requires `If-Match`; see {@link ConsultationsResource.updateLanguage}.
 */
export interface UpdateConsultationLanguageRequest {
  languageMode: LanguageModeId;
}

// -----------------------------------------------------------------------------
// recording
// -----------------------------------------------------------------------------

/** Body of `POST /api/v1/consultations/:id/recording/start`. */
export interface StartRecordingRequest {
  /**
   * The STT streaming session id from
   * {@link SttResource.createStreamSession}. Supplying it is what lets the live
   * documentation layer subscribe to `stt:result:{sessionId}` directly; omit it
   * and the service falls back to a debounced re-read of accumulated
   * transcript content, which is slower and coarser.
   */
  sessionId?: string;
}

/**
 * One transcript correction the CLINICIAN accepted during the session, carried
 * on stop so the endpoint stage can promote it over the raw transcript.
 * Mirrors `AcceptedCorrectionProposal`.
 */
export interface AcceptedCorrectionProposal {
  proposalId: string;
  /** Offset into the RAW TRANSCRIPT, not the note. */
  start: number;
  /** Exclusive. */
  end: number;
  /** The exact text the span is claimed to cover — re-verified server-side. */
  original: string;
  proposed: string;
  category?: string;
  confidence?: number;
  /** Only `'ACCEPTED'` is promotable; a proposal still `PROPOSED` stays advisory. */
  status: string;
}

/** Body of `POST /api/v1/consultations/:id/recording/stop`. */
export interface StopRecordingRequest {
  /** Persist the last running-summary snapshot as a `PRE_SUMMARY` context item before teardown. */
  persistSnapshot?: boolean;
  /** At most 200 entries server-side. Omit (do not send `[]`) when the clinician accepted nothing. */
  acceptedProposals?: AcceptedCorrectionProposal[];
}

/** Response of both recording routes. Mirrors `RecordingStateResponse`. */
export interface RecordingStateResponse {
  consultationId: string;
  /** Lifecycle status AFTER the transition (`RECORDING` on start; `DRAINING` on stop, while the tail is drained and the note is produced). */
  status: string;
  recording: boolean;
  /** Echoed from the request. */
  sessionId?: string;
  /** Gateway-relative SSE path for the live summary. */
  sseUrl: string;
  updatedAt: string;
}

// -----------------------------------------------------------------------------
// live-summary channel — three payload kinds, one stream
// -----------------------------------------------------------------------------

/** One medical entity, offset-addressed into `runningSummary`. */
export interface LiveSummaryEntity {
  text: string;
  /** Entity class (`MEDICATION`, `CONDITION`, …) or — on `findings` — the tenant instruction's own label. */
  type: string;
  confidence?: number;
  icd10?: string;
  /** Character offset into `runningSummary` — the NOTE address, which is what the highlight overlay paints. */
  start?: number;
  end?: number;
  /**
   * The TRANSCRIPT address, which `start`/`end` are not.
   *
   * NER runs over the transcript and the server then RE-LOCATES every entity inside the rendered
   * note, overwriting `start`/`end`. These three fields survive that pass so a client can answer
   * "where was this said?" without matching the entity text against the transcript itself and
   * hoping the first hit is the right one.
   *
   * They are ONE anchor and travel together: all three present, or all three absent. Absent means
   * the mention could not be tied to a single timed utterance (an untimed segment, or a span
   * crossing an utterance boundary) — the server never guesses one.
   *
   * `transcriptSegmentId` is `utt-<utteranceIndex>`, matching the `utteranceIndex` on the STT
   * transcript frames; the offsets index THAT SEGMENT's own `text`, never the whole transcript.
   */
  transcriptSegmentId?: string;
  transcriptStart?: number;
  transcriptEnd?: number;
}

/**
 * A logical section of the running summary.
 *
 * `documentKey`, `sectionKey` and `revision` are OPTIONAL and additive: they tie this section to
 * the per-section plane ({@link SectionPatchEvent}) and are present only when HOPE tied it to its
 * persisted section row — today on a late-join replay (see {@link LiveSummaryEvent}). They are
 * never guessed, so treat their absence as "unknown", not as a distinct section.
 */
export interface LiveSummarySection {
  title: string;
  content: string;
  /** The same `documentKey` this section's {@link SectionPatchEvent}s carry. Present together with `sectionKey`. */
  documentKey?: string;
  /** The same `sectionKey` this section's {@link SectionPatchEvent}s carry — hold the snapshot's section and its patches under ONE identity. */
  sectionKey?: string;
  /**
   * The persisted revision THIS `content` is, exactly — present only when the two are
   * byte-identical. Seed your per-section revision map from it and discard any patch whose
   * `revision` is not greater. When it is absent (the snapshot and the row disagree), the
   * `section.patch` replayed right after the snapshot carries the authoritative state: apply it.
   */
  revision?: number;
}

/** Structured vitals, accumulated field-wise across flushes. Never fabricated. */
export interface LiveSummaryVitals {
  systolic?: number;
  diastolic?: number;
  heartRate?: number;
  spo2?: number;
  temperatureC?: number;
  weightKg?: number;
}

/** Per-segment groundedness verdict. `unverified` is never presented as verified. */
export interface LiveSummaryGroundednessSegment {
  text: string;
  verdict: 'grounded' | 'ungrounded' | 'unverified';
  score?: number;
  start?: number;
  end?: number;
}

/** Output-side groundedness rollup (`ungrounded` > `unverified` > `grounded`). */
export interface LiveSummaryGroundedness {
  verdict: 'grounded' | 'ungrounded' | 'unverified';
  segments?: LiveSummaryGroundednessSegment[];
  flaggedSpans?: { start: number; end: number }[];
  checkedAt: string;
}

/**
 * The whole-document snapshot — the LEGACY payload of the live-summary channel,
 * and the one that carries no `event` discriminator.
 *
 * ## What a (re)connect is replayed, in order
 *
 * A subscriber that joins mid-consultation — including every reconnect — is first
 * replayed what it missed, before any live event:
 *
 * 1. this snapshot, its `sections` stamped with `documentKey` / `sectionKey` /
 *    `revision` where HOPE could tie them to their persisted rows;
 * 2. one {@link SectionPatchEvent} PER PERSISTED SECTION, at its current revision
 *    with its current annotations (the `duplicate` flag included) — so a
 *    `section.patch` may arrive immediately after a snapshot. It is not a new
 *    write: fold it by the usual rule (discard unless its `revision` is greater
 *    than the one you hold), and it converges you on the persisted note,
 *    including a clinician's confirmed text that no live patch ever carried;
 * 3. the last {@link PreSummaryEvent}.
 *
 * A live patch the replay already delivered (same section, revision not newer) is
 * not sent again. On a FINISHED consultation the terminal snapshot (`closed: true`)
 * is replayed LAST, after the patches, and the stream ends there.
 */
export interface LiveSummaryEvent {
  consultationId: string;
  runningSummary: string;
  sections: LiveSummarySection[];
  entities: LiveSummaryEntity[];
  /** Important findings the TENANT'S own instruction picked out. Absent when no such node runs. */
  findings?: LiveSummaryEntity[];
  lastSegmentId?: string;
  groundedness?: LiveSummaryGroundedness;
  /** Per-flush telemetry (`metadata.stats`, `metadata.agent`) — left open rather than guessed at. */
  metadata?: Record<string, unknown>;
  vitals?: LiveSummaryVitals;
  /** `true` when the last generation FAILED: the content is the last good one, never fabricated. */
  textFailed?: boolean;
  /** Absent = the live-documentation flush loop; `'interpreter'` = a tenant-authored graph. */
  source?: string;
  nodeType?: string;
  ordinal?: number;
  total?: number;
  updatedAt: string;
  /** `true` on the TERMINAL snapshot published when recording stops. */
  closed?: boolean;
}

/**
 * What a {@link SectionPatchEvent} annotation asserts about a span.
 *
 * `duplicate` marks a span of this section that ANOTHER section of the same document already
 * carries; {@link SectionAnnotation.duplicateOf} (its key) and {@link SectionAnnotation.duplicateOfTitle}
 * (its title) name that section. It is a FLAG, never a removal: the same clinical fact legitimately
 * appears in two sections, so the text is left exactly as written. Like `groundedness` and `flagged`
 * it is a claim about the note, so it carries no transcript anchor, and no `type`, `verdict`,
 * `icd10` or `score` either.
 */
export type SectionAnnotationKind = 'entity' | 'groundedness' | 'flagged' | 'finding' | 'duplicate';

/** One annotation, addressed LOCALLY into this section's `content`. */
export interface SectionAnnotation {
  kind: SectionAnnotationKind;
  start: number;
  end: number;
  type?: string;
  verdict?: 'grounded' | 'ungrounded' | 'unverified';
  icd10?: string;
  score?: number;
  /**
   * The transcript anchor for an `entity` / `finding`, mirroring {@link LiveSummaryEntity}'s.
   * `start`/`end` above address this section's rendered content; these address the utterance the
   * annotation was extracted FROM. All three together or none. Never present on `groundedness`,
   * `flagged` or `duplicate`, which are claims about the note and have no transcript span of their own.
   */
  transcriptSegmentId?: string;
  transcriptStart?: number;
  transcriptEnd?: number;
  /**
   * For `duplicate` ONLY: the `sectionKey` of the other section, in the SAME document, that already
   * carries the text `start`/`end` address here. `start`/`end` stay section-LOCAL, as on every other
   * kind: they index THIS section's `content`, never the other section's. Absent on every other kind.
   */
  duplicateOf?: string;
  /**
   * For `duplicate` ONLY: the TITLE of the section {@link SectionAnnotation.duplicateOf} names, as
   * HOPE knows it (the compiled template's title for that key). Present on every `duplicate`. A
   * client may hold that section under a different key, or under a generic identity, and then
   * cannot resolve the key to a heading; this lets it name the section anyway. Prefer it for display
   * and fall back to `duplicateOf`, which stays the identifier.
   */
  duplicateOfTitle?: string;
}

/** Where a section's content came from, anchored to transcript segments. */
export interface SectionProvenance {
  transcriptSegmentId?: string;
  transcriptStart?: number;
  transcriptEnd?: number;
}

/**
 * One section's new state, streamed independently of every other section.
 *
 * **Offsets in `annotations` index THIS section's `content`** — never a
 * concatenated document. And the ordering rule is not advisory: DISCARD a patch
 * whose `revision` is not greater than the one you already hold for this
 * `(documentKey, sectionKey)`. Patches may arrive out of order, and a degrade
 * patch deliberately carries `revision: 0` so it can never displace content.
 */
export interface SectionPatchEvent {
  event: 'section.patch';
  consultationId: string;
  /** The tenant's `DocumentTemplate.slug` — WHICH document. */
  documentKey: string;
  sectionKey: string;
  title: string;
  idx: number;
  revision: number;
  /** `empty` renders as a SKELETON, not an error. `confirmed` is clinician-touched and never overwritten. */
  state: 'empty' | 'provisional' | 'confirmed' | 'locked';
  /**
   * The section body. **Always the whole current state of this section, never a
   * delta** — a patch that replaces content and a patch that appends to it both
   * carry the FULL body here. `annotations` offsets index this string in its
   * entirety.
   */
  content: string;
  /**
   * The part of `content` this patch ADDED, present only when the underlying
   * flush appended rather than replaced. `content` is always the whole body, so
   * a consumer may ignore this field entirely and behave exactly as before; a
   * renderer that wants to mark what just arrived uses it to avoid re-animating
   * text the clinician has already read. Absent on a replace, and absent on a
   * degrade patch.
   */
  appended?: string;
  annotations?: SectionAnnotation[];
  provenance?: SectionProvenance[];
  documentTemplateVersionId?: string | null;
  /**
   * PHI-safe reason code present ONLY on a patch reporting a FAILED generation.
   * It is what lets a reader tell "still generating" from "generation failed" —
   * both render as `state: 'empty'`.
   */
  degradeReason?: string;
  updatedAt: string;
}

/**
 * One PERSISTED section of a clinical document, as `GET :id/documents/sections` returns it.
 *
 * ## Why this is not {@link SectionPatchEvent}
 *
 * They describe the same row and are deliberately different shapes. `SectionPatchEvent` is the SSE
 * wire event and carries `revision`, the monotonic token a streaming client uses to discard an
 * out-of-order patch. This is the REST representation and additionally carries `version` — the
 * row's `_version`, the OPTIMISTIC CONCURRENCY token an edit must echo back as `If-Match`.
 *
 * The two numbers are not interchangeable. `revision` counts accepted writes and is what makes the
 * stream orderable; `version` is the compare-and-set operand the database owns. A flush and a
 * clinician edit both advance both, but only `version` is a precondition.
 */
export interface DocumentSection {
  id: string;
  consultationId: string;
  /** The tenant's `DocumentTemplate.slug` — WHICH document (`soap_note`, `discharge_summary`, …). */
  documentKey: string;
  /** The compiled template section key — WHICH section within that document. */
  sectionKey: string;
  /** Human-readable heading, so a reader needs no template join to render it. */
  title: string;
  /** 0-based render ordinal within the document. */
  idx: number;
  /**
   * `empty` renders as a SKELETON, not an error. `provisional` is model-written and freely
   * replaceable by the next flush. `confirmed` is clinician-touched and never overwritten by a
   * flush. `locked` is finalized at the endpoint and rejects EVERY writer.
   */
  state: 'empty' | 'provisional' | 'confirmed' | 'locked';
  /** Monotonic per-section revision. Orders the SSE stream; NOT the concurrency token — see `version`. */
  revision: number;
  /** The row's `_version`, and the only value valid as this section's `If-Match`. Also the response `ETag`. */
  version: number;
  /** The section body. Offsets in `annotations` index THIS string. */
  content: string;
  annotations?: SectionAnnotation[];
  provenance?: SectionProvenance[];
  /** The IMMUTABLE `DocumentTemplateVersion` this section was compiled from, pinned at write time. */
  documentTemplateVersionId?: string | null;
  confirmedAt?: string | null;
  confirmedBy?: string | null;
  lockedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Where the warm start is. `running` is why the panel needs three states, not two. */
export type PreSummaryStatus = 'running' | 'ready' | 'degraded';

/** The warm-start event, riding the same channel as the snapshot and the patches. */
export interface PreSummaryEvent {
  event: 'presummary';
  consultationId: string;
  status: PreSummaryStatus;
  /** The generated pre-summary (Markdown), present on `ready`. */
  content?: string;
  /** PHI-safe code on `degraded` (e.g. `no_case_notes`) — never clinical text. */
  error?: string;
  agentSlug?: string;
  updatedAt: string;
}

/** Everything that can arrive on `GET :id/live-summary/stream`. */
export type LiveSummaryStreamEvent = LiveSummaryEvent | SectionPatchEvent | PreSummaryEvent;

// -----------------------------------------------------------------------------
// the sibling planes
// -----------------------------------------------------------------------------

/**
 * `GET :id/live-assist/stream` — interpreter suggestions and PROPOSED
 * corrections.
 *
 * **CARRIES PHI**: a correction proposal quotes the original span verbatim.
 * Proposal-first by contract: nothing on this feed has been written to any
 * note. The feed has no terminal event — the client closes it.
 *
 * Both branches ride one snapshot, and a publish REPLACES only the branch it
 * carries, leaving the other standing.
 */
export interface LiveAssistEvent {
  consultationId: string;
  tenantId?: string;
  suggestions?: Record<string, unknown>[];
  corrections?: Record<string, unknown>;
  suggestionsNodeType?: string;
  correctionsNodeType?: string;
  provider?: string;
  model?: string;
  updatedAt: string;
}

/** One stage of the harness draft-generation checklist (no PHI). */
export interface HarnessProgressStage {
  [key: string]: unknown;
}

/**
 * `GET :id/harness-progress/stream` — the FULL accumulated stage list on every
 * event (a snapshot fold, so a late joiner is not behind). No PHI. The terminal
 * event carries `closed: true`.
 */
export interface HarnessProgressEvent {
  consultationId: string;
  tenantId?: string;
  jobId?: string;
  total?: number;
  stages: HarnessProgressStage[];
  updatedAt: string;
  closed: boolean;
}

/**
 * `GET :id/loop/stream` — the agentic loop's feed. APPEND-ONLY, unlike the
 * snapshot planes: each event is self-contained, there is no fold, no late-join
 * replay and no terminal event.
 */
export interface LoopEvent {
  consultationId: string;
  tenantId?: string;
  runId?: string;
  /** e.g. `action.started`, `action.completed`, `specialist.dispatched`. */
  kind: string;
  label?: string;
  /** Ids and labels only — no PHI. */
  data?: Record<string, unknown>;
  publishedAt: string;
}
