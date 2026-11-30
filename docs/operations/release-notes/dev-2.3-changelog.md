# Changelog — `dev-2.3` vs `dev-2.2`

Last verified: 2026-11-30 (point-in-time snapshot; not re-audited against later commits). See also: [versioning.md](../versioning.md) · [ALL-2.2.0 note](ALL-2.2.0.md)

> Point-in-time snapshot of the `dev-2.2` → `dev-2.3` range ending at `6def97003` (2026-11-09). It is not updated for later commits; the open-items section reflects that date.

Contents: [Summary](#summary) · [Migrations](#database-migrations-18-in-order) · [Open items](#not-finished--open-on-the-branch)

## Summary
- Range: `dev-2.2` (`5aeb64cca`, 2026-10-23) → `dev-2.3` (`6def97003`, 2026-11-09). `dev-2.2` is a pure ancestor: **1,131 commits** (66 merges), ~70 tickets + ~20 bug groups, **18 DB migrations**.
- Headline: tenant self-hosted inference + three-tier inference chain (TASK-1150), AI Platform console redesign (TASK-1166), vLLM ASR/GPU pools (TASK-1164/1165), clinical note-safety guards, two authz escalation fixes, Oct-2026 security dependency bump.
- **Breaking for SDK consumers:** pending changesets make the next release `@arcaai/vox` **major** and `@arcaai/vox-node` **major** (TRIAL removed, summary/async contract, locked-note refusal).
- Several tickets are still `Review` / `In Progress` (see the last section). Built from ticket READMEs, commit subjects and diff stats, not from a line-by-line code review.

---

## ⚠️ Breaking changes and upgrade notes

| Change | Who is affected | Source |
|---|---|---|
| `TenantPlan.TRIAL`, `Tenant.trialEndsAt`, trial-expiry sweep + admin route removed. TRIAL tenants migrated to STARTER. `runTrialExpiry` gone from vox-node | SDK callers, plan admins | TASK-1167 (migration `20261108140000`) |
| `AiModel.isPlatformDefaultFor` column **dropped**. Platform default now comes from `AiRoutingPolicy` task defaults | Anything reading that column | TASK-1166 OD-16 (migration `20261108230000`) |
| `POST summary/async` refuses `transcription` with a typed 400 naming the working route. Manual note requires encounter input | SDK/API callers | TASK-1127 (vox + vox-node major) |
| Generate refused on a locked/signed visit | SDK/API callers | BUG-009 (vox + vox-node major) |
| New `AI_PROVIDER` notification category | vox-node consumers switching on category | TASK-1166 (vox-node major) |
| `summary/async` returns 409 when the department's summary trigger forbids it (`Department.summaryTrigger`) | Integrators | TASK-1101 |
| SDK no longer sends `outputLanguage`. Tenant policy decides note language | SDK users | TASK-1001 |
| New 403s: service accounts/API keys can't grant SUPER_ADMIN/TENANT_ADMIN, write SYSTEM tier, or rotate a SUPER_ADMIN key. Tenant roles can't reach `manage:all` via clone, policy or parent | Automation using service accounts. Existing custom roles | TASK-1138, TASK-1139 |
| Old AI Providers screen retired. Per-engine pages redirect. Consultation tabs/live screens replaced (`?tab=` rewritten) | Console users, bookmarks | TASK-1166, TASK-1149 |
| Expired recordings return **HTTP 410** (`recordings.retentionDays`) | Recording consumers | TASK-1153 |
| Presign refuses with **503 `STORAGE_PUBLIC_ENDPOINT_NOT_CONFIGURED`** when storage endpoint is cluster-only | Operators | TASK-1148 |
| STT returns typed "not started" 503 instead of "at capacity" before streaming is ready | STT clients | TASK-1126 |
| Tenant endpoint calls never carry `X-Service-Token`, `X-Tenant-Id` or trace headers. Private hosts need `inference.egress.allowedPrivateHosts` | Tenants with self-hosted endpoints | TASK-1150 |

Workspace SDK packages (`vox`, `vox-node`, `room`, `stt`, `pipeline`, `types`, codegens) were bumped **5.1.0 → 5.2.0** on the branch (TASK-1100). The majors above are still pending changesets.

---

## 🚀 Major changes

### AI platform and inference
- **Tenant self-hosted inference (TASK-1150, ~118 commits).**
  - Tenants register their own public-HTTPS OpenAI-compatible endpoints for LLM, STT and TTS. These are treated as `local` (raw PHI). Cloud BYO keys also supported.
  - New three-tier chain: selected model → agent fallback → tenant task default → platform default, each with live/batch retry budgets and `autoSwitch`.
  - SSRF/egress guard: public-only, redirect refusal, platform headers stripped.
  - Per-attempt metering (`AiInferenceAttempt`) written by text, STT, TTS, NLP and the harness judge.
  - New console Self-hosted/Cloud provider screens and tenant task defaults.
  - Migrations: `ai_inference_attempt`, `platform_chain_defaults`, `pii_structured_rules`, `inference_egress_setting`.
- **AI Platform redesign (TASK-1166, ~95 commits).**
  - New console rail: Overview, Providers, Models registry, `/task-defaults`, `/ai-activity`, tenant AI usage, register-provider wizard.
  - SYSTEM-tier slug-addressed openai-compatible providers, with `GET admin/providers/:service/:slug/discover` and `POST admin/ai-models/register-from-provider`.
  - Model availability: plan limits, per-provider tenant opt-outs (`TenantAiOptOut`), dry-run impact.
  - Tenant endpoint suspend/restore with action log, audit and in-app notifications.
  - Scheduled provider health probe. Agent slug recorded on inference attempts.
  - 4 migrations (including the column drop above). Deployed to dev.
- **vLLM ASR serving (TASK-1164).** Transcription-family models (Cohere-Transcribe proven on GPU) alongside Whisper. Declarative load/evict and explicit unload, Redis replica heartbeat, STT batch windows, console vLLM pools panel. Contract adds `ResolvedServingSpec.family` / `FAMILY_UNSUPPORTED`.
- **vLLM GPU-aware pools (TASK-1165).** GPU inventory cards and per-field pool form validated against real cards. Console placement editor opens GitLab MRs against the deployment repo. Reservation bounds with rolling re-warm (`Retry-After`). Admin-managed GitLab token in Vault. Upgrade to **vLLM 0.33**.
- **Anthropic and Bedrock request shapes (TASK-1155, 1156, 1158, 1159).** Sampling params dropped on newer Claude, `output_config.format` used for structured output, Bedrock Converse fixes, per-family structured-output routes. Listed as major because structured output on Claude likely never worked before. Not yet verified against the real APIs.

### Guardrails
- **Guard model selection and test (TASK-1161).** Platform admin picks a guard model per task or one per kind, dry-runs draft vs current side by side, and loads models via residency with a capacity check. Fixes the `cls_threshold` defect.
- **Guardrail monitoring overview (TASK-1163).** Cross-tenant overview with a tenant picker. New `GET admin/guardrail/metrics/posture`.
- **One NLP guard model** (`gliner2-guardrails-pii-multi`) for safety, PII and injection, with structured PII rules by migration (TASK-1150 OD-18/20; reverses TASK-1050 OD-32). The ticket records PII residual at 19.29% against a 1% bar, so this is still a known gap.
- **Prompt screening determinism (TASK-1131).** An override never leaves a reusable PASS, a refusal keeps the live row, and the injection advisory shows in the approval UI. Migration `task_1131_prompt_scope_criteria`.

### Security and access control
- **Oct-2026 dependency security bump (TASK-1099).** Fixes 10 critical and 30+ high advisories, including 3 unauthenticated Next.js RCEs (admin-console Next ≥ 16.4.1), plus Python bumps.
- **Service-account role-assignment guard (TASK-1138)** and **role clone / policy escalation fix (TASK-1139).** See the 403s above.
- **Temporal payload encryption (TASK-1108, Review).** Vault-transit codec encrypts harness Temporal payloads (PHI at rest). OIDC-guarded codec server for the Temporal UI.

### Consultations, capture and notes
- **Capture groups and multi-mic speaker roles (TASK-1100).** Speaker precedence/`speaker_role`, nurse = ATTENDANT, STT `level_dbfs`, live note subscriptions. SDKs 5.2.0.
- **Summary trigger mode (TASK-1101).** `Department.summaryTrigger`, `PATCH departments/:id/summary-trigger`, `TRANSCRIPT_READY` / `MANUAL_REQUEST`. Migration.
- **Tiered personalization (TASK-1102).** One resolver for template and writing style (doctor → department → tenant → default), department workflow sets, new **DEPARTMENT_ADMIN** role. 3 migrations, including the RBAC grants backfill.
- **Machine-reachable consultation history (TASK-1103).** Consultation list, patient history, note versions and an EMR external-sync write, for service accounts and SDKs.
- **Clinician notification inbox (TASK-1104).** NOTE_READY/NOTE_FAILED, `hope.notifications` / `useNotifications`. Migration.
- **Exclusive capture lock and gateway lease (TASK-1105).**
- **Admin live consultation monitor and session detail (TASK-1143).** Admins watch tenant consultations live, open the timeline, play recordings and read attachments. New admin routes and a tenant stream scope.
- **Consolidated Consultations list and timeline detail (TASK-1149).** Adds an additive `autoCloseAt` field.
- **Recordings fixed end-to-end (TASK-1151, 1152, 1153).**
  - Recordings are registered per capture mode, which ends `404 RECORDING_NOT_READY`.
  - A one-off backfill makes old sessions playable.
  - Retention sweep and orphan cleanup.
- **Multiple previous visits on revisit (BUG-069/093).** `previousConsultationIds` across SDK, vox-node, API and console, with a per-call override.
- **Sarvam async batch STT (BUG-058/088/090/091).** Uses the async job API over the sync window, with an SSRF guard on presigned URLs. `supportsRealtime` added to the asr-spec contract (migration `bug_088`).
- **Live STT session survives ticket-refresh blips (BUG-066).** Reconnect policy and resume grace are governed config.
- **Clinician name capture (TASK-1115).** Optional `nameField` on the `userIdentity` context marker.
- **Agent fragments and template truth (TASK-1157).** The agent's document template now actually reaches the note. Lineage response adds `workflowCount`.

### Clinical note safety (harness)
- **Note provenance and stale plans (TASK-1119).** Stopped-drug register and guard. Old plans kept out of today's plan.
- **Other-patient contamination filter (TASK-1121).** Relatives' history is kept; other people's illnesses are removed or re-filed.
- **Note-quality eval gate (TASK-1122).** Frozen safety eval set, plus guards for denied symptoms and dropped key changes. Guard words are config (tenant → SYSTEM).
- **Impossible vitals (TASK-1154).** Raise an `implausible_vital` clinician gap. Vital limits are a setting.
- **Critical-term flags (TASK-1124).** New read route and console display. Off by default; flags removed 0 of 10 ASR errors.
- **Prompt and schema alignment (TASK-1107).** Transcript claim-check at `document:start`.

### Platform operations
- **Tenant checkpoint recovery (TASK-1162).** All-tenant and weekly scheduled checkpoints, adopt/recover/restore, restorable audit history. `hope-reset` refuses without recent checkpoints. Migration.
- **Studio Run Debugger (TASK-1114).** Run Inspector (span tree, waterfall, live logs), full-page Agent Studio, workflow debug dock. Super-admin trace access under a working tenant.
- **@Optional DI fix (TASK-1116).** Six `@Optional()` params were silently undefined, so lifecycle REST never sent STT pause/resume/finalize and close wrote no WORM audit row. **279 historical auto-closes have no audit row.**

---

## 🔧 Minor changes

**Fixes: notes and consultations**
- BUG-009: transcript clears per consultation, and the live note stays on its own consultation.
- BUG-412: Generate before session final waits once.
- BUG-413: earlier-visit notes are carried in uncited.
- BUG-057/068/094: revisit pre-summary and coverage fixes; late recording moves the encounter end.
- BUG-098: BULLETS sections and numbered lists in the post-pass.
- TASK-1146: blood-pressure mismatch raises a coverage gap.
- TASK-1147: consultation review loads real evidence.
- TASK-1111: case-note coverage warning.
- TASK-1091: progressive pre-summary streaming.
- BUG-440: note plan logs encounter sources.

**Fixes: STT, realtime, infra**
- BUG-064/065/067: decoder control tokens stripped; `script_mismatch` is informational.
- BUG-089: no TLS context rebuild per vLLM request; Redis pool sized from capacity.
- TASK-1126: STT start retry.
- TASK-1145: Redis subscriber reconnects with backoff and resubscribes.
- TASK-1117: service-account token no longer lost during shutdown drain.
- BUG-1149: realtime lane context keys.
- BUG-101: console gateway origin resolved at runtime.
- BUG-103: impersonation renewal; stuck recordings auto-stopped.
- vLLM image CVEs: grpcio, pyjwt 2.15.1, temporalio 1.35.0.

**Fixes: providers, guardrail, NER, DNA style**
- BUG-099/100: cloud-hosted platform models registrable; keyless engines serve.
- BUG-060/061/062: honest guardrail verdict confidence.
- TASK-1123: NER assertion pass forwarded. Lab precision/recall target not met.
- BUG-059/063: DNA writing-style report labels and normalisation; settings by migration.
- TASK-1085: test an unsaved prompt with a model override.
- TASK-1133: Agent Studio test-run result.

**Console UX**
- TASK-1141/1142: responsive gaps (44px touch targets, dvh sheets, 320px overflow).
- TASK-1144: filter bar collapses below 768px.
- TASK-1109: shared PlaygroundFrame.

**Seeds, tests, tooling**
- TASK-1140: ArcaAI UAT tenant seed phases 30a–c. Create-only; not applied to any cluster.
- TASK-1106: single ArcaAI prompt version.
- TASK-1002: ASR language cascade seed.
- TASK-1098: STT concurrency load driver (`pnpm load:stt-concurrency`).
- TASK-1094, 1110, 1112: e2e and stale-test fixes.
- TASK-1113: LM Studio llmster 0.0.27.
- Root tooling bumps: Prisma 7.10.1, Vitest 5.0.5, Turbo 2.11, ESLint 10.13, Playwright 1.64, Zod 4.6.
- `test:redis-restart` script.
- CI skips test jobs on `dev-2.3`.

**Docs only:** TASK-1118 (UAT e2e run, 40+ findings), TASK-1160 (guard-model research), guardrail guard-model policy doc.

---

## Database migrations (18, in order)
`task_1102_tiered_personalization` · `task_1102_personalization_backfill` · `task_1102_w4_rbac_grants_and_dna_index` · `task_1101_department_summary_trigger` · `task_1104_notification_inbox` · `bug_088_openai_transcribe_supports_realtime` · `task_1150_ai_inference_attempt` · `task_1150_platform_chain_defaults` · `task_1150_pii_structured_rules` · `task_1131_prompt_scope_criteria` · `task_1150_inference_egress_setting` · `task_1162_checkpoint_recovery` · `bug_063_dna_style_settings` · `task_1166_ai_platform_providers_availability_governance` · `task_1167_remove_trial_plan` (enum + column drop) · `task_1166_notification_category_ai_provider` · `task_1166_inference_attempt_agent` · `task_1166_drop_ai_model_is_platform_default_for` (column drop)

New API controllers: ai-inference-activity, ai-inference-attempt, ai-provider-governance, admin-consultation-live, house-style, admin-document-template-assignment, document-template-preference, guardrail-model-selection, internal inference-attempt, vllm-residency, notification-inbox, settings-summary-trigger, tenant-checkpoint-platform.
New console pages: `/tenant-checkpoints`, `/ai-activity`, `/ai-providers/[id]`, `/ai-providers/new`, `/task-defaults`, `/agents/[agentId]/studio`.

---

## Not finished / open on the branch
- **Review:** TASK-1108, 1119, 1121, 1122, 1131, 1152, 1155–1159, 1160. **In Progress:** 1098, 1113, 1153, 1154, 1164, 1165. TASK-1166 is deployed to dev, but its authenticated dev e2e is waiting on a credential.
- Plan-only folders with no commits: TASK-1120, 1125, 1128, 1129, 1130, 1132, 1134–1137.
- Known gaps the tickets record: PII residual 19.29% (bar 1%), TASK-1123 lab precision/recall not met, TASK-1124 flags fix 0/10 ASR errors, 279 auto-closes without a WORM audit row (TASK-1116), TASK-1139 owner audit of existing roles still open.
