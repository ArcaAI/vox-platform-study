/**
 * ArcaAI clinical prompt library.
 *
 * Ports HOPE v1's department × visit-type clinical instruction templates into
 * the v2 seed for the **ArcaAI customer tenant** (50000000-…0001), wired so
 * `PromptResolutionService` resolves them PER VISIT TYPE.
 *
 * Wiring model — TWO paths that resolve the SAME template, by construction:
 * - tier-1a (preferred, since): the SEVEN departments seeded by
 * Have ONE default `DepartmentAgent` whose per-visit-type bindings
 *     (`newPatientTemplateId` / `revisitTemplateId`) name the ids below —
 *     ARCAAI_TENANT_AGENTS in 07a-agent-golden-library.ts. The FOUR departments
 * added by carry NO agent and reach their templates
 *     through tier-1b only;
 *   - tier-1b: the LEGACY Department prompt-id columns (`newPatientPromptId` /
 *     `revisitPromptId` in 04-department.ts), set on all eleven and pointing at
 *     the very same ids.
 * Before the agent tier could not be used at all here, because a
 * DepartmentAgent was a single prompt pointer that ignored visit type and would
 * have collapsed v1's new-referral vs follow-up split. C2 added the visit-type
 * axis, which is what makes the agent tier safe for this tenant.
 *
 * 23 rows: 22 department × visit-type SUMMARY templates (11 v1 departments ×
 * {new referral, follow-up} — exactly v1's `DEPT_VISIT_SCHEMAS` cardinality) +
 * 1 shared TENANT-scoped pre-summary template.
 * Each template carries ONE PromptVersion (versionNumber 1, TASK-1106) and is
 * seeded APPROVED pinned at `ARCAAI_CLINICAL_APPROVED_VERSION` so the resolver
 * serves that `PromptVersion` snapshot (never the mutable `content` row) — the
 * F-01 / F-02 integrity path (see PromptResolutionService.resolveGovernedContent).
 * The bodies carry no diagnostic-code instruction; icd10-prompt-containment.test.ts
 * holds that.
 *
 * The CONTENT strings live in 07b-arcaai-clinical-content.ts; their headings
 * follow the reference prompt-template set. This module owns only the
 * structure/wiring.
 *
 * ID blocks (documented in 00-constants.ts): ArcaAI tenant templates use the
 * `71000000-…-0001-…` group, slots 010-032 for the clinical corpus and 033 for
 * the TASK-1001 output-language policy; their versions mirror in
 * `72000000-…-0001-…` via the deterministic `72${id.slice(2)}` convention.
 */
import { OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY } from '@arcaai/types';
import type { CorePrismaClient } from '../../../client';
import { Prisma } from '../../../generated/core-prisma-client/client';
import type { PromptTemplateCategory, PromptTemplateScope, PromptTemplateStatus } from '../../../generated/core-prisma-client/enums';
import { SEED_CUSTOMER_TENANT_IDS, SEED_DEPARTMENT_IDS, SYSTEM_USER_ID } from './00-constants';
import { POLICY_ADDITION, POLICY_ADDITION_SEPARATOR } from './1181-english-only-wording';
import {
  BREAST_ENDOCRINE_FOLLOWUP_CONTENT,
  BREAST_ENDOCRINE_NEW_REFERRAL_CONTENT,
  DERMATOLOGY_FOLLOWUP_CONTENT,
  DERMATOLOGY_NEW_REFERRAL_CONTENT,
  DIETETICS_FOLLOWUP_CONTENT,
  DIETETICS_NEW_REFERRAL_CONTENT,
  HEMATOLOGY_NEW_REFERRAL_CONTENT,
  HEMATOLOGY_REVISIT_CONTENT,
  MEDICINE_FOLLOWUP_CONTENT,
  MEDICINE_NEW_REFERRAL_CONTENT,
  NEPHROLOGY_FOLLOWUP_CONTENT,
  NEPHROLOGY_NEW_REFERRAL_CONTENT,
  NEUROLOGY_FOLLOWUP_CONTENT,
  NEUROLOGY_NEW_REFERRAL_CONTENT,
  ORTHOPEDICS_NEW_REFERRAL_CONTENT,
  ORTHOPEDICS_REVIEW_CONTENT,
  PRE_SUMMARY_CONTENT,
  RHEUMATOLOGY_FOLLOWUP_CONTENT,
  RHEUMATOLOGY_NEW_REFERRAL_CONTENT,
  SURGERY_FOLLOWUP_CONTENT,
  SURGERY_NEW_REFERRAL_CONTENT,
  SURGICAL_ONCOLOGY_FOLLOWUP_CONTENT,
  SURGICAL_ONCOLOGY_NEW_REFERRAL_CONTENT,
} from './07b-arcaai-clinical-content';

const ARCAAI_TENANT_ID = SEED_CUSTOMER_TENANT_IDS.ARCAAI;

const ARCAAI_DEPARTMENT_ID_BY_CODE = {
  GEN: SEED_DEPARTMENT_IDS.GEN_ARCAAI,
  SURG: SEED_DEPARTMENT_IDS.SURG_ARCAAI,
  RHEUM: SEED_DEPARTMENT_IDS.RHEUM_ARCAAI,
  NEUR: SEED_DEPARTMENT_IDS.NEUR_ARCAAI,
  ORTH: SEED_DEPARTMENT_IDS.ORTH_ARCAAI,
  HEME: SEED_DEPARTMENT_IDS.HEME_ARCAAI,
  BREN: SEED_DEPARTMENT_IDS.BREN_ARCAAI,
  DERM: SEED_DEPARTMENT_IDS.DERM_ARCAAI,
  DIET: SEED_DEPARTMENT_IDS.DIET_ARCAAI,
  NEPH: SEED_DEPARTMENT_IDS.NEPH_ARCAAI,
  SONC: SEED_DEPARTMENT_IDS.SONC_ARCAAI,
} as const;

const ARCAAI_DEPARTMENT_CODES = Object.keys(ARCAAI_DEPARTMENT_ID_BY_CODE) as Array<keyof typeof ARCAAI_DEPARTMENT_ID_BY_CODE>;

/**
 * ArcaAI clinical template ids. Exported so 04-department.ts can wire the
 * legacy Department prompt-id columns to them.
 */
export const ARCAAI_CLINICAL_TEMPLATE_IDS = {
  SURGERY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000010',
  SURGERY_FOLLOWUP: '71000000-0000-0000-0001-000000000011',
  MEDICINE_NEW_REFERRAL: '71000000-0000-0000-0001-000000000012',
  MEDICINE_FOLLOWUP: '71000000-0000-0000-0001-000000000013',
  RHEUMATOLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000014',
  RHEUMATOLOGY_FOLLOWUP: '71000000-0000-0000-0001-000000000015',
  NEUROLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000016',
  NEUROLOGY_FOLLOWUP: '71000000-0000-0000-0001-000000000017',
  ORTHOPEDICS_NEW_REFERRAL: '71000000-0000-0000-0001-000000000018',
  ORTHOPEDICS_REVIEW: '71000000-0000-0000-0001-000000000019',
  HEMATOLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000020',
  HEMATOLOGY_REVISIT: '71000000-0000-0000-0001-000000000021',
  BREAST_ENDOCRINE_NEW_REFERRAL: '71000000-0000-0000-0001-000000000022',
  BREAST_ENDOCRINE_FOLLOWUP: '71000000-0000-0000-0001-000000000023',
  PRE_SUMMARY: '71000000-0000-0000-0001-000000000024',
  // The four remaining v1 departments. Slots continue after
  // the pre-summary (…024); the block is contiguous, not grouped by department.
  DERMATOLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000025',
  DERMATOLOGY_FOLLOWUP: '71000000-0000-0000-0001-000000000026',
  DIETETICS_NEW_REFERRAL: '71000000-0000-0000-0001-000000000027',
  DIETETICS_FOLLOWUP: '71000000-0000-0000-0001-000000000028',
  NEPHROLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000029',
  NEPHROLOGY_FOLLOWUP: '71000000-0000-0000-0001-000000000030',
  SURGICAL_ONCOLOGY_NEW_REFERRAL: '71000000-0000-0000-0001-000000000031',
  SURGICAL_ONCOLOGY_FOLLOWUP: '71000000-0000-0000-0001-000000000032',
} as const;

// A template's version reuses the template UUID with the `72…` (PromptVersion)
// prefix — the deterministic cross-reference convention from 07-prompt-template.ts.
const versionId = (templateId: string): string => `72${templateId.slice(2)}`;

interface ClinicalTemplateSpec {
  id: string;
  name: string;
  description: string;
  content: string;
  departmentId: string | null;
  scope: PromptTemplateScope;
  tags: string[];
  /** Declared placeholder names, when the body carries v1 `{single-brace}` variables. */
  variables?: Prisma.InputJsonValue;
}

/**
 * The nine v1 pre-summary placeholders, in the order they first appear in the
 * body. Declared here (not imported) because `packages/database` must not depend
 * on `apps/api`. (The v1 runtime substituter that consumed this list —
 * `renderPreSummaryTemplate` / `PRE_SUMMARY_TEMPLATE_VARIABLES` in the v1-compat
 * `text-compat` module — was removed by TASK-1004; the seed's own tests now guard
 * the list against the placeholders present in the body.)
 */
const PRE_SUMMARY_VARIABLES = [
  'current_department',
  'visit_type',
  'safe_age',
  'safe_dob',
  'safe_gender',
  'safe_vitals',
  'formatted_test_results',
  'formatted_previous_visits',
  'language_name',
] as const;

/**
 * TASK-890 §3.6 (OD-K) — `variables` is now a typed declaration ARRAY
 * (`{ name, type, required }[]`), not a bare name list. This wraps
 * `PRE_SUMMARY_VARIABLES` once at module load; `PRE_SUMMARY_VARIABLES` itself
 * stays a plain name list (it is what `pre-summary-placeholder-guard.test.ts`
 * cross-checks against its own independently-declared copy).
 */
function declareRequiredStringVariables(names: readonly string[]): Array<{ name: string; type: 'string'; required: true }> {
  return names.map((name) => ({ name, type: 'string' as const, required: true as const }));
}

const SUMMARY_SPECS: ClinicalTemplateSpec[] = [
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.SURGERY_NEW_REFERRAL,
    name: 'Surgery - New Referral',
    description: 'ArcaAI Surgery — New/Referral patient clinical note prompt.',
    content: SURGERY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.SURG_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'surgery', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.SURGERY_FOLLOWUP,
    name: 'Surgery - Follow-up',
    description: 'ArcaAI Surgery — Follow-up/Revisit clinical note prompt.',
    content: SURGERY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.SURG_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'surgery', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.MEDICINE_NEW_REFERRAL,
    name: 'General Medicine - New Referral',
    description: 'ArcaAI General Medicine — New/Referral patient clinical note prompt.',
    content: MEDICINE_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.GEN_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'medicine', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.MEDICINE_FOLLOWUP,
    name: 'General Medicine - Follow-up',
    description: 'ArcaAI General Medicine — Follow-up/Revisit clinical note prompt.',
    content: MEDICINE_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.GEN_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'medicine', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.RHEUMATOLOGY_NEW_REFERRAL,
    name: 'Rheumatology - New Referral',
    description: 'ArcaAI Rheumatology — New/Referral patient clinical note prompt.',
    content: RHEUMATOLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.RHEUM_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'rheumatology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.RHEUMATOLOGY_FOLLOWUP,
    name: 'Rheumatology - Follow-up',
    description: 'ArcaAI Rheumatology — Follow-up/Revisit clinical note prompt.',
    content: RHEUMATOLOGY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.RHEUM_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'rheumatology', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.NEUROLOGY_NEW_REFERRAL,
    name: 'Neurology - New Referral',
    description: 'ArcaAI Neurology — New/Referral patient clinical note prompt.',
    content: NEUROLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.NEUR_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'neurology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.NEUROLOGY_FOLLOWUP,
    name: 'Neurology - Follow-up',
    description: 'ArcaAI Neurology — Follow-up/Revisit clinical note prompt.',
    content: NEUROLOGY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.NEUR_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'neurology', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.ORTHOPEDICS_NEW_REFERRAL,
    name: 'Orthopedics - New Referral',
    description: 'ArcaAI Orthopedics — New/Referral patient clinical note prompt.',
    content: ORTHOPEDICS_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.ORTH_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'orthopedics', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.ORTHOPEDICS_REVIEW,
    name: 'Orthopedics - Review',
    description: 'ArcaAI Orthopedics — Review/Revisit clinical note prompt.',
    content: ORTHOPEDICS_REVIEW_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.ORTH_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'orthopedics', 'review', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.HEMATOLOGY_NEW_REFERRAL,
    name: 'Hematology - New Referral',
    description: 'ArcaAI Hematology — New/Referral patient clinical note prompt.',
    content: HEMATOLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.HEME_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'hematology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.HEMATOLOGY_REVISIT,
    name: 'Hematology - Revisit',
    description: 'ArcaAI Hematology — Revisit/Follow-up clinical note prompt.',
    content: HEMATOLOGY_REVISIT_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.HEME_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'hematology', 'revisit', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.BREAST_ENDOCRINE_NEW_REFERRAL,
    name: 'Breast & Endocrine - New Referral',
    description: 'ArcaAI Breast & Endocrine — New/Referral patient clinical note prompt.',
    content: BREAST_ENDOCRINE_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.BREN_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'breast_endocrine', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.BREAST_ENDOCRINE_FOLLOWUP,
    name: 'Breast & Endocrine - Follow-up',
    description: 'ArcaAI Breast & Endocrine — Follow-up/Revisit clinical note prompt.',
    content: BREAST_ENDOCRINE_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.BREN_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'breast_endocrine', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.DERMATOLOGY_NEW_REFERRAL,
    name: 'Dermatology - New Referral',
    description: 'ArcaAI Dermatology — New/Referral patient clinical note prompt.',
    content: DERMATOLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.DERM_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'dermatology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.DERMATOLOGY_FOLLOWUP,
    name: 'Dermatology - Follow-up',
    description: 'ArcaAI Dermatology — Follow-up/Revisit clinical note prompt.',
    content: DERMATOLOGY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.DERM_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'dermatology', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.DIETETICS_NEW_REFERRAL,
    name: 'Dietetics - New Referral',
    description: 'ArcaAI Dietetics — New/Referral patient clinical note prompt.',
    content: DIETETICS_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.DIET_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'dietetics', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.DIETETICS_FOLLOWUP,
    name: 'Dietetics - Follow-up',
    description: 'ArcaAI Dietetics — Follow-up/Revisit clinical note prompt.',
    content: DIETETICS_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.DIET_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'dietetics', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.NEPHROLOGY_NEW_REFERRAL,
    name: 'Nephrology - New Referral',
    description: 'ArcaAI Nephrology — New/Referral patient clinical note prompt.',
    content: NEPHROLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.NEPH_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'nephrology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.NEPHROLOGY_FOLLOWUP,
    name: 'Nephrology - Follow-up',
    description: 'ArcaAI Nephrology — Follow-up/Revisit clinical note prompt.',
    content: NEPHROLOGY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.NEPH_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'nephrology', 'followup', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.SURGICAL_ONCOLOGY_NEW_REFERRAL,
    name: 'Surgical Oncology - New Referral',
    description: 'ArcaAI Surgical Oncology — New/Referral patient clinical note prompt.',
    content: SURGICAL_ONCOLOGY_NEW_REFERRAL_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.SONC_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'surgical_oncology', 'new_referral', 'text-v1'],
  },
  {
    id: ARCAAI_CLINICAL_TEMPLATE_IDS.SURGICAL_ONCOLOGY_FOLLOWUP,
    name: 'Surgical Oncology - Follow-up',
    description: 'ArcaAI Surgical Oncology — Follow-up/Revisit clinical note prompt.',
    content: SURGICAL_ONCOLOGY_FOLLOWUP_CONTENT,
    departmentId: SEED_DEPARTMENT_IDS.SONC_ARCAAI,
    scope: 'DEPARTMENT_DEFAULT',
    tags: ['arcaai', 'clinical', 'surgical_oncology', 'followup', 'text-v1'],
  },
];

// Shared pre-summary — TENANT-scoped, no department binding.
//
// Pre-summary has NO department axis and NO visit-type axis. In v1 there is
// exactly ONE pre-summary prompt for the whole tenant; department and visit type
// are VARIABLES INSIDE it, never selectors for a different prompt (v1
// `select_prompt_template` is called only from the summary path). The ArcaAI
// departments therefore no longer set `preSummaryPromptId` (see
// 04-department.ts) — this tenant-wide spec is the single pre-summary row.
const PRE_SUMMARY_SPEC: ClinicalTemplateSpec = {
  id: ARCAAI_CLINICAL_TEMPLATE_IDS.PRE_SUMMARY,
  name: 'Clinical Pre-Summary',
  description: 'ArcaAI tenant-wide pre-summary instruction prompt — department-agnostic fallback for every pre-summary request.',
  content: PRE_SUMMARY_CONTENT,
  departmentId: null,
  scope: 'TENANT_DEFAULT',
  tags: ['arcaai', 'clinical', 'pre-summary', 'text-v1'],
  variables: declareRequiredStringVariables(PRE_SUMMARY_VARIABLES),
};

const ALL_SPECS: ClinicalTemplateSpec[] = [...SUMMARY_SPECS, PRE_SUMMARY_SPEC];

/**
 * The one version each template carries, and the one the resolver serves.
 * TASK-1106 collapsed the former v1 / v2 / v3 snapshots into a single version 1
 * (see 07b-arcaai-clinical-content.ts); a new body is a new PromptVersion
 * authored through the console, not another seeded snapshot.
 */
export const ARCAAI_CLINICAL_APPROVED_VERSION = 1;

/**
 * ArcaAI's DEFAULT / FALLBACK templates — what to use when the request carries
 * no department, an unknown department, or a department with no configured
 * agent or visit-type template.
 *
 * `PRE_SUMMARY` is the tenant-wide pre-summary prompt for EVERY request (there
 * is no per-department pre-summary; it is not a fallback so much as the only
 * one). `SUMMARY` is the department-agnostic clinical note prompt, used when the
 * department × visit-type lookup finds nothing — mirroring v1, where an
 * unmatched department falls through to the generic conversational prompt with
 * an empty department schema rather than to another department's prompt.
 *
 * NOTE — the pre-summary chain (PromptResolutionService.resolvePreSummaryPromptId,
 * ) deliberately skips the preferred/agent/department tiers and resolves
 * tenant TENANT_DEFAULT row (tag-convention lookup: scope=TENANT_DEFAULT,
 * departmentId null, tag 'pre-summary', APPROVED, via findTenantPreSummaryTemplateId)
 * → SYSTEM_DEFAULTS.preSummaryPromptId → 503 fail-closed. This seed's PRE_SUMMARY_SPEC
 * is exactly the tenant-tier row that convention matches.
 */
export const ARCAAI_CLINICAL_TEMPLATES = ALL_SPECS.map((spec) => ({
  id: spec.id,
  tenantId: ARCAAI_TENANT_ID,
  name: spec.name,
  description: spec.description,
  content: spec.content,
  category: 'SUMMARY' as PromptTemplateCategory,
  status: 'APPROVED' as PromptTemplateStatus,
  scope: spec.scope,
  variables: (spec.variables ?? null) as Prisma.InputJsonValue | null,
  currentVersionNumber: ARCAAI_CLINICAL_APPROVED_VERSION,
  // Pin the approval to a concrete version so the resolver serves the
  // PromptVersion snapshot (never the mutable content row) — avoids the F-02
  // unpinned-latest caveat.
  approvedVersionNumber: ARCAAI_CLINICAL_APPROVED_VERSION,
  departmentId: spec.departmentId,
  tags: spec.tags,
}));

/** One PromptVersion snapshot per template — the approved version above. */
export const ARCAAI_CLINICAL_VERSIONS = ALL_SPECS.map((spec) => ({
  id: versionId(spec.id),
  tenantId: ARCAAI_TENANT_ID,
  promptTemplateId: spec.id,
  versionNumber: ARCAAI_CLINICAL_APPROVED_VERSION,
  content: spec.content,
  changeReason: 'Initial version — ArcaAI clinical prompt library, headings aligned to the reference prompt-template set (TASK-1106)',
  changedBy: SYSTEM_USER_ID,
}));

// =============================================================================
// TASK-1001 (OD-1 / OD-3) — the OUTPUT LANGUAGE POLICY, as tenant-editable content
// =============================================================================

/**
 * The note's output language was GENERATED IN CODE — `operatingFrame()` in
 * `live-documentation.service.ts` derived it from the consultation's declared `summaryLanguage`
 * and appended it after the rendered instruction. A consultation opened with the STT code-switch
 * tag `ml-en` collapsed to "Malayalam" and the hematology note came back code-switched, exactly as
 * instructed.
 *
 * ## Where the output language comes from now (owner decision 2026-09-23)
 *
 * *"The summarization (both pre-summary and summary) is still in English, by admin configuration
 * OR by default."* Two tiers, and the consultation's declared language is in neither:
 *  1. THIS policy — CONTENT the tenant owns. When an agent's composite instruction SELECTS a
 *     fragment under the platform-reserved key (`OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY`,
 *     `@arcaai/types`), the policy's text owns the language and the live lane states none of its
 *     own;
 *  2. otherwise the PLATFORM DEFAULT — the `consultation.summary.outputLanguage` setting (English),
 *     which the runtime states itself.
 *
 * ## What editing this row does — and does NOT do
 *
 * Every ArcaAI summary agent references this row as an unconditional `instruction.fragments[]`
 * POINTER (TASK-947), never an inlined copy, PINNED to the version this seed creates (TASK-1036
 * W3 — a published agent pins every library prompt it binds). PUBLISH FREEZES THE TEXT:
 * `AgentService` compiles each resolved fragment into `compiledConfig.resolvedPrompt`, and the
 * live lane serves that frozen copy. So approving a new version of this template changes NO note
 * on its own: every one of the 22 agents must be branched, re-pointed at the new version and
 * republished (per tenant, TASK-994) before its notes change.
 *
 * The lever that takes effect at RUNTIME, with no republish, is the platform-default setting — and
 * it only governs agents whose policy fragment is NOT selected.
 *
 * ## Why it is not in `ARCAAI_CLINICAL_TEMPLATE_IDS` / `ARCAAI_CLINICAL_TEMPLATES`
 *
 * That map and those arrays are the CLINICAL CORPUS: 22 department × visit-type bodies plus the
 * pre-summary, each carrying v1/v2/v3 snapshots, each referenced by a `Department` prompt-id
 * column, and all of it pinned by `arcaai-clinical-version-policy.test.ts` (versions are exactly
 * 1–3 and cover every template) and `template-selection-matrix.test.ts` (no dangling id, in both
 * directions). This is a POLICY row with one version and no department axis; folding it into the
 * corpus would either force a false v1/v2/v3 history or make it look like a 23rd clinical body.
 *
 * ## The three clauses, and why each is load-bearing
 *
 * The first states the output language. The second NAMES the conflict it overrides: the clinical
 * corpus says "the section content MUST be in the conversation language" in ~40 places, and a
 * generic "write in English" loses to that specific in-template instruction — the 2026-08-10
 * lesson recorded on the v1-compat summary prompt builder (`summary-prompt.builder.ts`, removed
 * by TASK-1004). (The v3 HEME bodies
 * already say the note is written entirely in English — the historical Malayalam came from the old
 * generated line — but other departments' bodies and the older corpus versions still carry the
 * conversation-language clause.) The third — "Keep the section keys and headings exactly as given,
 * in English" — is the ONLY thing standing between this note and duplicated sections in the
 * client: ALaaS merges a live section onto a held one by exact `documentKey::sectionKey`, or by
 * title SLUG when one identity is generic (`reducer/document.js`). A translated or reworded heading
 * is a different section to that reducer, it inserts a twin, and `orderSections` dedupes on key
 * only — so nothing ever removes it (finding S-4). `live-documentation.operating-frame.task1001.test.ts`
 * pins that the runtime's own default step carries the same two clauses.
 */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID = '71000000-0000-0000-0001-000000000033';

/**
 * The ONE version number the seed creates for the policy row, its `PromptVersion` snapshot and —
 * since TASK-1036 W3 — the pin every agent fragment binding it carries.
 */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER = 1;

/**
 * The fragment key every summary agent references this row under — the PLATFORM-RESERVED
 * `OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY` of `@arcaai/types`, not a seed-local literal. The runtime
 * asks whether a fragment under exactly this key was selected; a seed that spelled it differently
 * would attach a policy the runtime never recognises, and the platform default would be stated
 * beside it. `^[a-z0-9_]{2,48}$` (TASK-947).
 */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY = OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY;

/**
 * The policy body — the ArcaAI tenant's stated opinion: English.
 *
 * It says the same thing the platform default would (English), on purpose: the owner decision is
 * English "by admin configuration OR by default", and this is the configuration half. What it adds
 * over the default is that it is the TENANT'S — editable, and extendable with a conditional sibling
 * — and that it keeps the ArcaAI-specific clinical rule about names and numbers.
 *
 * Deliberately says nothing about who administers it (that is the row's `description`) and names
 * no diagnostic code system (INV-065/066, `icd10-prompt-containment.test.ts`).
 */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT = `OUTPUT LANGUAGE POLICY

Write every section value in English, whatever language was spoken, regardless of any instruction elsewhere in this prompt to write content in the conversation language. A transcript that is in Malayalam, or that switches between Malayalam and English, is understood first and then written up in English; drug names, doses, numbers, units, dates, values and proper names are reproduced exactly, never translated.

Keep the section keys and headings exactly as given, in English. Do not translate, reword or re-order them.${POLICY_ADDITION_SEPARATOR}${POLICY_ADDITION}`;

/** The PromptTemplate row — APPROVED and pinned at its only version, like every other seeded row. */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE = {
  id: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
  tenantId: ARCAAI_TENANT_ID,
  name: 'Output language policy',
  description:
    'The language every ArcaAI summary agent writes its note in, and the rule that section keys and headings stay English. Referenced as an unconditional prompt fragment by all 22 department summary agents. Publishing an agent freezes this text into it, so an approved new version reaches a note only after each agent is republished; the platform default output-language setting is the lever that applies without a republish, to agents that carry no policy.',
  content: ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT,
  category: 'SUMMARY' as PromptTemplateCategory,
  status: 'APPROVED' as PromptTemplateStatus,
  scope: 'TENANT_DEFAULT' as PromptTemplateScope,
  variables: null as Prisma.InputJsonValue | null,
  currentVersionNumber: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER,
  approvedVersionNumber: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER,
  departmentId: null as string | null,
  // NOT tagged `pre-summary`: `findTenantPreSummaryTemplateId` matches a TENANT_DEFAULT row by
  // that tag alone, and a second match would make which pre-summary serves an ordering accident.
  tags: ['arcaai', 'policy', 'output-language'],
};

/** Its single PromptVersion snapshot — the row the resolver actually serves (F-01/F-02). */
export const ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION = {
  id: versionId(ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID),
  tenantId: ARCAAI_TENANT_ID,
  promptTemplateId: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
  versionNumber: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER,
  content: ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT,
  changeReason: 'Initial version — the output-language policy retired out of `operatingFrame()` into tenant-editable content (TASK-1001).',
  changedBy: SYSTEM_USER_ID,
};

/**
 * The fragment an agent attaches to reference this row.
 *
 * PINNED (TASK-1036 W3): a published agent freezes every library prompt it binds and the publish
 * gate refuses an unpinned one (`PROMPT_VERSION_UNPINNED`). The pin is the version this seed creates
 * for the row ({@link ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER}), so it is still ONE shared row
 * the admin edits; a new approved version reaches a note when each agent is republished against it
 * (publish freezes the text — see the block comment above).
 *
 * NO `when`: this is the UNCONDITIONAL policy. A conditional translate-to-X sibling is
 * deliberately NOT seeded — see the note in `29-arcaai-agents-and-workflows.ts`.
 */
export const arcaaiOutputLanguagePolicyFragment = () => ({
  key: ARCAAI_OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY,
  promptTemplateId: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
  promptVersionNumber: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION_NUMBER,
});

/**
 * TASK-1020 OD-5(a) — the SAME-DAY RETURN instruction, an ArcaAI-tenant fragment bound as the THIRD
 * fragment (after `clinical_note`, before the language policy) on the 11 REVISIT summary agents.
 *
 * The revisit bodies assume a weeks-old prior visit ("Last Visit Complaints", "never restate the
 * previous plan"). At a same-day return the afternoon visit IS where the definitive plan and script
 * are made, so this fragment maps onto the EXISTING revisit sections (Investigations Previous vs
 * Current, Treatment Plan, Instructions & Orders) and lifts that restatement rule. No new note
 * shapes (owner decision OD-5(a)).
 *
 * It is CONDITIONAL: `when` is true only when the live/finalize lane says an earlier visit exists
 * today (`trigger.context.same_day_prequel`, produced by L-CARRY). The `has()` guard is deliberate —
 * the bare path raises `no such key` when the flag is absent, which the selector records as a
 * `condition_error`; guarded, an ordinary revisit is a clean `condition_false`. Both placeholders
 * carry `default("")`, so this fragment never adds a REQUIRED variable to the agent's publish
 * projection (`requiredPromptVariables` reads every fragment, conditional ones included).
 *
 * The placeholders read `trigger.context.*`, the SAME root as the `when` — never `context.*`. The
 * `context` alias is the unwrapped kind only for an agent whose frozen schema has exactly one kind
 * keyed `context`; the ArcaAI scribe has several, so on the realtime lane (`{ trigger: { context } }`)
 * `context.same_day_prequel_summary` resolved to nothing and a live replay rendered "The earlier
 * note(s):." while the fragment was selected. `trigger.context.*` resolves on both lanes: realtime
 * publishes the kind there, and the durable interpreter nests the handoff context under it too.
 *
 * Like the language policy it is a POINTER to one shared row (pinned, W3), and it stays OUT
 * of the clinical corpus (22 + 1 rows, v1/v2/v3 each). The `arcaai-same-day-return` slug is a TAG:
 * a fragment key may not contain a hyphen (`^[a-z0-9_]{2,48}$`), so the key is `same_day_return`.
 */
export const ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID = '71000000-0000-0000-0001-000000000034';

/** The ONE version number the seed creates for the row and its snapshot — and the pin on every fragment that binds it (TASK-1036 W3). */
export const ARCAAI_SAME_DAY_RETURN_VERSION_NUMBER = 1;

/** The fragment key — `^[a-z0-9_]{2,48}$` (TASK-947). */
export const ARCAAI_SAME_DAY_RETURN_FRAGMENT_KEY = 'same_day_return';

/** True only when an earlier visit with this patient exists today; absent or false selects nothing. */
export const ARCAAI_SAME_DAY_RETURN_WHEN = 'has(trigger.context.same_day_prequel) && trigger.context.same_day_prequel == true';

export const ARCAAI_SAME_DAY_RETURN_CONTENT = `SAME-DAY RETURN VISIT. This encounter continues an earlier visit with this patient today. The earlier note(s): {{trigger.context.same_day_prequel_summary | default("")}}. Results available now: {{trigger.context.formatted_test_results | default("")}}.
- Document only what is new since the earlier visit today: investigations completed, results with values, units and flags, and symptoms or findings that changed.
- Under "Investigations (Previous vs Current)", Previous is what was ordered or known at the earlier visit today; Current is the results now available.
- Update the assessment/diagnosis in the light of the results; say explicitly when it is unchanged.
- Treatment Plan and Instructions & Orders in this note are the DEFINITIVE plan of care: state the complete medication list (drug, dose, route, frequency, duration) and all follow-up instructions, even where they repeat the earlier visit's provisional plan. This overrides any instruction not to restate the previous plan.
- Do not repeat the earlier visit's history, examination or complaints unless they changed; refer to them as "as documented at the earlier visit today".
- Never invent a result that is not in the conversation or in the results above.`;

export const ARCAAI_SAME_DAY_RETURN_TEMPLATE = {
  id: ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID,
  tenantId: ARCAAI_TENANT_ID,
  name: 'Same-day return visit',
  description:
    'Instructions added to the revisit summary agents when the patient already had an earlier visit today: document only what is new, compare investigations previous vs current, and treat the plan of care in this note as definitive. Selected by the condition on the fragment (trigger.context.same_day_prequel); the revisit agents must be republished for an approved new version to reach a note.',
  content: ARCAAI_SAME_DAY_RETURN_CONTENT,
  category: 'SUMMARY' as PromptTemplateCategory,
  status: 'APPROVED' as PromptTemplateStatus,
  scope: 'TENANT_DEFAULT' as PromptTemplateScope,
  variables: null as Prisma.InputJsonValue | null,
  currentVersionNumber: ARCAAI_SAME_DAY_RETURN_VERSION_NUMBER,
  approvedVersionNumber: ARCAAI_SAME_DAY_RETURN_VERSION_NUMBER,
  departmentId: null as string | null,
  // NOT tagged `pre-summary` (see the language policy row): that tag is how the tenant pre-summary is found.
  tags: ['arcaai', 'arcaai-same-day-return', 'same-day-return', 'revisit'],
};

export const ARCAAI_SAME_DAY_RETURN_VERSION = {
  id: versionId(ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID),
  tenantId: ARCAAI_TENANT_ID,
  promptTemplateId: ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID,
  versionNumber: ARCAAI_SAME_DAY_RETURN_VERSION_NUMBER,
  content: ARCAAI_SAME_DAY_RETURN_CONTENT,
  changeReason: 'Initial version — same-day return visit instruction for the revisit summary agents (TASK-1020 OD-5a).',
  changedBy: SYSTEM_USER_ID,
};

/** The fragment a REVISIT agent attaches: a pointer to the shared row, conditional, pinned (TASK-1036 W3). */
export const arcaaiSameDayReturnFragment = () => ({
  key: ARCAAI_SAME_DAY_RETURN_FRAGMENT_KEY,
  promptTemplateId: ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID,
  promptVersionNumber: ARCAAI_SAME_DAY_RETURN_VERSION_NUMBER,
  when: ARCAAI_SAME_DAY_RETURN_WHEN,
});

/**
 * Seed the ArcaAI clinical prompt library. Runs in Phase 3 AFTER
 * seedPromptTemplate (shares the PromptTemplate / PromptVersion tables) and
 * AFTER seedDepartment (the ArcaAI departments carry the legacy prompt-id
 * columns that reference these rows — plain String columns, no FK). Idempotent
 * upsert-by-id.
 */
export const seedArcaaiClinicalTemplates = async (client: CorePrismaClient) => {
  console.log('Seeding ArcaAI clinical prompt library (Workstream D)...');

  const departments = await client.department.findMany({
    where: {
      tenantId: ARCAAI_TENANT_ID,
      code: { in: ARCAAI_DEPARTMENT_CODES },
    },
    select: { id: true, code: true },
  });
  const persistedDepartmentIdBySeedId = new Map<string, string>();
  for (const department of departments) {
    const seedId = ARCAAI_DEPARTMENT_ID_BY_CODE[department.code as keyof typeof ARCAAI_DEPARTMENT_ID_BY_CODE];
    if (seedId) persistedDepartmentIdBySeedId.set(seedId, department.id);
  }

  const templates = ARCAAI_CLINICAL_TEMPLATES.map((template) => {
    if (!template.departmentId) return template;
    const departmentId = persistedDepartmentIdBySeedId.get(template.departmentId);
    if (!departmentId) {
      throw new Error(`Missing ArcaAI department for seeded department ID ${template.departmentId}`);
    }
    return { ...template, departmentId };
  });

  for (const template of templates) {
    const { variables, ...rest } = template;
    const data = {
      ...rest,
      ...(variables != null ? { variables } : {}),
    };
    await client.promptTemplate.upsert({
      where: { id: template.id },
      update: data,
      create: data,
    });
  }
  console.log(`Seeded ${ARCAAI_CLINICAL_TEMPLATES.length} ArcaAI clinical prompt templates`);

  for (const version of ARCAAI_CLINICAL_VERSIONS) {
    await client.promptVersion.upsert({
      where: { id: version.id },
      update: version,
      create: version,
    });
  }
  console.log(`Seeded ${ARCAAI_CLINICAL_VERSIONS.length} ArcaAI clinical prompt versions`);

  // TASK-1001 — the output-language policy, written beside the corpus but NOT part of it (see the
  // block comment above the constant). One template, one version, no department axis.
  const { variables: policyVariables, ...policyRest } = ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE;
  const policyData = { ...policyRest, ...(policyVariables != null ? { variables: policyVariables } : {}) };
  await client.promptTemplate.upsert({
    where: { id: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID },
    update: policyData,
    create: policyData,
  });
  await client.promptVersion.upsert({
    where: { id: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION.id },
    update: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION,
    create: ARCAAI_OUTPUT_LANGUAGE_POLICY_VERSION,
  });
  console.log('Seeded the ArcaAI output-language policy template (1 template, 1 version)');

  // TASK-1020 — the same-day-return fragment body, likewise beside the corpus and not part of it.
  const { variables: sameDayVariables, ...sameDayRest } = ARCAAI_SAME_DAY_RETURN_TEMPLATE;
  const sameDayData = { ...sameDayRest, ...(sameDayVariables != null ? { variables: sameDayVariables } : {}) };
  await client.promptTemplate.upsert({
    where: { id: ARCAAI_SAME_DAY_RETURN_TEMPLATE_ID },
    update: sameDayData,
    create: sameDayData,
  });
  await client.promptVersion.upsert({
    where: { id: ARCAAI_SAME_DAY_RETURN_VERSION.id },
    update: ARCAAI_SAME_DAY_RETURN_VERSION,
    create: ARCAAI_SAME_DAY_RETURN_VERSION,
  });
  console.log('Seeded the ArcaAI same-day-return template (1 template, 1 version)');
};
