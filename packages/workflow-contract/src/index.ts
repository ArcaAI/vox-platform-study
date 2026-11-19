/**
 * @arcaai/workflow-contract
 *
 * The pure workflow-graph validator + deterministic compiler engine for the
 * agentic-workflow-platform substrate. Zero runtime dependencies.
 *
 * IMPORTANT — rule-set status: the rule INSTANCES exported from `./rule-catalogue` are a
 * DRAFT, authored by this ticket's engineering pass and NOT YET clinician-reviewed (see
 * ENGINE in this package (graph algorithms, the closed predicate catalogue, the compiler) is
 * mechanism, not policy, and is safe to build against; the *specific 22 rules* are safe to
 * TEST against but must not be presented as a validated safety boundary or wired as an
 * enforcing gate until that review completes.
 */

export type { WorkflowGraph, WorkflowGraphNode, WorkflowGraphEdge, WorkflowNodePosition } from './graph-model';

// TASK-864 — the `core` vocabulary's contract: the action catalogue behind `core.action`,
// per-instance (dynamic) branch handles, loop-body rules, the publish-time checks a JSON
// Schema cannot express, and the protocol/trigger/schema readers the exposure plane and the
// OpenAPI generator consume.
export { ACTION_CATALOGUE, ACTION_KEYS, actionDelegateOf } from './action-catalogue';
export type { CoreActionDescriptor, NodePortSet } from './action-catalogue';
export {
  ANNOTATION_NODE_CLASS,
  CORE_OUTPUT_PROTOCOLS,
  CORE_TRIGGER_KINDS,
  DEFAULT_OUTPUT_PROTOCOLS,
  LOOP_NODE_CLASS,
  REVIEW_NODE_CLASS,
  ROUTER_NODE_CLASS,
  actionConfigSchemaOf,
  branchHandlesOf,
  compiledTriggerContextSchema,
  coreNodeConfigProblems,
  declaredIoSchemas,
  declaredOutputProtocols,
  declaredTriggerKinds,
  effectivePorts,
  isBranchHandle,
  isCoreGraph,
  loopBodyProblems,
  resolveInputPort,
  resolveOutputPort,
} from './core-contract';
export type { CoreNodeView, CoreOutputProtocol, CoreTriggerKind } from './core-contract';

// TASK-864 §3.2 — the CEL-subset expression language `core.condition` / `core.loop` are authored
// in. Pure, total, dependency-free; the Python interpreter mirrors it and both are held to ONE
// committed fixture (`__tests__/fixtures/expressions.fixture.json`).
export {
  EXPRESSION_CONTEXT_ROOTS,
  evaluateCondition,
  evaluateExpression,
  expressionProblems,
  expressionRootIdentifiers,
  parseExpression,
} from './expressions';
export type { ExpressionNode, ExpressionResult, ExpressionValue } from './expressions';
export {
  MAX_GRAPH_NODES,
  MAX_GRAPH_EDGES,
  MAX_GRAPH_DEPTH,
  WORKFLOW_NODE_ID_PATTERN,
  WORKFLOW_DEFINITION_SLUG_PATTERN,
  workflowGraphProblems,
} from './graph-model';

export { topologicalLevels, reachableFrom, reachesAny, pathExists, allPathsPassThrough } from './graph-algorithms';
export type { TopologicalLevelsResult } from './graph-algorithms';

export type { WorkflowFinding, WorkflowFindingSeverity, WorkflowRuleClass, WorkflowValidationReport } from './report';
export { hasBlockingFindings, buildValidationReport, internalErrorFinding } from './report';

export { WORKFLOW_RULE_PREDICATE_TYPES, evaluatePredicate, predicateConfigProblems } from './predicates';
export type {
  WorkflowRulePredicateType,
  WorkflowEvaluationContext,
  WorkflowNodeClassLookup,
  NodeTypeOrClass,
  ConfigPredicateOp,
  ConfigPredicateConfig,
  EvaluatePredicateOptions,
} from './predicates';

export { canonicalJson } from './canonical-json';

// TASK-890 §3.2 — the ONE prompt-template grammar (`{{ path | default("…") }}`) that replaces the
// six flavours §2.4 catalogued, mirrored in Python by the harness's `templating.py` and held to
// `tests/contracts/prompt-template.fixture.json` by two loaders. Every TS renderer imports
// `renderTemplate` from HERE — there is no dispatch, no syntax sniff and no per-caller copy.
export {
  PromptTemplateSyntaxError,
  PromptVariableUnresolvedError,
  collectPlaceholders,
  dataSectionPointer,
  placeholderBlockName,
  renderTemplate,
  renderTemplatePointers,
  resolveTemplatePath,
  templateReferenceProblems,
  templateReferences,
  templateSyntaxProblems,
} from './template';
export type {
  DeclaredNamespaces,
  PlaceholderReference,
  PointerPlaceholder,
  RenderTemplateOptions,
  RenderTemplatePointersOptions,
  TemplateReference,
} from './template';
// TASK-1047 FC-2 — the digest every governed piece and composed system message is keyed by.
export { sha256Hex } from './sha256';

// The ONE render scope (`context` canonical, `trigger` its alias) and the ONE message composer:
// platform rules → instruction → output-language step → output contract in the system message,
// wrapped data blocks in the user message. Mirrored in Python by the harness's
// `prompt_composition.py` (`build_prompt_scope`) and `compose_messages.py`, held to
// `tests/contracts/compose-messages.fixture.json`.
export { buildPromptScope } from './prompt-scope';
export type { PromptScopeParts } from './prompt-scope';
export { PLATFORM_RULES_VERSION, platformRules } from './platform-rules';
export {
  COMPOSE_DATA_BLOCK_KEY_PATTERN,
  ComposeDataBlockKeyError,
  ComposeOutputContractConflictError,
  EXTERNAL_DATA_MARKER_REPLACEMENT,
  EXTERNAL_DATA_TRUNCATION_MARKER,
  MESSAGE_LAYER_JOIN,
  composeMessages,
  outputLanguageStep,
} from './compose-messages';
export type {
  ComposeDataBlock,
  ComposeMessagesInput,
  ComposedDataBlock,
  ComposedMessages,
  GovernedPieceKind,
  GovernedPieceRef,
  SystemGovernance,
} from './compose-messages';

// The prompt paths a context schema offers — shared by the publish gate and the console's
// completion list. Mirrored by the harness's `schema_variable_paths.py`, held to
// `tests/contracts/schema-variable-paths.fixture.json`.
export { schemaVariablePaths } from './schema-variable-paths';
export type { SchemaVariablePath } from './schema-variable-paths';

// The flat `context.*` names the gateway itself binds (no schema kind declares them) — admitted by
// agent publish and suggested by the console beside the schema's own paths.
export { PLATFORM_CONTEXT_VARIABLES, withPlatformContextVariables } from './platform-context-variables';
export type { PlatformContextVariable } from './platform-context-variables';

// TASK-947 — a TEXT_GENERATION instruction's three forms read in ONE place (`agent-instruction`),
// and prompt COMPOSITION (`prompt-composition`): which fragments of a composite artifact run
// over the one render scope, rendered per fragment and joined. Mirrored in Python by the
// harness's `prompt_composition.py` and held to `tests/contracts/prompt-composition.fixture.json`.
export {
  AGENT_PROMPT_CONDITION_MAX_DEPTH,
  AGENT_PROMPT_CONDITION_MAX_LENGTH,
  AGENT_PROMPT_FRAGMENT_KEY_PATTERN,
  AGENT_PROMPT_FRAGMENT_MAX,
  agentInstructionForm,
  boundTemplateRefs,
  conditionNestingDepth,
  isCompositeInstruction,
  mapBoundTemplateRefs,
  primaryTemplateId,
  primaryTemplateRef,
  readPromptFragments,
} from './agent-instruction';
export type { AgentInstructionForm, AgentPromptFragment, BoundTemplateRef, BoundTemplateRewrite } from './agent-instruction';
export {
  AGENT_CONDITION_ROOTS,
  PROMPT_COMPOSITION_JOIN,
  PromptCompositionEmptyError,
  composePrompt,
  conditionRootProblems,
  requiredPromptVariables,
  resolvedPromptVariableDeclarations,
  selectPromptFragments,
  staticProjection,
  unresolvedPromptVariables,
  unguardedConditionPaths,
} from './prompt-composition';
export type {
  ComposableResolvedPrompt,
  ComposePromptOptions,
  ComposedPrompt,
  CompositeResolvedPrompt,
  FragmentExclusion,
  FragmentExclusionReason,
  InlineResolvedPrompt,
  ResolvedPromptFragment,
  TemplateResolvedPrompt,
} from './prompt-composition';

// The RETIRED guardrail opt-out (owner decision OD-1): no scope may switch platform screening off.
// Stored rows may still carry the old field, so for one release every parser strips it on the way in.
export { stripRetiredAgentGuardrailOptOut, stripRetiredGraphGuardrailOptOuts, stripRetiredNodeGuardrailOptOut } from './retired-guardrail-optout';

export {
  CORE_NODE_TYPES,
  CORE_PALETTE_KEY,
  WORKFLOW_NODE_REGISTRY,
  classesOf,
  isDeprecatedNodeType,
  paletteOf,
  nodeInfo,
  workflowNodeClassLookup,
  registryChecksum,
} from './node-registry';
export type { WorkflowNodeDescriptor, WorkflowNodeEvalGate, WorkflowNodeLane, WorkflowNodeTrigger } from './node-registry';

export {
  ACTION_CONFIG_SCHEMAS,
  GROUNDING_POLICY_TARGETS,
  NODE_CONFIG_SCHEMAS,
  NODE_EXECUTION_CADENCES,
  TERMINOLOGY_PURPOSE_SCOPES,
} from './node-config-schemas';
export type { NodeConfigSchema, NodeExecutionCadence } from './node-config-schemas';

// the node CONTRACT: typed ports, their compatibility lattice, and the publish-time
// checks built on it. `document -> ner` being a TYPE ERROR is a property of
// `portPrimitiveSatisfies` + the port tables, not of any caller — see
// `__tests__/anti-laundering.test.ts`.
// adds the TIER 1 surface (`WORKFLOW_PORT_KINDS`/`portKindOf`/`portKindsCompatible`)
// the cheap kind pre-filter the Studio canvas runs on every drag — alongside the lattice, which
// stays the publish-time authority. Tier 1 is coarser on purpose; see `port-model.ts`.
export {
  ANY_PORT_PRIMITIVE,
  CONTEXT_PRIMITIVES_MIRROR,
  PORT_PRIMITIVE_CONTEXT_PRIMITIVE,
  PORT_PRIMITIVE_KIND,
  WORKFLOW_PORT_KINDS,
  WORKFLOW_PORT_PRIMITIVES,
  WORKFLOW_PORT_SUPERTYPE,
  isWorkflowPortPrimitive,
  portKindOf,
  portKindsCompatible,
  portPrimitiveSatisfies,
} from './port-model';
export type { WorkflowPortDescriptor, WorkflowPortKind, WorkflowPortPrimitive } from './port-model';

// the `agentic` catalogue's checks a JSON Schema cannot express, and the mechanical
// form of rule 16 (references only). `compiledGraphLeakProblems` is the one to reach for
// when reviewing anything that assembles a compiled config outside `compile()`.
export {
  FORBIDDEN_CONFIG_KEYS,
  GENERATION_HYPERPARAMETERS,
  agenticNodeConfigProblems,
  compiledGraphLeakProblems,
  forbiddenSchemaKeyProblems,
  hyperparameterCapabilityProblems,
} from './agentic-contract';
export type {
  AgenticGraphContext,
  AgenticNodeView,
  GenerationHyperparameter,
  HyperparameterCapabilityProblem,
  ProviderGenerationCapabilities,
} from './agentic-contract';

export { ACTION_PORTS, NODE_PORTS } from './node-ports';
export type { WorkflowNodePorts } from './node-ports';

export { isValidConnection, nodeDescriptorContractProblems, workflowEdgePortProblems } from './port-validation';
export type { PortValidationOptions } from './port-validation';

// TASK-890 §3.5 (F-10) — the ONE publish gate, as machine-readable findings. It REPLACES
// `workflowPublishProblems`, which was a real gate nothing ever called (BLOCKER 1c), re-emits
// every one of its checks with a `code`, and adds the per-node config-schema check nobody ran.
export {
  PROMPT_FRAGMENT_CONDITION_ROOT_SEVERITY,
  PROMPT_VARIABLE_UNDECLARED_SEVERITY,
  PUBLISH_FINDING_RULE_ID,
  TEMPLATE_REFERENCE_SEVERITY_RELEASE_1,
  WORKFLOW_PUBLISH_FINDING_CODES,
  publishFindings,
} from './publish-findings';
export type { GenerationRange, GenerationRanges, PublishAgentView, PublishContext, WorkflowPublishFindingCode } from './publish-findings';
// step 7 TIER 2 — shallow schema compatibility, WARNING-severity only. Tier 1 (the
// port lattice, above) blocks; tier 3 is runtime validation at the node boundary. Never promote
// this to a publish gate: it reads two DECLARATIONS and guesses, which is useful as a hint and
// disqualifying as an authority.
export { schemaCompatWarnings, workflowEdgeSchemaWarnings } from './schema-compat';
export type { SchemaCompatFinding } from './schema-compat';

export { compile } from './compiler';
// TASK-1182 Phase B — the version mode of a prompt binding / agent reference.
export {
  AGENT_REF_VERSION_POLICIES,
  PROMPT_VERSION_POLICIES,
  PROMPT_VERSION_POLICY_KEY,
  agentRefPolicyConflict,
  declaredAgentRefPolicy,
  declaredPromptVersionPolicy,
  dropPromptVersionPin,
  effectiveAgentRefPolicy,
  effectivePromptVersionPolicy,
} from './version-policy';
export type { AgentRefPolicyConflict, AgentRefVersionPolicy, PromptVersionPolicy } from './version-policy';
// TASK-1182 Phase C — the pure version-cascade planner.
export { VERSION_CASCADE_CYCLE, compiledAgentRefFacts, planAgentFollowCascade, planPromptCascade } from './version-cascade';
export type { AgentFollowCascadePlan, CascadeAgentFact, CascadeAgentRef, CascadeWorkflowFact, PromptCascadePlan } from './version-cascade';
export type {
  CompiledWorkflowConfig,
  CompiledStage,
  CompiledNode,
  CompiledGate,
  CompiledBranchGuard,
  CompiledLoop,
  CompiledLoopBody,
  CompiledPolicyBindings,
  CompiledContextSchemaRef,
  CompiledUserIdentityBinding,
  CompiledKindFieldBinding,
  CompiledOpenBindings,
  ResolvedTriggerContextSchema,
  CompiledCaps,
  CompiledRetryPolicy,
  CompiledInputBinding,
  CompiledGuardrailProfile,
  CompilerContext,
  CompilerNodeInfo,
  CompileResult,
} from './compiler';

export { DRAFT_CORE_RULE_SET, DRAFT_SUMMARIZATION_RULE_SET } from './rule-catalogue';
export type { DraftWorkflowRule } from './rule-catalogue';

// `ALL_DRAFT_RULES` — every palette's bundled rule set, which is also `validate()`'s own
// default. A consumer that supplies its OWN `rules` (the DB-backed resolver in
// `@arcaai/applications`) needs this to stand in when no row applies: handing it
// `DRAFT_SUMMARIZATION_RULE_SET` alone silently drops every non-summarization palette's rules,
// because `validate()` filters by `paletteKey` and a consultation graph then matches only the
// palette-agnostic rows.
export { validate, ALL_DRAFT_RULES } from './validate';
export type { ValidateOptions } from './validate';

// TASK-863 — the Agent entity's task-typed configuration contract (parameters / instruction /
// default I/O per task, and the checks a JSON Schema cannot express).
export {
  AGENT_FALLBACK_DEFAULTS,
  AGENT_INSTRUCTION_SCHEMAS,
  AGENT_IO_DEFAULTS,
  AGENT_PARAMETER_SCHEMAS,
  AGENT_TAG_MAX_COUNT,
  AGENT_TAG_PATTERN,
  AGENT_TASKS,
  AGENT_TASK_MODEL_TASK_TYPE,
  AGENT_TASK_SERVICE,
  AGENT_TOOLS_SCHEMA,
  ASR_ENDPOINTING_MODEL_SLUG_PATH,
  PROMPT_VARIABLE_PATH_PATTERN,
  agentConfigProblems,
  agentTagProblems,
  agentTagsSatisfy,
  canonicalAgentTags,
  hasBlockingAgentProblems,
  isAgentTask,
  outputSchemaResponseFormat,
  parseAgentTag,
  readAgentFallbackGovernance,
  readAgentNoteOutput,
  AGENT_NOTE_SWITCHES,
} from './agent-schemas';
export type {
  AgentConfigContext,
  AgentFallbackGovernance,
  AgentNoteOutput,
  AgentNoteSwitch,
  AgentConfigProblem,
  AgentConfigView,
  AgentIoDefaults,
  AgentModelView,
  AgentProviderCapabilities,
  AgentTagPair,
  AgentTask,
} from './agent-schemas';

// TASK-884 — the portable bundle envelope a tenant admin exports and imports. Generic over
// `kind` on purpose: agents ship it first, workflow definitions reuse the same envelope.
export {
  PORTABLE_BUNDLE_KINDS,
  PORTABLE_BUNDLE_SCHEMA_VERSION,
  PORTABLE_BUNDLE_TENANT_KINDS,
  buildPortableBundle,
  isPortableBundle,
  portableBundleProblems,
} from './portable-bundle';
export type {
  PortableBundle,
  PortableBundleExpectation,
  PortableBundleKind,
  PortableBundleProblem,
  PortableBundleSource,
  PortableBundleTenantKind,
} from './portable-bundle';

// ── TASK-1036 C0b: agent schema (W2/W3/OD-7/OD-8), derive v2, nullable prompt variables ──
export {
  PLATFORM_MANAGED_KEYWORD,
  TENANT_EDITABLE_PARAMETER_PATHS,
  platformManagedPaths,
  tenantEditableParams,
  readTextAgentMessage,
} from './agent-schemas';
export type { ModelCapabilities } from './agent-schemas';
export { deriveVariableDeclarations, PROMPT_VARIABLE_NAMESPACE_ROOTS } from './derive-variable-declarations';
export type { PromptVariableDeclaration, PromptVariableType, DerivedVariableDeclarations } from './derive-variable-declarations';
export type { PromptScopeVariableDeclaration } from './prompt-scope';

// ── TASK-1036 C0a: NodeIO, bindings, workflow settings, consultation read schema, picker sources ──
export {
  IO_BASE_TYPES,
  IO_ELEMENT_TYPES,
  IO_REFERENCE_TYPES,
  NODE_IO,
  isIoType,
  typeFits,
  ioTypeOfJsonSchema,
  ioTypeOfVariableType,
  agentNodeIO,
  actionNodeIO,
  agentTaskOf,
  nodeIOFor,
} from './node-io';
export type {
  IoBaseType,
  IoType,
  TypeFit,
  PhiClass,
  NodeIO,
  NodeIOInput,
  NodeIOOutput,
  AgentIOResolution,
  AgentIOResolver,
  NodeResultArtifact,
  NodeResultEnvelope,
} from './node-io';
export {
  BINDING_ROOTS,
  RUN_SCOPE_FIELDS,
  isBinding,
  edgeAncestors,
  legacyInputName,
  edgeImpliedBindings,
  compiledBindings,
  bindingIssues,
  resolveBindingSource,
} from './bindings';
export type {
  Binding,
  FromBinding,
  ValueBinding,
  TemplateBinding,
  FirstOfBinding,
  CompiledBinding,
  BindingRoot,
  BindingIssue,
  BindingIssueCode,
  BindingIssueContext,
  ResolvedSource,
} from './bindings';
export {
  WORKFLOW_CONNECTIONS,
  WORKFLOW_SOURCES,
  WORKFLOW_CITATIONS_MODES,
  WORKFLOW_FACT_LEDGER_MODES,
  graphSettingsOf,
  workflowSettingsProblems,
  effectiveSettings,
  settingsImplications,
} from './workflow-settings';
export type {
  WorkflowConnection,
  WorkflowSource,
  WorkflowContextSchemaSetting,
  WorkflowSettings,
  WorkflowCitations,
  WorkflowFactLedger,
  WorkflowFactLedgerMode,
  EffectiveWorkflowSettings,
  WorkflowGraphWithSettings,
  WorkflowSettingsRuleId,
  SettingsImplication,
  SettingsImplicationContext,
} from './workflow-settings';
export {
  CONSULTATION_READ_SCHEMA_V1,
  CONSULTATION_READ_SCHEMA_VERSION,
  CONSULTATION_ROOT,
  consultationPathInfo,
  consultationReadPaths,
  nodeConsultationReads,
  declaredConsultationReads,
  PLATFORM_CONTEXT_ALIASES,
} from './consultation-read-schema';
export type { ConsultationPathInfo, ConsultationRead, ConsultationReadAt, PlatformContextAlias } from './consultation-read-schema';
export { bindingSourcePaths } from './binding-source-paths';
export type { BindingSourceGroup, BindingSourceGroupKey, BindingSourceItem, BindingSourceOptions } from './binding-source-paths';
export { NODE_LABEL_MAX_LENGTH, BINDING_JSON_SCHEMA, BINDING_FIRST_OF_MAX_PATHS } from './node-config-schemas';
export { DATA_CONTRACT_RULES } from './rule-catalogue';
export type { DataContractRule } from './rule-catalogue';
export type { CompiledWorkflowSettings } from './compiler';
