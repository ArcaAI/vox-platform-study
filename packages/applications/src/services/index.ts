// This file is auto-generated. Be careful to edit manually
export * from './audit';
export * from './auditLog';
// Scheduled AuditLog retention purge.
export * from './audit-retention';
export * from './auth';
export * from './baseServices';
export * from './guardrail-availability';
export * from './guardrail-policy';
export * from './serviceAccount';
export * from './sysEvent';
export * from './globalSetting';
// Kafka service removed - using Redis for job queues and PostgreSQL for audit logs
export * from './media';
export * from './media-upload';
export * from './notification';
// TASK-1188 G1 — Alertmanager webhook → platform-admin inbox.
export * from './platform-alert';
export * from './resourceSubscription';
export * from './security';
export * from './tag';
export * from './tenant';
export * from './user';
export * from './webhook';
export * from './apiKey';
export * from './consultation';
export * from './consultation-context-schema';
// Clinical-document SHAPE catalog — head/version/pin over the
// shapes a generation node produces, plus the compiler that turns a shape into
// a strict decoding constraint. SOAP is a row here, not a privilege.
export * from './document-template';
// TASK-1081 — read-only "where is this prompt / document template used".
export * from './template-usage';
export * from './department';
// Agent promotion between tenants.
export * from './agentPromotion';
// Clinical documentation harness (eval storage + WORM audit).
export * from './eval';
// Institutional RAG (knowledge corpus ingestion).
export * from './knowledge';
export * from './harness-audit';
// Editable harness runtime policy (admin console + worker).
export * from './harness-policy';
// Generalized realtime-config cascade resolver (Pillar B).
export * from './config-resolver';
// Capability/settings registry (typed catalog of admin-controllable settings).
export * from './settings-registry';
// Per-tenant AI task-model defaults (guardrail/NLP), tenant → SYSTEM cascade.
// Config-plane core (provider connections + runtime profiles).
export * from './ai-provider-connection';
// The ordered N-way candidate chain over those two: which providers serve a
// task, in what order, and what may happen on failure
export * from './ai-routing-policy';
// The read side: per-service effective-config for the Python pull clients.
export * from './effective-config';
// TASK-1069 P-11 — the capacity-based note-parallelism suggestion (platform settings screen).
export * from './note-plan-parallel';
// MCP external-tools registry admin (super-admin CRUD + registry reads).
export * from './mcp-server';
// Editable realtime-pipeline policy (cascade admin surface).
// Read-only observability projections (audit/eval/gate-queue).
export * from './harness-observability';
// ordered session trajectory (ingest + read + retention prune).
export * from './agent-trajectory';
// S2 follow-up — nightly AgentTrajectoryStep hard-retention prune.
export * from './agent-trajectory-retention';
// Gate-edit learning loop: mining job, few-shot
// exemplar retrieval, and the SME-gated eval regression-corpus export.
export * from './gate-edit-mining';
// IPhiRedactor implementation over the guardrail
// POST /api/guardrail/redact endpoint.
export * from './phi-redaction';
// Phase 3A item 6 — read-only effective agentic instruction inventory.
export * from './agentic-instructions';
export * from './prompt-management';
export * from './governed-prompt';
export * from './dna-writing-style';
// scheduled hard-delete of soft-deleted DNA writing-style
// profiles past their retention window ("purge later").
export * from './dna-profile-retention';
export * from './text';
// BUG-018 — the shared TEXT request-enrichment service (tenant BYO credentials
// + runtime profile) used by both the TEXT proxy and the prompt-test bench.
export * from './text-request';
export * from './composed-prompt';
export * from './stt';
// The SYSTEM-only model registry (TASK-860): catalogue CRUD, publish-to-bucket, inventory.
export * from './ai-model';
// The inference-readiness sweep (TASK-890 §3.12) — the platform's stored answer
// to "could this model have served, at the last time anyone looked?". Declares
// the canonical `ModelReadiness` / `ReadinessProviderClass` vocabulary the model
// catalogue stamps onto every row.
export * from './ai-readiness';
export * from './pstudio';
export * from './tenant-bucket';
export * from './storage-access-key';
// Per-tenant / per-bucket storage provider configuration.
export * from './tenant-storage-config';
// Per-tenant frontend audio-pipeline defaults.
export * from './tenant-frontend-config';
export * from './queue-admin';
// DB-backed, admin-controlled rate-limit configuration.
export * from './rate-limit';
// Tenant billing: invoice engine + lifecycle.
export * from './billing';
// DB-backed plan entitlements (matrix + per-tenant override + kill-switch).
export * from './entitlements';
// Rolling-monthly usage metering (live aggregate + reconcile job).
export * from './metering';
// Shadow-metering drift report (internal ledger-vs-meter diff; provider reconciliation removed by TASK-862).
export * from './metering/reconciliation';
// Per-request AI usage ledger: emission port, outbox drainer, provider
// usage normalizer, allow-listed attributes and the frozen vocabulary.
export * from './usageLedger';
// Effective-dated COST/SELL rate resolution behind the ledger and the
// (later) invoice engine.
export * from './priceBook';
// TASK-1188 C-4 — provider spend caps (CRUD, meter, notices).
export * from './provider-spend-cap';
// TASK-1083 — server-measured latency / ttft / tokens / cost estimate for test runs.
export * from './run-metrics';
export * from './agent-run-history';
// RBAC services exposed for controllers (closes C-10 / H-9).
export * from './rbac';
// TASK-959 §5.2 — the nightly per-(tenant, storage class) GB-day snapshot.
// Its own module rather than a method on metering: it is the ONLY writer of a
// measure that cannot be recomputed for a past day, and it emits through the
// usage-ledger port instead of the meter snapshot table.
export * from './storage-snapshot';
// Read-only usage-analytics surface over the ledger rollups.
export * from './usageAnalytics';
// Platform runtime metrics (E1/E2/E3) + multi-instance socket registry.
export * from './platform-metrics';
// TASK-998 OD-4 — OUTBOUND cloud-ASR vendor-capacity limiter (per-provider
// requests-per-minute + concurrent streams), fed by the entitlements plane.
export * from './provider-capacity';
// Per-tenant TTS configuration (DB-backed spec + BYO provider creds).
// Tenant-writable nlp.topic/nlp.intent instruction content — deliberately separate from AiRoutingPolicy's model-selection governance.
export * from './tenant-nlp-task-instructions';
// Tenant-scoped external identity provider (OIDC config + per-tenant client resolver + JIT-provisioning login round-trip).
export * from './tenant-idp-config';
export * from './idp-resolver';
export * from './federated-auth';
export * from './directory-sync';
// Browser-origin allow-list: origin grammar + the origin→owner-tenant reverse
// index the CORS layer and the origin/tenant binding guard both read.
export * from './origin-registry';
// Super-admin CRUD over the allow-list rows the registry above indexes.
export * from './tenant-allowed-origin';
// TASK-1166 (D-3, OD-11) — a tenant's switch-off of a built-in model or self-hosted provider.
export * from './tenant-ai-opt-out';
// Curated release notes ("What's New") — reader surface + super-admin authoring.
export * from './changelog';
// Service version & release registry: boot self-registration + heartbeat,
// release history, and what is running right now per environment.
export * from './serviceRelease';
// Consent & ABAC — ConsentGrant admin CRUD + the assertConsent
// choke point. No enforcement wired anywhere this phase — see

export * from './consent';
// Runs/observability read model — one row per workflow-substrate
// run, keyset-paginated list + single-bounded-read trace rollup.
export * from './workflow-run';
// Per-tenant saved synthetic Workbench test input.
export * from './workflow-test-fixture';
// WorkflowDefinition CRUD + compile/validate/publish lifecycle — wires
// @arcaai/workflow-contract's compiler/validator into the application layer.
export * from './workflow-definition';
// TASK-1182 Phase C — the version cascade (queue port, executor, worker).
export * from './version-cascade';
// TASK-1036 §9.3 / TASK-1038 — the `consultation.*` declared-read plane.
export * from './consultation-read';
// The DB-backed rule-set half of the validator — resolves
// SYSTEM ∪ tenant `WorkflowInvariantRule` rows, merges them one-way-strict, and
// evaluates a graph against the result. Total: never throws, never `ok: true`
// on an internal failure.
export * from './workflow-validator';
// The rule ROWS the validator above resolves (b) — tenant-scoped CRUD so a tenant
// admin can actually author strictness rules. Before this the model had no HTTP surface at all,
// so the validator could only ever see seeded rows.
export * from './workflow-invariant-rule';
// Per-scope workflow assignment — WHICH definition governs a
// tenant/department for a palette, resolved with the shared cascade primitive.
export * from './workflow-assignment';
// TASK-863 — the first-class, task-typed, publishable Agent: authoring lifecycle
// (create/validate/publish/newVersion/deprecate), the ONE resolver two callers share
// (gateway + harness over /internal/agents/resolve), and execution preparation.
export * from './agent';
// TASK-863 — per-scope agent assignment: WHICH agent serves a task for a
// tenant/department (department → tenant → SYSTEM), the WorkflowAssignment shape.
export * from './agent-assignment';
// Exposure plane — invoke / status / cancel / list over a tenant's
// published workflows, through the harness dispatcher.
export * from './workflow-exposure';
// Workbench sandbox runs — start/status/cancel a sandbox run of ANY
// (DRAFT or published) WorkflowDefinition version, session-JWT only, always sandbox:true.
export * from './workflow-sandbox-run';
// TASK-996 Phase 3 — the LM Studio serving-control plane: runtime + VRAM read,
// and the super-admin load/unload surface over the shared GPU serving engine.
export * from './inference-engine';
export * from './model-residency';
// TASK-1165 — console-driven vLLM placement, committed to the deployment repo through GitLab.
export * from './vllm-placement';
// Tenant checkpoints — sealed per-tenant backups, offline download/upload, and the locked restore.
export * from './tenant-checkpoint';
export * from './ai-activity-run';
export * from './ai-inference-attempt';
export * from './consultation/effective-department';
export * from './dna-house-style';
export * from './document-template/resolution';
export * from './document-template-assignment';
export * from './document-template-override';

// TASK-1101 L3 — the department-administrator guard token and its module (tenant-tier gate on `admin/settings/summary-trigger`).
export { IDepartmentAdminGuard, PersonalizationContractsModule } from './personalization/contracts';
