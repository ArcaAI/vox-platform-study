# Lessons — live proofs, e2e recipes and verification

What live runs and cluster e2e passes found that unit suites and lane gates did not, and the recipes that worked. The recurring test-tooling traps are in [`../../operations/testing/gotchas.md`](../../operations/testing/gotchas.md); this file keeps the per-ticket evidence and the end-to-end recipes. Entries are dated records.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (cited paths re-checked with `git ls-files`; run results are as of their dates).
See also: [lessons index](README.md), [ALaaS lessons](alaas.md), [`../../operations/testing/README.md`](../../operations/testing/README.md).

## Contents

- [ArcaAI live consultation e2e without a service-account secret — 2026-11-11](#arcaai-live-consultation-e2e-without-a-service-account-secret--2026-11-11)
- [Tenant checkpoint e2e on a cluster — 2026-11-06, TASK-1162](#tenant-checkpoint-e2e-on-a-cluster--2026-11-06-task-1162)
- [Visit lifecycle review (single and same-day return) — 2026-09-29, TASK-1020](#visit-lifecycle-review-single-and-same-day-return--2026-09-29-task-1020)
- [Live proof of the log, trace and delivery programme — 2026-10-05, TASK-1036, TASK-1038](#live-proof-of-the-log-trace-and-delivery-programme--2026-10-05-task-1036-task-1038)
- [Live audio into workflow runs — 2026-10-05, TASK-1042](#live-audio-into-workflow-runs--2026-10-05-task-1042)
- [Cluster e2e: ALaaS and tenant-admin authoring — 2026-10-09, TASK-1058](#cluster-e2e-alaas-and-tenant-admin-authoring--2026-10-09-task-1058)
- [Cluster e2e: multi-encounter and console audit — 2026-10-12, TASK-1066](#cluster-e2e-multi-encounter-and-console-audit--2026-10-12-task-1066)
- [Parallel-lane runs: what held up — 2026-11-10, TASK-1169, TASK-1170](#parallel-lane-runs-what-held-up--2026-11-10-task-1169-task-1170)
- [Model residency workspace: what the live stack caught — 2026-11-12, TASK-1178](#model-residency-workspace-what-the-live-stack-caught--2026-11-12-task-1178)

## ArcaAI live consultation e2e without a service-account secret — 2026-11-11

Pre-demo check on dev (image `dev-58cb7023`), all green:

- **Credential.** A cached super-admin session calls `POST /auth/impersonate {targetUserId}` for an ArcaAI DOCTOR user (the doctor's `staffId` comes from `core."UserProfile"`). The token lives about 10 minutes, so mint it again before each run. The ALaaS `.env` service-account secret is not needed.
- **Schema.** The ArcaAI context schema `arcaai_consultation_scribe` has no `patient` kind, and `encounter.doctor_id` must be the doctor's `staffId`.
- **Live path.** vox-node `consultations.open` → `handle.start()` → PCM16 over the socket → `handle.stop()` → `POST summary/async` (the client asks for the note; stop alone leaves `TRANSCRIPT_READY`). The note comes from workflow `arcaai-bren-consultation` and agent `casenote-finalization`. STT is the tenant-assigned cloud agent, not the whisper GGUF (that model is not resident; this is normal). Work on the Global playground agents does not touch this path.
- **Shortcut that silently skips the workflow.** Uploading an attachment and calling `summary/async` with no live session produces a note from `general-medicine-summarization` instead. A demo-readiness check must drive a live session bound to the consultation and request the note after stop.
- With the fact ledger off (SYSTEM row) every note carries an informational `ledger_disabled` gap; `NOTE_COVERAGE_GAPS:n` / `AWAITING_REVIEW` comes from the "ungrounded" guard ([TASK-1122](../../archive/TASK-1122-Note-Quality-Eval-Gate-And-Model-Decision/README.md)), and a note with only `ledger_disabled` can still reach `NOTE_READY`.
- Timings: a 260 s live recording gave a note in 44 s; a 118 s revisit in 33 s. The LM Studio GPU peaked at 86 °C during generation.
- Rebuild helper scripts from `fact-ledger-proof.mjs` ([TASK-1177](../../archive/TASK-1177-Fact-Ledger-Scoped-Control/README.md)) and `scripts/load/stt-concurrency` (`HOPE_BEARER_TOKEN`).

## Tenant checkpoint e2e on a cluster — 2026-11-06, [TASK-1162](../../archive/TASK-1162-Tenant-Checkpoint-Recovery-Gaps/README.md)

Scripts: `e2e-2026-11-06/` (`01` to `05`) in the ticket folder. Reuse `uat-*` slugs on a new tenant (slugs are per tenant, so the committed ALaaS catalogue matches unchanged). Traps:

- A new tenant is `STARTER` and over its own limits (prompts 19 of 10, workflows 1 of 1, departments 8 of 8): set an override first; the PUT needs `If-Match: "0"` when none exists.
- Upload refuses a file whose checkpoint still exists (`DUPLICATE`): delete the original before testing upload.
- A restore never un-deletes a `User`; the owner kept that and added warning `USER_DELETED_NOT_RESTORED` (E-1).
- Run restore suites with `HOPE_INTEG_DB=1` and `vitest.restore.config.ts` (the root integration config wipes every table).
- There is no route to delete a consultation, so clinical repair cannot be proved through the API. Logins throttle at a few per minute: cache tokens.
- Isolated broker: run the ALaaS `dist/src/main` from a folder holding its own `.env` and `config/`, on another port with its own Postgres and Redis, so the ALaaS checkout stays untouched.
- gitleaks misses a literal password passed positionally to `login(...)`: grep new scripts before committing.

## Visit lifecycle review (single and same-day return) — 2026-09-29, [TASK-1020](../../archive/TASK-1020-Consultation-Visit-Lifecycle-Single-And-Same-Day-Return/README.md)

Code-verified findings of the four-lane discovery (the recommended model shipped; see the ticket):

- `open` got-or-created on (tenant, patient, UTC date, doctor) in any status and discarded everything on re-open. After [TASK-1008](../../archive/TASK-1008-EMR-Copy-As-Clinician-Sign-Off/README.md) a morning visit ends SIGNED, so the afternoon return re-attached to the signed row; the kill-switch-off raw setter then wrote RECORDING on it, the transcript never reached a note, and ALaaS emitted the morning note as the afternoon `note.final`.
- `revisit` already meant a same-day follow-up in the owner's vocabulary (`visit-type.catalogue.ts`). All 22 ArcaAI prompt bodies referenced `same_day_prequel_summary` with no producer; `carryForward` was off in every seeded graph and `formatted_test_results` was always empty. `createRevisit` was dead code and its DTO cited a `/revisit` route that did not exist.
- Recommended and shipped model: one consultation per visit, chained by `parentConsultationId` and keyed by `externalRef` (a column with a partial unique index; migration `20260929153857_task_1020_consultation_external_ref`); signed rows are not recordable (`recordable:false`, 409).
- Lessons: a live fragment binds `{{trigger.context.*}}`; `context.*` unwraps only for a schema with a single `context` kind, so it renders empty on the live lane and silently works on the durable one. Replay the afternoon with a synthesized clip (`say` plus ffmpeg), because replaying the morning WAV cannot prove plan content. `ensureConsultationConsent` grants consent, so never call it on a re-open. A live `open` whose encounter `doctor_id` matches no staff id auto-provisions a user ([TASK-950](../../archive/TASK-950-Context-Schema-User-Identity-Provisioning/README.md)). ESLint 10 has no `unix` formatter (use `-f json`).

## Live proof of the log, trace and delivery programme — 2026-10-05, [TASK-1036](../../archive/TASK-1036-Hope-Prompt-Agent-Config-Workflow-Studio-Lifecycle/README.md), [TASK-1038](../../archive/TASK-1038-Run-Integrity-And-Delivery-Plane/README.md)

- Accessibility scans do not prove simplicity: an axe-clean walkthrough still showed raw parameter JSON on agent pages, `Core.trigger · n_trigger` step names and panes collapsing. Check simplicity against the design rules by eye.
- `FloatingPane` "yield" (WCAG 2.4.11) collapsed a pane whenever any focus landed over it, including the handle of a pane dragged over it; now keyboard-only and never for focus inside another floating pane.
- `nest start --watch` can wedge silently: a transient missing `@arcaai/async-contract` `dist` (another build) left "Found 18 errors" and no further recompiles, and `touch` did nothing. Check `api.log` for "successfully started" after a restart; restart the stack if stuck.
- `req.user?.tenantId ?? …` keeps `''`: an API key's bound user can carry an empty tenantId. Use `cls.get('tenantId') || …`. This lost every API-key run's result (the watcher write was refused by `TenantScope`).
- Harness status must not report the interpreter's verdict while Temporal still runs: the verdict precedes the `run.completed` emit, and under load the gateway closed the stream and lost the result (20 of 200).
- `QueryBuilder` sent `include: {}` together with `select`, a Prisma 400 that only live calls showed (unit tests mock repositories).
- Load-test recipe: the [TASK-1038](../../archive/TASK-1038-Run-Integrity-And-Delivery-Plane/README.md) `scripts/sse-load.mjs --protocol=2` with the rate limit switched off (`PUT admin/rate-limit/enabled`) and back on. 100 streams were clean on a laptop; 200 hit connection resets (dev capacity).

## Live audio into workflow runs — 2026-10-05, [TASK-1042](../../archive/TASK-1042-Business-Plane-Live-Audio-Workflow-Runs/README.md)

- Lanes with mocks all went green while the feature was unpublishable: the binding resolver typed a stream-audio context kind (`{ sttSessionId }`) as `json`, so the publish gate refused it on an ASR `audio` input (D6). Only an e2e that authors a real workflow found it.
- The STT socket's `stop` ends the session on the gateway, so a later DELETE answers 404 (D7).
- `caps.py` hard-caps node activities at 900 s and compute at 3,600 s: a long wait must be a workflow-level durable wait (the live-handoff pattern), not inside an activity.
- Settings-rule errors (`WF-SET-00x`) do block publish; `WF-SHAPE` node ids need two or more characters. The gate must run mypy on `packages/py-workflow-contract` as well as the harness.
- A separate verify worktree (outside `.claude/worktrees`) with a real `pnpm install --frozen-lockfile --prefer-offline` left the primary's symlinks intact. Start the test API without watch: `npx dotenv -o -e ../../.env.test -- node --import ./dist/instrumentation.js dist/main.js`.

## Cluster e2e: ALaaS and tenant-admin authoring — 2026-10-09, [TASK-1058](../../archive/TASK-1058-E2E-ALaaS-SDK5-And-Tenant-Admin-Authoring/README.md)

Thirteen root causes (RC-1 to RC-13, register in the ticket). Headline findings: a guard model elected by a seed but never published left 94% of verdicts `unverified` and screening unavailable tenant-wide (approve and publish blocked) after a reseed; a deployment pinned `LIVE_DOC_TEXT_TIMEOUT_MS=60000` against a code default of 300000; NER entities were found but dropped by `groundEntitiesToNote` when the note was empty; the medical judge windowed every region, causing false 422s and about ten granite calls per generation; LM Studio with a 32k unified KV cache and 10 slots held only two long prompts; `GuardrailNoticeRepository.upsertByDedupeKey.created` was always true, so a resolved notice re-held. Hardware was mostly idle: the limits were software. Recipe details are in [ALaaS lessons](alaas.md#cluster-broker-e2e-recipes--2026-10-02--2026-10-09).

Process notes: a console persona for tenant-admin checks is obtained by impersonating the tenant admin from a signed-in super-admin session (`/api/auth/impersonate`); never type passwords on a non-local host. A hidden browser pane does not paint, so read pages as text rather than screenshots. When several sessions share a dev cluster, announce a deployment hold before an e2e pass and release it at the end.

## Cluster e2e: multi-encounter and console audit — 2026-10-12, [TASK-1066](../../archive/TASK-1066-E2E-ALaaS-Multi-Encounter-And-Console-Audit/README.md)

- Hand-applied out-of-band Jobs need the pod label `environment: dev`, or the `allow-intra-platform` NetworkPolicy blocks them from every in-cluster Service (the job loops "waiting for …"). A stuck Job cannot be deleted through the Rancher tool: cap it with `activeDeadlineSeconds` and create a `-2`.
- Seed changes to workflow timeouts need a republish per tenant through the admin API (draft, PATCH with If-Match, validate, publish and activate). Every workflow version counts against `maxWorkflowDefinitions` (ArcaAI hit 20; the override was raised to 40).
- ALaaS realtime consultations use `arcaai-bren-consultation` in the ArcaAI tenant, and the only ALaaS service account is ArcaAI-bound (Global answers 403).
- Browser verification needs a unique mock patient and consultant per lane, because the ALaaS web UI appends the same patient, doctor and department as encounters; a per-patient copy of the web UI carries its own `public/mock/patientResponse.json`.
- Docker Desktop alternatives can sleep mid-run (socket timeouts while the status says running). Open items after verification: note safety on a mocked medication case, encounter-2 note staying at `encounterSeq` 1, `hope-text get_info` log noise, `hope-nlp` restart under 3x load, quota counting versions.

## Parallel-lane runs: what held up — 2026-11-10, [TASK-1169](../../archive/TASK-1169-Platform-Defaults-Off-Everywhere/README.md), [TASK-1170](../../archive/TASK-1170-HOPE-Service-Health-Details/README.md)

- A shared cross-language contract goes in `tests/contracts/*.fixture.json`, committed before lanes branch, and both the Python and the TypeScript test assert it.
- Prebuild only what each lane needs (`pnpm install`, copy `packages/database/src/generated` from the primary, `turbo build --filter=<pkg>^...`). Python-only lanes need no install. A backend-only prebuild leaves `@arcaai/ui` unbuilt, so a console test cannot run in a backend lane and is left to the post-merge gate.
- Plan related tickets in parallel and cross-check the files each lane edits across them before spawning.

## Model residency workspace: what the live stack caught — 2026-11-12, [TASK-1178](../../archive/TASK-1178-Model-Residency-Workspace/README.md)

Every lane unit test and the full turbo gate passed; the live test stack still caught five defects (raw-SQL CTE name, per-worker `beforeAll` races, duplicate accessible names, Prettier versus ESLint, a lost-update race). Those that generalise are in [`gotchas.md`](../../operations/testing/gotchas.md). Beyond them:

- **Read the CAS version before the value you edit.** `vllm.pools` writes ([TASK-1165](../../archive/TASK-1165-vLLM-GPU-Pools-Reservation-Upgrade/README.md)) read the value first and the version just before writing, so concurrent saves dropped each other's pool (a lost update, not a 412). The autoscale PUT had the same bug and was fixed.
- Cluster e2e from a laptop: API with `SKIP_DB_PRECHECK=true RESET_DB=false API_URL=<dev gateway>/api/v1 npx dotenv -e .env.test -- npx playwright test <spec>`; console with `ADMIN_CONSOLE_URL=<dev console> API_URL=<dev gateway>` from `apps/admin-console`. The seeded `super_admin` works on dev.
- Metric shapes for the residency views are in [observability lessons](observability.md#inference-metric-label-shape-on-dev--2026-11-10-task-1174).
