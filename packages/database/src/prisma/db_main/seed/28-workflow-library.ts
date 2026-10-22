/**
 * TASK-930 §8.4 — the workflow library, in the `core` vocabulary.
 *
 * Two workflows, each seeded for Global (the authoring playground) AND SYSTEM (the promoted copy,
 * `sourceTemplateSlug` = its own slug — the same provenance `WorkflowDefinitionService.cloneFromSystem`
 * stamps), both PUBLISHED and active, palette `core`, `kinds: ['consultation', 'api']`:
 *
 *   general-medicine-consultation     ① trigger → ② realtime-transcription (realtime, perTurn) →
 *                                     [or ②' the caller's `transcript` kind via `n_transcript`, TASK-1006] →
 *                                     ③ medical-ner (realtime, perTurn) → ④ general-medicine-summarization
 *                                     (realtime, perTurn) → ⑤ casenote-finalization (durable, onEnd) →
 *                                     ⑥ humanReview clinical_finalization → ⑦ output {case_note, redactions}
 *   platform-default-summarization    trigger [api] → general-medicine-summarization (durable, once) → output
 *
 * The consultation graph is a BUILDER shared with phase 29: ArcaAI replaces ④ with a
 * `core.condition` on `{{trigger.context.visit_type}}` fanning out to its two department agents.
 *
 * ## Provenance — read before editing any blob
 *
 * `graph` is AUTHORED (here). `graphChecksum`, `compiledConfig`, `registryChecksum` and
 * `validationReport` are ENGINE OUTPUT — the literal result of `@arcaai/workflow-contract`'s real
 * `validate()` / `compile()` / `registryChecksum()` / `publishFindings()`, written by
 * `scripts/regen-workflow-seeds.ts` (`pnpm --filter @arcaai/database seed:regen:workflows`) into
 * `28-workflow-library.generated.ts` and committed verbatim; `task-930-workflow-seeds.test.ts`
 * re-runs the engine and compares, so none of them can drift or be invented.
 *
 * The graphs differ per tenant in ONE value: `core.trigger.contextSchema.contextSchemaId`, a ROW
 * REFERENCE to that tenant's own `consultation_note_context` (schemas are CONTENT, cloned per
 * tenant — never shared from SYSTEM). The compiler freezes the resolved payload schema on the
 * trigger, so the interpreter validates without a database read.
 *
 * TASK-982 — the trigger names the schema by id with NO `versionNumber`, which is the
 * FOLLOW-LATEST binding (`authoredTriggerFollowsLatest`'s rule, mirrored server-side by
 * `WorkflowDefinitionService`): the platform's own reference workflows must keep working
 * automatically when a tenant evolves its `consultation_note_context` schema, rather than
 * silently freezing on whatever version happened to be pinned the day this seed last ran. A
 * PINNED trigger would instead carry an explicit `versionNumber` and never move.
 *
 * `WorkflowAssignment` (TENANT scope, palette `core`) in both tenants → `general-medicine-consultation`,
 * with its WORM `WorkflowAssignmentChange` row. The retired substrate-exclusivity gate that used
 * to withhold the ArcaAI assignment guarded a legacy dual-writer path (`consultation.persistDraft`)
 * that TASK-893 deletes with the vocabulary; a `core` graph has one writer.
 */
import type { CorePrismaClient } from '../../../client';
import { SEED_TENANT_ID, SEED_WORKFLOW_DEFINITION_IDS, SYSTEM_TENANT_ID, SYSTEM_USER_ID } from './00-constants';
import {
  CONSULTATION_TRANSCRIPT_KIND_KEY,
  NOTE_CONTEXT_SCHEMA_SLUG,
  noteContextSchemaIdFor,
  noteContextSchemaVersionIdFor,
} from './07e-consultation-note-context-schema';
import { PRE_SUMMARY_AGENT_SLUG } from './25-agents';
import { REGISTRY_CHECKSUM, WORKFLOW_LIBRARY_GENERATED, type GeneratedWorkflowBlob } from './28-workflow-library.generated';

/** Pinned so every derived blob is reproducible; a wall-clock value would make them un-diffable. */
export const COMPILED_AT = '2026-09-08T00:00:00.000Z';

export const CORE_PALETTE_KEY = 'core';
export const CONSULTATION_WORKFLOW_SLUG = 'general-medicine-consultation';
export const SUMMARIZATION_WORKFLOW_SLUG = 'platform-default-summarization';

// =============================================================================
// The authored graphs (regeneration INPUT — everything derived from them is generated output)
// =============================================================================

export type SeedEdge = { id: string; from: string; fromPort: string; to: string; toPort: string };
export type SeedNode = { id: string; type: string; config: Record<string, unknown> };
export type SeedGraph = { version: 1; nodes: SeedNode[]; edges: SeedEdge[] };

const edges = (specs: ReadonlyArray<readonly [string, string, string, string]>): SeedEdge[] =>
  specs.map(([from, fromPort, to, toPort], index) => ({ id: `e${index + 1}`, from, fromPort, to, toPort }));

/** How the per-turn summary step is authored: ONE agent (Global / SYSTEM) or a visit-type split (ArcaAI). */
export type SummarizerSpec = { kind: 'agent'; slug: string } | { kind: 'condition'; newVisitSlug: string; revisitSlug: string };

export interface ConsultationGraphOptions {
  /** The tenant's own `consultation_note_context` row — a REFERENCE, resolved at compile time. */
  contextSchemaId: string;
  summarizer: SummarizerSpec;
  /**
   * TASK-932 §3.7 — the `DocumentTemplate.slug` each realtime summary node NAMES, keyed by the
   * node id it belongs to (`n_summary`, or `n_summary_new` / `n_summary_revisit`).
   *
   * This is OD-2's third wire-up, the one `realtimeDocumentTemplateSlug` reads off the frozen
   * lane and hands to `resolveForGeneration`. Absent ⇒ the node names none and the lane falls
   * open to the platform SOAP shape, which is what every graph did before this ticket — so
   * omitting it is a real state, not a hole.
   */
  documentTemplateSlugs?: Readonly<Record<string, string>>;
}

const REALTIME_PER_TURN = { lane: 'realtime', cadence: 'perTurn' };
/**
 * TASK-932 D-9 — the WARM-START slot. Runs ONCE when the live session opens, before the first
 * turn, alongside the capture session; the durable interpreter skips it like every other
 * `lane: 'realtime'` node with a live owner.
 */
const REALTIME_ON_START = { lane: 'realtime', cadence: 'onStart' };

/**
 * The budget of a DURABLE `core.agent` node — the `start_to_close` timeout of the one harness
 * activity that runs it. It must outlast one governed model call (the harness LLM governor allows
 * `HARNESS_LLM_REQUEST_TIMEOUT_S`, 300 s by default, per call) plus the wait for the endpoint slot,
 * or the activity is cancelled mid-call and its work is lost. The compile-time ceiling
 * (`caps.maxNodeSeconds`) is 3600 s (TASK-1068: room for the note-plan retry-once).
 */
const DURABLE_AGENT_TIMEOUT_SECONDS = 3600;

/** The §8.4 consultation graph. Node ids are stable across variants so the tests can address them. */
export function buildConsultationGraph(options: ConsultationGraphOptions): SeedGraph {
  /** The `documentTemplateSlug` for one summary node, or nothing — an absent slug is omitted, never `null`. */
  const documentBinding = (nodeId: string): Record<string, string> => {
    const slug = options.documentTemplateSlugs?.[nodeId];
    return slug ? { documentTemplateSlug: slug } : {};
  };

  const summaryNodes: SeedNode[] =
    options.summarizer.kind === 'agent'
      ? [
          {
            id: 'n_summary',
            type: 'core.agent',
            config: {
              agentRef: { slug: options.summarizer.slug },
              execution: REALTIME_PER_TURN,
              onError: 'degrade',
              ...documentBinding('n_summary'),
            },
          },
        ]
      : [
          {
            id: 'n_visit',
            type: 'core.condition',
            // KEY_PATTERN forbids a hyphen in a branch key, so the handles are `new_visit` / `revisit`
            // while the VALUE compared is the schema's `new-visit` / `revisit` enum.
            config: {
              branches: [
                { key: 'new_visit', label: 'New / referral visit', when: "trigger.context.visit_type == 'new-visit'" },
                { key: 'revisit', label: 'Follow-up visit', when: "trigger.context.visit_type == 'revisit'" },
              ],
            },
          },
          {
            id: 'n_summary_new',
            type: 'core.agent',
            config: {
              agentRef: { slug: options.summarizer.newVisitSlug },
              execution: REALTIME_PER_TURN,
              onError: 'degrade',
              ...documentBinding('n_summary_new'),
            },
          },
          {
            id: 'n_summary_revisit',
            type: 'core.agent',
            config: {
              agentRef: { slug: options.summarizer.revisitSlug },
              execution: REALTIME_PER_TURN,
              onError: 'degrade',
              ...documentBinding('n_summary_revisit'),
            },
          },
        ];
  const summaryIds = options.summarizer.kind === 'agent' ? ['n_summary'] : ['n_summary_new', 'n_summary_revisit'];

  return {
    version: 1,
    nodes: [
      {
        id: 'n_trigger',
        type: 'core.trigger',
        // No `versionNumber` — FOLLOW LATEST (TASK-982): the trigger validates against
        // whatever this tenant has pinned at dispatch, not a version frozen the day this
        // seed last ran.
        config: { kinds: ['consultation', 'api'], contextSchema: { contextSchemaId: options.contextSchemaId } },
      },
      {
        // TASK-932 D-9 — the WARM START. A sibling of the capture node, not a predecessor: it
        // reads the trigger's context (department, visit type, safe demographics, prior visits)
        // and the consultation's own case notes, and produces the dated background the clinician
        // reads while the microphone is coming up. `degrade`, always: a consultation whose prior
        // record failed to summarise is still a consultation that must record.
        id: 'n_presummary',
        type: 'core.agent',
        config: { agentRef: { slug: PRE_SUMMARY_AGENT_SLUG }, execution: REALTIME_ON_START, onError: 'degrade' },
      },
      // TASK-1094 (M8 gate) — `degrade`: live audio is ONE of the graph's two transcript sources
      // (`n_transcript` is the other), so a durable run with no audio — the API plane, a supplied
      // transcript — must go on without it. Since M8 a required (`fail`) node that degrades with
      // no output fails the run; the realtime lane never reads `onError`.
      { id: 'n_asr', type: 'core.agent', config: { agentRef: { slug: 'realtime-transcription' }, execution: REALTIME_PER_TURN, onError: 'degrade' } },
      {
        // TASK-1006 — the SECOND transcript source: a finished transcript the caller supplies
        // on the trigger's `transcript` kind (`{ text }`), for a recording it transcribed itself
        // (ALaaS's queued / uploaded recordings, on the unbound plane). The trigger's socket is an
        // object and never widens to `text`, so this deterministic reshape lifts the kind's
        // `text` onto `core.data`'s `text` socket, which feeds `n_ner.in` exactly where
        // `n_asr.transcript` does — NER's pass-through `out` then carries it to every summarizer.
        //
        // Durable, so the live lane never sees it (`buildRealtimeLane` drops a binding whose
        // producer is not realtime) and a recorded consultation is untouched. OPTIONAL mapping:
        // a run without a transcript publishes no `text` and binds nothing. The two sources never
        // both produce — `n_asr.audio` has no edge on the durable lane, and on a consultation-bound
        // run `n_ner` belongs to the live lane — and were they ever to, the compiled binding order
        // (by producer id) makes this one the later write.
        id: 'n_transcript',
        type: 'core.data',
        config: { mappings: [{ from: `in.${CONSULTATION_TRANSCRIPT_KIND_KEY}.text`, to: 'text' }] },
      },
      { id: 'n_ner', type: 'core.agent', config: { agentRef: { slug: 'medical-ner' }, execution: REALTIME_PER_TURN, onError: 'degrade' } },
      ...summaryNodes,
      {
        id: 'n_finalize',
        type: 'core.agent',
        config: {
          agentRef: { slug: 'casenote-finalization' },
          execution: { lane: 'durable', cadence: 'onEnd' },
          dna: { enabled: true },
          onError: 'fail',
          timeoutSeconds: DURABLE_AGENT_TIMEOUT_SECONDS,
        },
      },
      {
        id: 'n_review',
        type: 'core.humanReview',
        config: {
          reviewType: 'clinical_finalization',
          instructions: 'Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.',
          assignRole: 'DOCTOR',
          timeoutSeconds: 3600,
          allowEdit: true,
        },
      },
      {
        id: 'n_output',
        type: 'core.output',
        // TASK-930 D-1. The published result is the FINALIZER's own contract
        // (`casenote-finalization.outputSchema` = `{ case_note, redactions }`), because that is
        // the node this output is fed from. Two corrections are folded in here:
        //
        //  - `entities` is no longer REQUIRED. NER consumes a `transcript`, and the port lattice
        //    refuses to feed it anything else on purpose (`port-model.ts`: "`document -> ner` is
        //    a type error … the anti-hallucination-laundering rule made structural"). Only live
        //    audio produces a transcript, so an API-plane run legitimately has no entities — and
        //    on the consultation plane they are written by the realtime lane onto the
        //    consultation, not carried out through this port. Requiring them made every API-plane
        //    run FAIL on its own schema (§6.9 D-1).
        //  - the run's ENTITIES are therefore not claimed at all rather than declared and never
        //    populated; `redactions` is, because the finalizer really does return it.
        config: {
          protocols: ['http', 'http-sse', 'socket'],
          outputSchema: {
            type: 'object',
            required: ['case_note'],
            properties: {
              case_note: { type: 'string' },
              redactions: {
                type: 'array',
                items: { type: 'object', required: ['text', 'label'], properties: { text: { type: 'string' }, label: { type: 'string' } } },
              },
            },
          },
          onSchemaViolation: 'fail',
        },
      },
    ],
    edges: edges([
      // The warm start is a PARALLEL branch off the trigger, not a step before the ASR node:
      // `next` and `after` are both `multiple`, so the compiler puts `n_presummary` and `n_asr`
      // in the same stage and the pre-summary is generated WHILE the capture session opens.
      // Sequencing it ahead of capture would make the microphone wait on an LLM call.
      ['n_trigger', 'next', 'n_presummary', 'after'],
      ['n_trigger', 'out', 'n_presummary', 'context'],
      // An ORDERING edge, not a data one. WF-S-004 requires every node to reach a terminal, and
      // the warm start genuinely does have to be finished before the note is closed — but the
      // finalizer's inputs are the partial summaries and the work notes (its own system prompt
      // says so), so handing it the pre-summary TEXT would change what it merges. `next -> after`
      // carries sequence and no payload, which is exactly the claim being made.
      ['n_presummary', 'next', 'n_finalize', 'after'],
      ['n_trigger', 'next', 'n_asr', 'after'],
      ['n_asr', 'transcript', 'n_ner', 'in'],
      ...(options.summarizer.kind === 'agent'
        ? ([
            ['n_trigger', 'out', 'n_summary', 'context'],
            ['n_ner', 'out', 'n_summary', 'in'],
          ] as const)
        : ([
            ['n_ner', 'out', 'n_visit', 'in'],
            ['n_visit', 'new_visit', 'n_summary_new', 'after'],
            ['n_visit', 'revisit', 'n_summary_revisit', 'after'],
            // `else` → the new-visit agent (§8.5): an unknown visit type is documented as a first visit.
            ['n_visit', 'else', 'n_summary_new', 'after'],
            ['n_trigger', 'out', 'n_summary_new', 'context'],
            ['n_trigger', 'out', 'n_summary_revisit', 'context'],
            ['n_ner', 'out', 'n_summary_new', 'in'],
            ['n_ner', 'out', 'n_summary_revisit', 'in'],
          ] as const)),
      ...summaryIds.map((id) => [id, 'out', 'n_finalize', 'in'] as const),
      ['n_finalize', 'out', 'n_review', 'in'],
      // TASK-930 D-1. The OUTPUT is fed by the finalizer, not by the review.
      // `core.humanReview.out` carries the review DECISION (`{outcome, reviewerId, comment,
      // editedPayload, escalations}`) — handing that to `core.output` made the declared
      // `{case_note, …}` contract unreachable on EVERY plane, whatever ran upstream. The review
      // still gates the publish, through the ORDERING edge a review handle is meant to carry.
      ['n_finalize', 'data', 'n_output', 'in'],
      ['n_review', 'next', 'n_output', 'after'],
      // TASK-1006 — the caller-supplied transcript, into the SAME socket `n_asr.transcript` feeds
      // (see `n_transcript`). LAST, so every pre-existing edge keeps its id.
      ['n_trigger', 'out', 'n_transcript', 'in'],
      ['n_transcript', 'text', 'n_ner', 'in'],
    ]),
  };
}

/** The §8.4 summarization graph: the reference workflow for the summarization API. */
export function buildSummarizationGraph(options: { contextSchemaId: string }): SeedGraph {
  return {
    version: 1,
    nodes: [
      // No `versionNumber` — FOLLOW LATEST (TASK-982), same rule as the consultation graph.
      {
        id: 'n_trigger',
        type: 'core.trigger',
        config: { kinds: ['api'], contextSchema: { contextSchemaId: options.contextSchemaId } },
      },
      {
        id: 'n_summary',
        type: 'core.agent',
        config: {
          agentRef: { slug: 'general-medicine-summarization' },
          execution: { lane: 'durable', cadence: 'once' },
          onError: 'fail',
          timeoutSeconds: DURABLE_AGENT_TIMEOUT_SECONDS,
        },
      },
      { id: 'n_output', type: 'core.output', config: { protocols: ['http', 'http-sse'], onSchemaViolation: 'fail' } },
    ],
    edges: edges([
      ['n_trigger', 'out', 'n_summary', 'context'],
      ['n_summary', 'out', 'n_output', 'in'],
    ]),
  };
}

// =============================================================================
// Targets — one (tenant, slug) per row the seed writes; the regen script compiles each
// =============================================================================

export interface WorkflowSeedTarget {
  /** `${tenantKey}:${slug}` — the key of the generated blob. */
  key: string;
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  description: string;
  graph: SeedGraph;
  /** The version row of the schema the trigger binds (frozen into `policyBindings`). */
  contextSchemaVersionId: string;
  /**
   * TASK-951 — the DEFINITION the trigger's `contextSchemaId` resolves to, so the regen script
   * can derive this target's payload schema instead of assuming one.
   *
   * It used to assume `NOTE_CONTEXT_SCHEMA_DEFINITION` for EVERY target, which was true only
   * while every seeded graph triggered on `consultation_note_context`. The 11 ArcaAI workflows
   * now trigger on `arcaai_consultation_scribe`, and the payload schema the compiler freezes is
   * what the harness validates a run's authored context against — so an assumed one would reject
   * exactly the fields this ticket exists to accept. ABSENT means "the note context", so every
   * pre-existing target compiles to the bytes it already has.
   */
  contextSchemaDefinition?: Record<string, unknown>;
  tags: string[];
  /** `null` on the authored (Global) row; the slug on the promoted (SYSTEM) copy. */
  sourceTemplateSlug: string | null;
}

/** Id blocks: `99000000-…-0000-…` SYSTEM (…001 = the pre-existing platform-default-summarization id), `…-0002-…` Global. */
const LIBRARY_IDS = {
  SYSTEM: {
    [SUMMARIZATION_WORKFLOW_SLUG]: SEED_WORKFLOW_DEFINITION_IDS.PLATFORM_DEFAULT_SUMMARIZATION,
    [CONSULTATION_WORKFLOW_SLUG]: '99000000-0000-0000-0000-000000000002',
  },
  GLOBAL: {
    [SUMMARIZATION_WORKFLOW_SLUG]: '99000000-0000-0000-0002-000000000001',
    [CONSULTATION_WORKFLOW_SLUG]: '99000000-0000-0000-0002-000000000002',
  },
} as const;

export const workflowTargetKey = (tenantKey: string, slug: string): string => `${tenantKey}:${slug}`;

function libraryTargets(tenantKey: 'GLOBAL' | 'SYSTEM', tenantId: string): WorkflowSeedTarget[] {
  const contextSchemaId = noteContextSchemaIdFor(tenantId);
  const contextSchemaVersionId = noteContextSchemaVersionIdFor(tenantId);
  const sourceTemplateSlug = (slug: string) => (tenantKey === 'SYSTEM' ? slug : null);
  return [
    {
      key: workflowTargetKey(tenantKey, CONSULTATION_WORKFLOW_SLUG),
      id: LIBRARY_IDS[tenantKey][CONSULTATION_WORKFLOW_SLUG],
      tenantId,
      slug: CONSULTATION_WORKFLOW_SLUG,
      name: 'General Medicine Consultation',
      description:
        'Realtime transcription, medical NER and the per-turn General Medicine running note; case-note finalization at the close, a clinician review, and the {case_note, redactions} output. Governs consultations and is exposed on the API plane.',
      graph: buildConsultationGraph({ contextSchemaId, summarizer: { kind: 'agent', slug: 'general-medicine-summarization' } }),
      contextSchemaVersionId,
      tags: ['palette:core', 'kind:consultation', 'kind:api', 'specialty:general-medicine'],
      sourceTemplateSlug: sourceTemplateSlug(CONSULTATION_WORKFLOW_SLUG),
    },
    {
      key: workflowTargetKey(tenantKey, SUMMARIZATION_WORKFLOW_SLUG),
      id: LIBRARY_IDS[tenantKey][SUMMARIZATION_WORKFLOW_SLUG],
      tenantId,
      slug: SUMMARIZATION_WORKFLOW_SLUG,
      name: 'Platform Default — Summarization',
      description: 'The reference workflow for the summarization API: one General Medicine summarization pass over the supplied text, guardrail on.',
      graph: buildSummarizationGraph({ contextSchemaId }),
      contextSchemaVersionId,
      tags: ['palette:core', 'kind:api', 'platform-default', 'summarization'],
      sourceTemplateSlug: sourceTemplateSlug(SUMMARIZATION_WORKFLOW_SLUG),
    },
  ];
}

/** Global authors, SYSTEM is the promoted copy — the same two slugs in each. */
export const WORKFLOW_LIBRARY_TARGETS: WorkflowSeedTarget[] = [
  ...libraryTargets('GLOBAL', SEED_TENANT_ID),
  ...libraryTargets('SYSTEM', SYSTEM_TENANT_ID),
];

// =============================================================================
// Rows
// =============================================================================

/** The generated blob for a target, or a loud failure — a row without its engine output is not seedable. */
export function generatedFor(generated: Readonly<Record<string, GeneratedWorkflowBlob>>, key: string): GeneratedWorkflowBlob {
  const blob = generated[key];
  if (!blob) throw new Error(`No generated workflow blob for '${key}' — run \`pnpm --filter @arcaai/database seed:regen:workflows\``);
  return blob;
}

/**
 * TASK-982 — a local mirror of `WorkflowDefinitionService`'s `authoredTriggerFollowsLatest`.
 * `packages/database` cannot import `@arcaai/applications` (that is the dependency direction
 * inverted — see the file header of `26-tenant-reference-set.ts` for the same constraint), so the
 * same rule is re-read here from the AUTHORED graph: a trigger that names a schema id with no
 * `versionNumber` follows the tenant's pin at dispatch; one that names a version keeps it.
 */
function authoredTriggerFollowsLatest(graph: SeedGraph): boolean {
  const trigger = graph.nodes.find((node) => node.type === 'core.trigger');
  const reference = trigger?.config.contextSchema as { contextSchemaId?: unknown; versionNumber?: unknown } | undefined;
  if (typeof reference?.contextSchemaId !== 'string' || reference.contextSchemaId.length === 0) return false;
  return reference.versionNumber == null;
}

export function definitionRow(target: WorkflowSeedTarget, blob: GeneratedWorkflowBlob, registryChecksum: string) {
  // TASK-982 — the same binding columns `WorkflowDefinitionService.publish` stamps server-side,
  // read from the engine's own resolution (`policyBindings.contextSchemaRefs[0]`, ENGINE OUTPUT)
  // rather than re-derived here: `contextSchemaId`/`contextSchemaVersionNumber` are what the
  // compiler actually froze, `contextSchemaFollowsLatest` is which binding the AUTHOR chose.
  const contextSchemaRef =
    ((blob.compiledConfig as { policyBindings?: { contextSchemaRefs?: Array<{ schemaId: string; versionNumber: number }> } }).policyBindings
      ?.contextSchemaRefs ?? [])[0] ?? null;
  return {
    id: target.id,
    tenantId: target.tenantId,
    slug: target.slug,
    name: target.name,
    description: target.description,
    paletteKey: CORE_PALETTE_KEY,
    versionNumber: 1,
    parentVersionId: null,
    status: 'PUBLISHED' as const,
    isActive: true,
    sourceTemplateSlug: target.sourceTemplateSlug,
    templateLocked: false,
    graph: target.graph,
    graphChecksum: blob.graphChecksum,
    compiledConfig: blob.compiledConfig,
    compiledConfigChecksum: (blob.compiledConfig as { checksum: string }).checksum,
    registryChecksum,
    contextSchemaId: contextSchemaRef?.schemaId ?? null,
    contextSchemaVersionNumber: contextSchemaRef?.versionNumber ?? null,
    contextSchemaFollowsLatest: contextSchemaRef !== null && authoredTriggerFollowsLatest(target.graph),
    validationReport: blob.validationReport,
    needsReview: false,
    validatedAt: new Date(COMPILED_AT),
    publishedAt: new Date(COMPILED_AT),
    tags: target.tags,
    createdBy: SYSTEM_USER_ID,
  };
}

/** LAZY: the regen script imports this module for the GRAPHS before the generated blobs exist. */
export const workflowLibraryDefinitions = () =>
  WORKFLOW_LIBRARY_TARGETS.map((target) => definitionRow(target, generatedFor(WORKFLOW_LIBRARY_GENERATED, target.key), REGISTRY_CHECKSUM));

/**
 * `9A000000` block: `…-0000-<slot>-…` assignment rows, `…-0001-<slot>-…` their WORM change rows;
 * slot 0000 = SYSTEM, 0002 = Global (0001 is ArcaAI's, phase 29).
 */
const assignmentRow = (slot: string, tenantId: string) => ({
  id: `9a000000-0000-0000-${slot}-000000000001`,
  tenantId,
  scope: 'TENANT' as const,
  scopeId: null as string | null,
  paletteKey: CORE_PALETTE_KEY,
  workflowDefinitionSlug: CONSULTATION_WORKFLOW_SLUG,
  selectorKey: '',
  createdBy: SYSTEM_USER_ID,
});
const assignmentChangeRow = (slot: string, tenantId: string) => ({
  id: `9a000000-0000-0001-${slot}-000000000001`,
  tenantId,
  scope: 'TENANT' as const,
  scopeId: null as string | null,
  paletteKey: CORE_PALETTE_KEY,
  changedBy: SYSTEM_USER_ID,
  assignmentVersion: 1,
  beforeSlug: null as string | null,
  afterSlug: CONSULTATION_WORKFLOW_SLUG,
  reason: 'Seeded day-1 core-palette consultation workflow assignment (TASK-930 §8.4).',
});

export const WORKFLOW_LIBRARY_ASSIGNMENTS = [assignmentRow('0002', SEED_TENANT_ID), assignmentRow('0000', SYSTEM_TENANT_ID)];
export const WORKFLOW_LIBRARY_ASSIGNMENT_CHANGES = [assignmentChangeRow('0002', SEED_TENANT_ID), assignmentChangeRow('0000', SYSTEM_TENANT_ID)];

// =============================================================================
// Seeding (shared with phase 29)
// =============================================================================

/** The slice of the client the two workflow phases touch — narrow so a test can hand in a fake. */
export interface SeedWorkflowsClient {
  workflowDefinition: {
    findUnique(args: { where: { id: string }; select?: { id: true } }): Promise<{ id: string } | null>;
    create(args: { data: unknown }): Promise<unknown>;
  };
  workflowAssignment: { upsert(args: { where: { id: string }; create: unknown; update: unknown }): Promise<unknown> };
  workflowAssignmentChange: {
    findUnique(args: { where: { id: string }; select?: { id: true } }): Promise<{ id: string } | null>;
    create(args: { data: unknown }): Promise<unknown>;
  };
}

export async function createWorkflowDefinitions(
  client: SeedWorkflowsClient,
  rows: ReadonlyArray<ReturnType<typeof definitionRow>>,
): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;
  for (const row of rows) {
    // CREATE-ONLY. A PUBLISHED WorkflowDefinition is immutable at three application layers AND
    // at a database trigger — an upsert with an `update` branch would raise at the DB.
    const existing = await client.workflowDefinition.findUnique({ where: { id: row.id }, select: { id: true } });
    if (existing) {
      skipped += 1;
      continue;
    }
    await client.workflowDefinition.create({ data: row });
    created += 1;
  }
  return { created, skipped };
}

export async function writeWorkflowAssignments(
  client: SeedWorkflowsClient,
  assignments: ReadonlyArray<Record<string, unknown> & { id: string }>,
  changes: ReadonlyArray<Record<string, unknown> & { id: string }>,
): Promise<number> {
  let written = 0;
  for (const assignment of assignments) {
    // Upsert by `id`, not by the compound unique: `scopeId` is NULL on a TENANT row and PostgreSQL
    // treats NULLs in a unique index as distinct, so the compound key cannot address it.
    await client.workflowAssignment.upsert({ where: { id: assignment.id }, create: assignment, update: assignment });
    written += 1;
  }
  for (const change of changes) {
    // CREATE-ONLY: append-only WORM table, UPDATE/DELETE revoked for the app role.
    const existing = await client.workflowAssignmentChange.findUnique({ where: { id: change.id }, select: { id: true } });
    if (!existing) await client.workflowAssignmentChange.create({ data: change });
  }
  return written;
}

/** Global + SYSTEM: the two workflows each, and the TENANT assignment to the consultation workflow. */
export const seedWorkflowLibrary = async (client: CorePrismaClient | SeedWorkflowsClient) => {
  const typed = client as unknown as SeedWorkflowsClient;
  console.log(`Seeding the core-palette workflow library (Global + SYSTEM; trigger context ${NOTE_CONTEXT_SCHEMA_SLUG}) ...`);
  const { created, skipped } = await createWorkflowDefinitions(typed, workflowLibraryDefinitions());
  const assignments = await writeWorkflowAssignments(typed, WORKFLOW_LIBRARY_ASSIGNMENTS, WORKFLOW_LIBRARY_ASSIGNMENT_CHANGES);
  console.log(`  ✓ Workflow definitions: ${created} created, ${skipped} skipped · assignments: ${assignments}`);
  return { success: true as const, created, skipped, assignments };
};
