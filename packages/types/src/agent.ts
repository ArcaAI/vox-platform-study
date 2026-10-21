/**
 * TASK-863 — the resolved-agent contract shared by the gateway (standalone
 * invocation, STT sessions — TASK-861), the harness `core.agent` activity
 * (TASK-864, over `GET /internal/agents/resolve`) and the SDKs (TASK-865).
 *
 * `AgentResolverService.resolve()` in `@arcaai/applications` is the ONE
 * producer; every field is a fully resolved REFERENCE plus what a runtime
 * needs to act on it — never a credential. Provider credentials travel as a
 * `providerOverride` wire entry whose `api_key` the gateway decrypts only for
 * the hop to the Python service.
 */

import type { AiModelAsrProfile } from './asr-model-profile.js';

export type AgentTask = 'SPEECH_TO_TEXT' | 'TEXT_GENERATION' | 'TEXT_TO_SPEECH' | 'NAMED_ENTITY_RECOGNITION';

/** Which tier supplied the provider credential — decides BYOK vs CLOUD metering (derived, never stamped). */
export type AgentFundingTier = 'tenant' | 'platform';

/**
 * The role a resolved model plays in the agent's chain.
 *
 * TASK-880 added `endpointing`, which TASK-877 shipped on the ASR wire
 * (`ASR_SPEC_MODEL_ROLES`) and in the committed contract fixture without ever
 * declaring here — so the one role a `ResolvedAgent` could legitimately carry was
 * the one this union rejected.
 */
export type ResolvedAgentModelRole = 'primary' | 'fallback' | 'vad' | 'denoise' | 'embedding' | 'punctuation' | 'endpointing';

/**
 * The `AiModel._metadata` facts a RUNTIME needs, narrowed to what it may act on.
 *
 * TASK-880 — model-coupled geometry stops being a platform settings key and becomes a
 * property of the row that owns it, so the fallback engine gets ITS OWN numbers instead of
 * the primary's. Only the declared members travel; the rest of `_metadata` (voice
 * catalogues, label taxonomies, hub artifacts) is for other planes and is never forwarded.
 */
export interface ResolvedAgentModelMetadata {
  /**
   * The ASR decode profile the row carries — TASK-880's two window members, widened by
   * TASK-934 into the full `AiModelAsrProfile` (decode knobs + priming prompt) so the
   * parameters a fine-tune was MEASURED with travel with its weights.
   *
   * Declared here as the profile TYPE and nowhere else: `buildResolvedAsrSpec` reads it
   * through `parseAiModelAsrProfile`, which is the range/unknown-key gate, because the
   * underlying `_metadata` is admin-editable JSON and this interface is only a claim.
   */
  asr?: AiModelAsrProfile;
  /**
   * Speaker-embedding geometry. `dimension` is the vector width the row emits, and it must
   * match the deployed `UserVoiceProfile.embedding` column or every enrollment fails — which
   * is why `buildResolvedAsrSpec` REFUSES a mismatch rather than shipping a spec that cannot
   * enroll (TASK-880; the defect TASK-877 recorded and deferred).
   */
  embedding?: { dimension?: number };
}

export interface ResolvedAgentModel {
  role: ResolvedAgentModelRole;
  /** Chain position for `fallback` roles (0 = first fallback); `undefined` otherwise. */
  priority?: number;
  slug: string;
  sourceUri: string;
  sourceRevision: string | null;
  /**
   * Where the weights are, for a service that loads them itself.
   *
   * DERIVED (TASK-890 §3.11), never a stored column: `/mnt/models-bucket/` +
   * `AiModel.bucketPrefix` [+ `primaryObject`], computed by `derivedLocalPath`
   * at resolve time. `null` when the row has no bucket identity, which is the
   * signal for the consumer to fall back to `sourceUri` scheme dispatch. The
   * WIRE contract is unchanged — `apps/stt` still reads `local_path` as the
   * highest-precedence weight location.
   */
  localPath: string | null;
  /**
   * The provider-native id that goes ON THE WIRE for a vendor/engine call
   * (`AiModel.wireModelId`), as opposed to `sourceUri`, which is the row's
   * LOCATOR (HF repo, `s3://`). Null on a row that has not declared one yet.
   */
  wireModelId: string | null;
  checksum: string | null;
  format: string;
  /**
   * `AiModel.libraryName` — the Hugging Face `library_name` facet and, since
   * TASK-860, THE loader-selection field (`format` beside it is descriptive).
   *
   * TASK-944 (B2): optional so every existing construction site keeps compiling
   * and a consumer that predates it is unaffected; `toResolvedModel` always sets
   * it from the NOT NULL column, so a production spec always carries it. Absent
   * means the sender predates the field, and `apps/stt` falls back to `format` —
   * which is the pre-TASK-860 key that could not tell a pyannote checkpoint from
   * a transformers one, because both are `PYTORCH`.
   */
  libraryName?: string;
  computeType: string | null;
  provider: string | null;
  /**
   * `AiModel.deploymentKind` (`SELF_HOSTED` | `CLOUD` | `BYOK`) — what decides the provider's
   * egress LOCALITY on a text call (`SELF_HOSTED` => local, otherwise cloud). ADDITIVE-OPTIONAL and
   * omitted when unknown: a consumer that predates it falls back to the provider-name rule, and
   * `apps/text` treats an unstamped provider as cloud.
   */
  deploymentKind?: string;
  /** The tenant that OWNS the registry row (SYSTEM for the platform catalogue). */
  tenantId: string;
  /**
   * TASK-958 D-3 — the `AiProviderConnection` this row was DECLARED on ("the model
   * row names the connection"), the FK TASK-890 already wrote at declaration time.
   *
   * It is the binding a tenant admin actually makes: a tenant may hold several
   * connections for one `(service, provider)`, so the provider NAME names a GROUP
   * of accounts and can no longer select a credential. Present ⇒ THAT connection
   * serves or the candidate fails closed; `null`/absent ⇒ a SYSTEM catalogue row,
   * which resolves through the tenant's DEFAULT connection exactly as before.
   *
   * ADDITIVE-OPTIONAL, and omitted rather than nulled by `AgentResolverService`:
   * this shape crosses the wire to the harness (`GET /internal/agents/resolve`),
   * so a field one half has not learned yet has to be able to be missing.
   */
  sourceConnectionId?: string | null;
  /** The narrow `AiModel._metadata` slice a runtime may act on; absent when the row declares none. */
  metaData?: ResolvedAgentModelMetadata | null;
}

/**
 * The per-provider wire entry the Python services already accept under
 * `provider_overrides` (`ProviderOverrideEntry` in `@arcaai/applications`).
 * `api_key` is the DECRYPTED credential and must never be persisted or logged.
 */
export interface ResolvedAgentProviderOverride {
  provider: string;
  api_key: string;
  funding: AgentFundingTier;
  base_url?: string;
  region?: string;
  api_version?: string;
  deployment_name?: string;
  [extra: string]: string | undefined;
}

/**
 * TASK-947 — one fragment of a composite instruction, frozen at publish. `when` is the authored
 * CEL condition (`null` = always included), evaluated at render time over the same scope the
 * content renders against.
 */
export interface AgentCompiledPromptFragment {
  key: string;
  source: 'template' | 'inline';
  promptTemplateId?: string;
  promptVersionNumber?: number;
  content: string;
  when: string | null;
  /**
   * TASK-1039 — the template version's variable DECLARATIONS, frozen beside its content at publish
   * (a `template` fragment only). ADDITIVE-OPTIONAL: absent on an artifact frozen before the field existed.
   */
  variables?: AgentPromptVariableDeclaration[];
}

/**
 * TASK-1039 — one prompt variable DECLARATION, as `PromptVersion.variables` stores it and as the
 * published agent now carries it on `resolvedPrompt`. The shape mirrors `PromptVariableDeclaration`
 * in `@arcaai/workflow-contract` (this package cannot import it); a client reads it to build an
 * input form — which variable is required, which is optional (renders empty), what it defaults to.
 */
export interface AgentPromptVariableDeclaration {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'json';
  required: boolean;
  /** Used when the variable is absent, whatever `required` says. */
  default?: string;
  description?: string;
  /** Where a value comes from when the caller sends none: a `context` path, or a `static` value. */
  source?: { kind: 'context' | 'static'; path?: string };
}

/**
 * TASK-1001 (owner decision 2026-09-23) — the PLATFORM-RESERVED fragment key under which a tenant
 * states its note OUTPUT-LANGUAGE policy in a composite instruction.
 *
 * Reserved because the RUNTIME reads it, not just the author: when a fragment with this key is
 * SELECTED for a generation (present and, if it carries a `when`, that condition held), the
 * tenant's policy owns the language the note is written in and the live lane states none of its
 * own. When it is not selected, the lane states the platform default
 * (`consultation.summary.outputLanguage`, English unless a platform admin changes it).
 *
 * Declared HERE because this is the one package both halves can read: the seed
 * (`packages/database`, which depends only on `@arcaai/types` — the `API_KEY_SCOPE_PRESETS`
 * precedent) attaches it to the ArcaAI department agents, and `packages/applications` asks whether
 * it was selected. A second spelling on either side would be a policy the runtime never sees.
 * Satisfies the fragment-key grammar `^[a-z0-9_]{2,48}$` (`AGENT_PROMPT_FRAGMENT_KEY_PATTERN`).
 */
export const OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY = 'output_language_policy';

/**
 * What `compiledConfig` carries once published — the fully resolved references
 * the runtime consumes. Stamped by `AgentService.publish`, never from a DTO.
 */
export interface AgentCompiledConfig {
  task: AgentTask;
  /**
   * `AiProviderConnection.service` the credential resolves under (`stt` | `llm` | `tts`).
   *
   * TASK-930 — `null` for a NAMED_ENTITY_RECOGNITION agent (and for any model whose registry
   * task type maps to no provider service): token classification is served by `apps/nlp` from
   * platform-hosted weights, so there is no credential tier to resolve and a runtime must SKIP
   * the provider-override lookup rather than pick a service that does not apply.
   */
  service: 'stt' | 'llm' | 'tts' | null;
  model: { id: string; slug: string; provider: string | null; taskType: string };
  fallbacks: Array<{ priority: number; id: string; slug: string; provider: string | null }>;
  instruction: Record<string, unknown> | null;
  /**
   * The resolved prompt text when the instruction is template-bound (pinned version), else the
   * inline system prompt — or, since TASK-947, the COMPOSITE: every fragment's content frozen at
   * publish beside its authored `when`, with `content` holding the STATIC PROJECTION (the
   * unconditional fragments joined) so a reader that predates fragments still serves the base
   * prompt (OD-3). The selection + render algorithm is `composePrompt` in
   * `@arcaai/workflow-contract`, mirrored by the harness and pinned by
   * `tests/contracts/prompt-composition.fixture.json`.
   */
  resolvedPrompt:
    | {
        source: 'template';
        promptTemplateId: string;
        promptVersionNumber: number;
        content: string;
        /**
         * TASK-1039 — the pinned version's variable declarations, frozen at publish. ADDITIVE-OPTIONAL:
         * absent on an artifact frozen before the field existed. (A `composite` prompt carries them per
         * fragment — see {@link AgentCompiledPromptFragment.variables}.)
         */
        variables?: AgentPromptVariableDeclaration[];
      }
    | { source: 'inline'; content: string }
    | { source: 'composite'; content: string; join: string; fragments: AgentCompiledPromptFragment[] }
    | null;
  parameters: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  tools: Array<{ mcpServerId: string; toolName: string }>;
  // TASK-983 OD-6 — `protocols` (a static per-task constant, `AGENT_PROTOCOLS[task]`) was REMOVED
  // here: no reader ever enforced it — the gateway's one real mode refusal (`?mode=stream` on a
  // NAMED_ENTITY_RECOGNITION agent) is hand-written in `AgentController.invokeNer`, not driven by
  // this field. Rows published before this ticket still carry `compiledConfig.protocols` in the
  // database; nothing here reads it, so the extra key is harmless.
  // See `docs/operations/deprecation-register.md` §SDK.
  // The retired guardrail opt-out (`guardrail?: { enabled }`) is gone from the type. Artifacts
  // published before its retirement may still carry the key; nothing reads it.
  /**
   * TASK-890 §3.4 — the context schema this agent PINS, frozen at publish.
   *
   * The runtime NEVER re-reads the schema row: `payloadSchema` is
   * `payloadSchemaFromDefinition(version.definition)` as it stood when the agent was published,
   * so an invocation is validated against the contract the author saw. ADDITIVE-OPTIONAL — an
   * agent that pins nothing carries no key, and every artifact published before this ticket
   * carries none either.
   */
  contextSchema?: { schemaId: string; versionNumber: number; versionId: string; payloadSchema: Record<string, unknown> } | null;
  /**
   * TASK-983 (R9) — the placeholder PATHS this agent's composed instruction references that
   * carry no `default("…")` and that the agent's own `instruction.variables` do not supply:
   * sorted, de-duplicated, computed at PUBLISH by `requiredPromptVariables` over every fragment.
   *
   * It exists so `GET /api/v1/agents/{slug}` can PUBLISH what an invocation must send. Before it,
   * the renderer threw on the FIRST unresolved placeholder and the summary listed none, so a
   * developer discovered a nine-variable prompt one 400 at a time and could not build a correct
   * body from the contract at all.
   *
   * ADDITIVE-OPTIONAL: every artifact published before this ticket carries no key, and absence
   * means "not computed", never "nothing required" — a reader recomputes from `resolvedPrompt`
   * (`AgentDtoMapper.toSummary` does exactly that) rather than publishing an empty list.
   */
  requiredVariables?: string[];
}

export interface ResolvedAgent {
  agentId: string;
  /** The version row that resolved (same as `agentId` — rows are versions; kept distinct for TASK-864 pinning). */
  agentVersionId: string;
  slug: string;
  versionNumber: number;
  task: AgentTask;
  /** The tenant that owns the resolved row — always the CALLER's after TASK-890 L13. */
  tenantId: string;
  /**
   * How the row was chosen.
   *
   * TASK-890 OD-M — `platform-default` is gone: an agent is CONTENT (§1.5), so SYSTEM is the
   * reference set a tenant is PROVISIONED from and never a tier resolved through at runtime. A
   * platform agent reaches a tenant as the tenant's own clone (`sourceTenantId = SYSTEM`), which
   * resolves through the `tenant` tier like any other row.
   *
   * TASK-1002 — `workflow`: the ASR plane's tier 2, where a consultation's GOVERNING WORKFLOW
   * named the agent on a `SPEECH_TO_TEXT` `core.agent` node (ahead of the assignment cascade,
   * behind an explicit slug). Only `AsrAgentResolverService` stamps it.
   */
  source: 'explicit' | 'workflow' | 'department' | 'tenant';
  compiledConfig: AgentCompiledConfig;
  models: ResolvedAgentModel[];
  providerOverride?: ResolvedAgentProviderOverride;
  fundingTier?: AgentFundingTier;
  /**
   * TASK-1079 r17 (D16) — the agent's capabilities: the values of its `capability:<name>` tags
   * (`capability:pre-summary` → `'pre-summary'`), in tag order. The runtime reads behaviour that
   * belongs to a KIND of agent here (the pre-summary recorded-allergy guard) instead of matching a
   * slug, so a department-specific agent of the same kind is covered. ADDITIVE-OPTIONAL: set by
   * `AgentResolverService`, absent on a hand-built value (read it as "none").
   */
  capabilities?: string[];
}
