// Environment is loaded by the parent module or dotenv-cli
// No need to import dotenv/config here as it would override test env vars
// eslint-disable-next-line no-restricted-imports -- allow-list: seed scripts legitimately bypass tenant-scope
import { getPlatformAdminPrismaClient_Unscoped } from '../../../client';
import { getNodeEnv } from '../../../env';
import { seedPolicy } from './01-policy';
import { describeApiKeySeedingSkip, seedApiKey, shouldSeedApiKeys } from './02-apikey';
import { seedRole } from './03-role';
import { seedDepartment } from './04-department';
import { seedTenant, seedTenantFrontendConfig } from './05-tenant';
import { seedTenantBucket } from './05a-tenant-bucket';
import { provisionTenantBuckets } from './05b-tenant-bucket-provision';
import { seedPlatformStorageConfig } from './05c-platform-storage-config';
import { DEFAULT_AI_MODELS, seedAiModelRegistry } from './06-ai-models';
import { seedStt } from './06-stt';
import { seedPromptTemplate } from './07-prompt-template';
import { seedArcaaiClinicalTemplates } from './07b-arcaai-clinical-templates';
import { seedAgentGoldenLibrary } from './07a-agent-golden-library';
import { seedLiveAgentDefaults } from './07c-live-agent-defaults';
import { seedDeptFreePreSummaryDefault } from './07d-dept-free-pre-summary-default';
import { seedConsultationNoteContextSchema } from './07e-consultation-note-context-schema';
import { seedDefaultIoContextSchema } from './07h-default-io-context-schema';
import { seedArcaaiTwoContextSchemas } from './07g-arcaai-two-schemas';
import { seedDnaWritingStyle } from './08-dna-writing-style';
import { seedConsultation } from './09-consultation';
import { seedAuditLog } from './10-audit-log';
import { seedGlobalSetting } from './11-global-setting';
import { seedPlatformKnobSettings } from './11a-platform-knob-settings';
import { seedTenantAllowedOrigins } from './11b-tenant-allowed-origins';
import { seedConsultationGateSettings } from './11c-consultation-gate-settings';
import { seedSttDiarizationDefaultSetting } from './11d-stt-diarization-default-setting';
import { seedConsultationSummaryTriggerSetting } from './11e-consultation-summary-trigger-setting';
import { seedInferenceEgressSetting } from './11f-inference-egress-setting';
import { seedRateLimitSettings } from './12-rate-limit-settings';
import { seedHarnessPolicy } from './13-harness-policy';
import { seedEntitlements } from './15-entitlements';
import { seedAiRoutingPolicy } from './16-ai-routing-policy';
import { seedGuardrailAvailability } from './18-guardrail-availability';
import { seedAiProviderConnection } from './17-ai-provider-connection';
import { linkBuiltInModelsToEngines, seedInferenceEngines } from './17a-inference-engine';
import { seedAiPriceBook } from './20-ai-price-book';
import { seedConsentGrant } from './22-consent-grant';
import { seedAgents, seedGlobalPlaygroundOnlyAgents } from './25-agents';
import { seedTenantReferenceSets } from './26-tenant-reference-set';
import { seedDocumentTemplateLibrary } from './27-document-template-library';
import { seedWorkflowLibrary } from './28-workflow-library';
import { seedArcaaiAgentsAndWorkflows } from './29-arcaai-agents-and-workflows';
import { seedArcaaiUatIdentities, seedArcaaiUatTenant } from './30a-arcaai-uat-tenant';
import { seedArcaaiUatContent, seedArcaaiUatContextSchema } from './30b-arcaai-uat-content';
import { seedArcaaiUatAgentsAndWorkflows } from './30c-arcaai-uat-agents-and-workflows';
import { seedUser } from './91-user';
import { seedBootstrapAdmin } from './92-bootstrap-admin';
import { seedBootstrapTenantAdmin } from './93-bootstrap-tenant-admin';
import { seedServiceAccount } from './94-service-account';
import { resolveSeedMode, isPhaseEnabled } from './seed-mode';

/**
 * Database Seed Script
 *
 * Seeds the database with initial data for the HOPE platform.
 * Execution order respects foreign key dependencies.
 *
 * FK dependency analysis:
 *   - PromptTemplate.departmentId → Department (hard FK)
 *   - Department.preSummaryPromptId / newPatientPromptId / revisitPromptId → plain String (no FK)
 *   - RolePolicy → Role + Policy
 *   - UserRoleAssignment → User + Role + Tenant
 *   - ApiKey → User + Tenant
 *   - Consultation → User + Department + Tenant
 *   - DnaWritingStyleReport → User + Tenant
 *   - AuditLog → everything
 *
 * Phase 1 — Independent entities (no FK deps):
 *   1. Policies
 *   2. Tenants
 *
 * Phase 2 — Depends on Phase 1:
 *   3. Roles (needs policies)
 *   4. Departments (needs tenants; prompt ID columns are plain strings, no FK)
 *   5. STT (no FK deps)
 *
 * Phase 3 — Depends on Phase 2:
 *   6. Prompt Templates (needs departments via departmentId FK)
 *
 * Phase 4 — Depends on Phase 3:
 *   7. Users (needs roles, tenants, departments)
 *   8. API Keys (needs users)
 *   9. Global Settings (needs tenants)
 *
 * Phase 5 — Depends on Phase 4:
 *  10. DNA Writing Style (needs users, departments, prompts)
 *  11. Consultations (needs users, departments)
 *
 * Phase 6 — Depends on everything:
 *  12. Audit Log
 */
export const seed = async () => {
  // Seeding is OPT-IN via RUN_SEED and defaults to "none". This
  // resolves BEFORE a client is created, so `RUN_SEED` unset means the seed
  // opens no connection and writes nothing. `resolveSeedMode` throws rather
  // than guessing — see `seed-mode.ts` for why permission is never inferred
  // from an absent NODE_ENV.
  const mode = resolveSeedMode();

  if (mode === 'none') {
    console.log(
      'Skipping database seeding: RUN_SEED is unset or "none". ' +
        'Set RUN_SEED="safe" for platform configuration, or RUN_SEED="all" in development/test.',
    );
    return;
  }

  const client = getPlatformAdminPrismaClient_Unscoped();

  // Demo API keys embed raw secrets + ACTIVE, broadly-scoped keys. In `safe`
  // mode the phase is skipped outright; `shouldSeedApiKeys` (02-apikey) remains
  // the second, independent guard inside that step.
  const seedEnv = getNodeEnv();
  const SEED_DEMO_DATA = isPhaseEnabled('02-apikey', mode) && shouldSeedApiKeys(seedEnv);

  try {
    console.log(`Seed mode: ${mode}\n`);
    console.log('Starting database seeding...\n');

    // Phase 1: Independent entities
    await seedPolicy(client);
    console.log('');
    await seedTenant(client);
    console.log('');
    // Per-tenant frontend pipeline defaults (needs tenants).
    await seedTenantFrontendConfig(client);
    console.log('');
    await seedTenantBucket(client);
    console.log('');
    // TASK-1140 — the ArcaAI UAT tenant, its buckets and departments. Before bucket provisioning so
    // its buckets are created with the rest. One customer tenant's rows, so excluded from `safe`.
    if (isPhaseEnabled('30a-arcaai-uat-tenant', mode)) {
      await seedArcaaiUatTenant(client);
      console.log('');
    }
    await provisionTenantBuckets(client);
    console.log('');
    // The SYSTEM-tenant platform storage default — the third
    // tier of `bucket row → tenant default → SYSTEM default → env`. Depends
    // only on the reserved SYSTEM tenant (seedTenant, above); CREATE-ONLY, so a
    // re-seed never reverts a super admin's edit.
    await seedPlatformStorageConfig(client);
    console.log('');

    // Phase 2: Depends on Phase 1
    await seedRole(client);
    console.log('');
    await seedDepartment(client);
    console.log('');
    // The SYSTEM-only AI model catalogue (TASK-860).
    await seedAiModelRegistry(client);
    console.log('');
    // STT Global Settings only. The `AsrPipeline` seed half and the SYSTEM
    // `TenantSttConfig` platform-default row are GONE (TASK-861, step 11): the
    // deprecated tables get no rows; transcription is the `platform-transcription`
    // ASR Agent (`25-agents.ts`), resolved by the gateway into a `ResolvedAsrSpec`.
    await seedStt(client);
    console.log('');
    // SYSTEM HarnessPolicy TEXT default (+ WORM audit).
    // Depends only on the reserved SYSTEM tenant (Phase 1).
    await seedHarnessPolicy(client);
    console.log('');
    // TASK-861: `14-pipeline-policy.ts` is GONE. `PipelinePolicy` is deprecated
    // (removed in R4); its toggles become `enabled` flags on the nodes of the
    // assigned workflow (`WorkflowAssignment`, TASK-864). No rows are seeded.
    // TASK-862: `16-ai-task-default.ts` and `18-ai-runtime-profile.ts` are
    // GONE. The task defaults live in `AiRoutingPolicy` (the SYSTEM election is
    // written from the model registry — TASK-860); the runtime-profile
    // ceilings moved onto `AiProviderConnection` and hyper-parameters onto the
    // Agent (TASK-863).
    //
    // SYSTEM config-plane rows. Seed-authoritative Day-1: the built-in-local
    // llm connections (lm-studio/built-in/vllm/llama-cpp) seed ENABLED, so
    // `resolveConnection('llm', …)` returns the SYSTEM row and env is a pure
    // fallback; cloud-BYO rows stay inert until a tenant brings a key.
    await seedAiProviderConnection(client);
    console.log('');
    // TASK-1188 P2-OD-2 — the SYSTEM engine registry: one engine per deployed built-in that owns a
    // SYSTEM self-hosted connection (seeded just above). CREATE-ONLY.
    await seedInferenceEngines(client);
    console.log('');
    // TASK-1188 P3-OD-4/5 — declare the built-in stt / tts / nlp models on their engines' connections
    // (needs the catalogue above and the engines just seeded), so the engine gate covers them.
    await linkBuiltInModelsToEngines(client, DEFAULT_AI_MODELS);
    console.log('');
    // SYSTEM elected task defaults on `AiRoutingPolicy` (TASK-862 — replaces the
    // retired `AiTaskDefault` seed). CREATE-ONLY; needs the AiModel catalog
    // (seedAiModelRegistry above) because the election binds the model by FK.
    await seedAiRoutingPolicy(client);
    console.log('');
    // TASK-886 — the SYSTEM guardrail AVAILABILITY row: WHICH screening
    // policies apply. Every tenant inherits it on absence, so a cold database
    // screens with the full declared set from day 1. CREATE-ONLY.
    await seedGuardrailAvailability(client);
    console.log('');

    // Phase 3: Depends on Phase 2 (PromptTemplate.departmentId → Department)
    await seedPromptTemplate(client);
    console.log('');
    // ArcaAI clinical prompt library: the 7 ArcaAI
    // clinical departments' per-visit-type summary templates + a shared
    // pre-summary, all APPROVED and owned by the ArcaAI tenant. The ArcaAI
    // departments (04-department) reference these via their legacy prompt-id
    // columns. (A parallel set of per-visit-type `DepartmentAgent` bindings
    // pointed at exactly the same 14 templates until retired them.)
    await seedArcaaiClinicalTemplates(client);
    console.log('');
    // SYSTEM live-summarization default: one SYSTEM-tenant
    // PromptTemplate + v1 version whose content is byte-identical to the live
    // loop's in-code constants, so the live chain's SYSTEM-default tier and its
    // code-default fail-open tier serve the same bytes. Readable from every
    // tenant's CLS because PromptTemplate/PromptVersion joined
    // SYSTEM_SHARED_READ_MODELS in the same change (B-12 fold-in).
    await seedLiveAgentDefaults(client);
    console.log('');
    // SYSTEM department-free pre-summary default (/ OD-1b / RF-1):
    // one SYSTEM-tenant PromptTemplate + v1 version, native-only fork of the
    // v1-parity pre-summary body with no {current_department}/{visit_type}
    // placeholder. Resolved directly by SYSTEM_DEFAULTS.deptFreePreSummaryPromptId
    // when a native caller passes preSummaryVariant: 'dept-free'; the v1-compat
    // surface never requests this variant (RF-1 wire contract).
    await seedDeptFreePreSummaryDefault(client);
    console.log('');
    // Golden Prompt Library: SYSTEM golden departments + APPROVED prompt
    // templates + their v1 version snapshots. (It also seeded one default agent
    // per department and two fixture tenants' locked clones until
    // retired `DepartmentAgent`.) Idempotent upsert-by-id.
    await seedAgentGoldenLibrary(client);
    console.log('');
    // TASK-930 §8.2 — the ONE trigger context schema, `consultation_note_context`: the day-1
    // item kinds plus the clinical prompt fields, Global-authored + SYSTEM-promoted, the tenant
    // DEFAULT (what makes `LoopConfigService` resolve `enabled: true` on a fresh install). ArcaAI
    // receives it through phase 26. CREATE-ONLY.
    await seedConsultationNoteContextSchema(client);
    console.log('');
    // TASK-1036 — the platform default I/O schema `default_io` (message + documents + images in,
    // text out), same authoring/promotion shape, NOT a tenant default. Phase 26 clones it. CREATE-ONLY.
    await seedDefaultIoContextSchema(client);
    console.log('');

    // Phase 4: Depends on Phase 3
    // Demo accounts (*@example.com) with a documented default password. In
    //  mode NO users are seeded — a production bootstrap must provision
    // its own first admin rather than inherit a known credential.
    if (isPhaseEnabled('91-user', mode)) {
      await seedUser(client);
      console.log('');
    }
    // the env-driven first SUPER_ADMIN. Runs in EVERY seeding mode
    // (deliberately NOT on the `safe` deny-list): `91-user` is skipped in
    // `safe`, which left a production bootstrap with zero users and therefore
    // no way to log in. No-op unless BOOTSTRAP_SUPER_ADMIN_EMAIL +
    // _PASSWORD are set; CREATE-ONLY, so a re-seed never resets a rotated
    // credential. Ordered after seedUser so a `username` collision with a demo
    // account is detected rather than raced.
    await seedBootstrapAdmin(client);
    console.log('');
    // the env-driven first TENANT_ADMIN, for the same reason and in
    // every seeding mode: `91-user` is skipped in `safe`, which left the fully
    // configured ArcaAI tenant with nobody able to administer it. No-op unless
    // BOOTSTRAP_TENANT_ADMIN_EMAIL + _PASSWORD are set; CREATE-ONLY. Ordered
    // after `seedBootstrapAdmin` so a username collision between the two
    // bootstrap accounts is detected in a deterministic order.
    await seedBootstrapTenantAdmin(client);
    console.log('');
    // the ArcaAI tenant's machine identity ( credential
    // class). Runs in EVERY seeding mode: outside development/test the row is
    // seeded INERT (a verifier with no preimage) and becomes usable through
    // `POST /admin/service-accounts/:id/rotate`, so no secret ever reaches a
    // production seed path. Needs tenants (Phase 1); no user FK — a service
    // account is not a delegation of a person.
    await seedServiceAccount(client);
    console.log('');
    // TASK-1140 — the UAT tenant's admin, clinicians and ALaaS machine identity. Needs roles and
    // departments; the same dev/test secret gate as `seedServiceAccount`.
    if (isPhaseEnabled('30a-arcaai-uat-tenant', mode)) {
      await seedArcaaiUatIdentities(client);
      console.log('');
    }
    // API-key fixtures embed raw demo secrets; only seed in dev/test.
    if (SEED_DEMO_DATA) {
      await seedApiKey(client);
    } else {
      // `SEED_DEMO_DATA` has TWO independent causes (see its definition above),
      // and reporting only the NODE_ENV one sent operators down the wrong path:
      // with `RUN_SEED=safe` and `NODE_ENV=development` the old message asserted
      // that NODE_ENV was not development, which is simply false.
      console.warn(
        `⚠️  Skipping API-key seeding: ${describeApiKeySeedingSkip(mode, seedEnv)}. ` +
          'Demo API-key fixtures contain raw secrets and are never seeded outside local dev/test.',
      );
    }
    console.log('');
    await seedGlobalSetting(client);
    console.log('');
    // Platform-knob rows for the env keys moved into the
    // `global-kv` tier, seeded at today's env values so behaviour is identical.
    await seedPlatformKnobSettings(client);
    console.log('');
    // The two consultation-pipeline kill-switches, turned ON for day 1
    // . Descriptor defaults stay OFF — the registry refuses to
    // assemble a kill-switch that defaults ON — so the seeded ROW is what
    // enables them, and `defaultValue` stays at the fail-safe.
    await seedConsultationGateSettings(client);
    console.log('');
    // TASK-1048 (OD-2) — the platform default speaker-embedding model. Model SELECTION, so its
    // descriptor fails closed with no code default: this SYSTEM row IS the platform value.
    await seedSttDiarizationDefaultSetting(client);
    console.log('');
    // TASK-1101 (OD-1) — platform default of `consultation.summaryTrigger` = 'manual'; no tenant rows.
    await seedConsultationSummaryTriggerSetting(client);
    console.log('');
    // TASK-1150 — fail-closed key, so its empty platform list must exist as a row.
    await seedInferenceEgressSetting(client);
    console.log('');
    // `seedTtsEngineFlagSettings` ran here — five `GlobalSetting` rows for the tts
    // provider/engine enable flags. TASK-879 removed it: "may this engine serve"
    // is exactly what an `AiProviderConnection` row's three-state `enabled` says,
    // so the five keys became five SYSTEM connection rows in
    // `17-ai-provider-connection.ts` (kokoro ON for the same keyless-readiness
    // reason the old comment gave, the rest OFF). Two control surfaces for one
    // fact is how they disagree.

    // Day-1 browser origins permitted to call the gateway, owned by the SYSTEM
    // tenant. Must be seeded BEFORE the production catch-all is closed
    // an empty registry plus a closed catch-all locks every
    // browser app out.
    await seedTenantAllowedOrigins(client);
    console.log('');
    // Platform-wide rate-limit config (single-tenant rows).
    await seedRateLimitSettings(client);
    console.log('');
    // Plan entitlement matrix + enforcement kill-switch (OFF).
    await seedEntitlements(client);
    console.log('');
    // AI rate card, both planes. SYSTEM-tenant rows only, all
    // prices PLACEHOLDER. Ordered after the entitlement matrix because the SELL
    // PLAN_FEE rows are keyed by the same `TenantPlan` values that matrix
    // defines, and CREATE-ONLY like it.
    await seedAiPriceBook(client);
    console.log('');
    // TASK-930 §8.3 — the Agents: Global AUTHORS five, SYSTEM carries the IDENTICAL five as the
    // promoted copy (provenance → Global), each tenant with one TENANT assignment per task. Model
    // rows resolve by slug, so this runs AFTER the catalogue (06) and the templates (07*) it
    // binds; a spec whose model/template is missing is skipped, never seeded broken.
    if (isPhaseEnabled('25-agents', mode)) {
      await seedAgents(client);
      console.log('');
      // TASK-1010 (OD-12) — the Global playground's vLLM spike agent: never promoted, never
      // assigned, reachable only by its `agentSlug`. After `seedAgents` because it binds a
      // SYSTEM model row by slug the same way.
      await seedGlobalPlaygroundOnlyAgents(client);
      console.log('');
    }
    // TASK-930 §8.4 — the core-palette workflow library (Global + SYSTEM): the consultation
    // workflow and the summarization reference workflow, PUBLISHED, plus each tenant's TENANT
    // assignment. Runs AFTER the agents (the graphs reference them by slug) and the context
    // schema (the trigger references it by row id). Platform configuration: every mode.
    await seedWorkflowLibrary(client);
    console.log('');
    // TASK-930 §8.5 — ArcaAI: 22 department × visit-type agents, 11 department workflows, the
    // DEPARTMENT assignments and the TENANT default. One customer tenant's content — excluded
    // from `safe`. Runs BEFORE phase 26 so ArcaAI's own TENANT default is what the copier finds.
    if (isPhaseEnabled('29-arcaai-agents-and-workflows', mode)) {
      await seedArcaaiAgentsAndWorkflows(client);
      console.log('');
    }
    // TASK-1140 — the UAT tenant's prompts, document templates, agents and workflows. Before phase
    // 26 for the same reason as phase 29: the copier skips what the tenant already owns.
    if (isPhaseEnabled('30b-arcaai-uat-content', mode)) {
      await seedArcaaiUatContent(client);
      console.log('');
    }
    if (isPhaseEnabled('30c-arcaai-uat-agents-and-workflows', mode)) {
      await seedArcaaiUatAgentsAndWorkflows(client);
      console.log('');
    }

    // TASK-891 (Lane D / W6) — the platform DOCUMENT-TEMPLATE reference library: two
    // SYSTEM-tenant `DocumentTemplate` rows (new-visit / revisit case-note SHAPES, section
    // lists ported from the signed-off department x visit-type prompt corpus). SOURCE CONTENT
    // only — the per-tenant copy belongs to phase 26 below, which is the seed's single
    // provisioning entry point. Runs in EVERY seeding mode: the SYSTEM rows are platform
    // configuration. Ordered BEFORE 26 because 26 reads these rows out of the database.
    await seedDocumentTemplateLibrary(client);
    console.log('');

    // TASK-890 §3.4 — provision every non-SYSTEM tenant with the platform REFERENCE SET
    // (context schemas, prompt templates, agents, their TENANT assignments, the document
    // templates seeded just above, and — TASK-930 §6.3 — the workflow library and its TENANT
    // assignments). It runs LAST among the content phases because it copies
    // what they seeded, and it must run at all because the seeded tenants are written directly
    // rather than through `TenantService.create`: after L13 step v nothing widens a CONTENT
    // read to SYSTEM, so an unprovisioned tenant fails closed on its first consultation.
    // Create-only and idempotent.
    if (isPhaseEnabled('26-tenant-reference-set', mode)) {
      await seedTenantReferenceSets(client);
      console.log('');
    }

    // TASK-951 (R1 / D-10) — ArcaAI's TWO consultation context schemas:
    // `arcaai_realtime_transcription` (bound by the tenant's standalone SPEECH_TO_TEXT agent) and
    // `arcaai_consultation_scribe` (the TENANT default; the 11 ArcaAI consultation workflows
    // trigger on it). Runs AFTER phase 26 on purpose: the retirement half demotes ArcaAI's CLONE
    // of `consultation_note_context`, which phase 26 is what creates. One customer tenant's
    // content, so excluded from `safe` exactly as `29-arcaai-agents-and-workflows` is.
    if (isPhaseEnabled('07g-arcaai-two-schemas', mode)) {
      await seedArcaaiTwoContextSchemas(client);
      console.log('');
    }
    // TASK-1140 — after phase 26 for the same reason as 07g: making `alaasv3_consultation` the
    // tenant default demotes the clone phase 26 creates.
    if (isPhaseEnabled('30b-arcaai-uat-content', mode)) {
      await seedArcaaiUatContextSchema(client);
      console.log('');
    }

    // Phase 5: Depends on Phase 4 — synthetic clinician writing samples and
    // synthetic, Vault-encrypted PHI. Never outside development/test.
    if (isPhaseEnabled('08-dna-writing-style', mode)) {
      await seedDnaWritingStyle(client);
      console.log('');
    }
    if (isPhaseEnabled('09-consultation', mode)) {
      await seedConsultation(client);
      console.log('');
      // (consent-abac Phase 6): EXTERNAL_TOOL_LOOKUP/STYLE_LEARNING/
      // QUALITY_REVIEW grants for the demo patients above. Gated on the SAME
      // phase (not its own) — these rows exist only to make the just-seeded
      // synthetic patients usable, so they carry the same "never outside
      // development/test" posture as seedConsultation itself.
      await seedConsentGrant(client);
      console.log('');
    }

    // Phase 6: Depends on everything. Fabricated rows in the HIPAA audit trail,
    // written with a real `update:` payload — every run overwrote them.
    if (isPhaseEnabled('10-audit-log', mode)) {
      await seedAuditLog(client);
      console.log('');
    }

    console.log('Database seeding completed successfully!');
  } catch (error) {
    console.error('Error during database seeding:', error);
    throw error;
  } finally {
    await client.$disconnect();
  }
};
