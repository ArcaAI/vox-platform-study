# TASK-1104 — Clinician notification inbox ("Case Note Ready")
**Status:** Completed · **Type:** feature · **Branch:** dev-2.3 · **Source:** ALaaS coverage gap G-05 (2026-10-26) · **Stories:** US-39, US-40, US-41 (P0), US-25-AC4 (P1)

## Summary
HOPE has a `Notification` table but only an admin CRUD surface and one producer (gate abandon), so a clinician cannot list, count or mark-read their own notifications, and nothing tells them a note is ready.
This ticket adds an owner-scoped `notifications` inbox (list, unread-count, mark-read, read-all), a lifecycle producer for NOTE_READY and NOTE_FAILED (following `isNoteReady`, addressed to `consultation.doctorId`), a per-clinician SSE stream, a tenant-wide SSE stream for a service account, and both SDK wrappers.
Ids are mandatory. The patient display name is optional: it is copied from a schema-marked context item into the Vault-encrypted body. Retention is 90 days, soft delete. Two defects are fixed: the DTO that drops `message`/`data`, and the plaintext body leaking into sys-events.
Next step: owner approves the Phase B plan, then Wave 1 lane L1. The section "Phase B Plan Refresh" below supersedes any conflicting earlier text.

## Requirement Analysis

### Problem (ALaaS PRD, `ALaaSDocs/docs/technical/rtm.csv`, module doc `09-review-records-notifications.md` §Notifications)
| AC | Paraphrase | HOPE responsibility |
|---|---|---|
| US-39-AC2 | Unread badge increments when a notification arrives | unread-count API + live push |
| US-40-AC3 | Clinician is notified as soon as the summary completes | producer on note-ready + live push |
| US-40-AC4 | Clicking the notification opens that encounter's note | payload carries `consultationId` + `encounterSeq` |
| US-41-AC1 | Feed sorted newest first | list sorted `createdAt desc, id desc` |
| US-41-AC3 | Filter All / Unread (/ Today) | `?read=false`, `?since=` |
| US-41-AC4 | Click marks the tile read | owner-scoped mark-read |
| US-25-AC4 | End-of-day auto-generated note sends a bell notification for next login | persistent inbox (producer for EOD lands with G-14) |
| US-39-AC1/3/4, US-41-AC2 | Bell, pane toggle, chime, styling | CLIENT only, out of scope |

Consumers: the ALaaS server via `@arcaai/vox-node` (service account, fans out to Web Push and its browser), the ALaaS browser via `@arcaai/vox` (clinician JWT), and the admin console (unchanged admin plane). Target architecture (`hope-coverage-assessment/09-target-architecture.md:5-6,60,81`) moves notification ownership to HOPE after G-05; Web Push subscriptions stay in ALaaS.

### Acceptance criteria
1. **AC-1 List.** `GET notifications` returns only rows where `targetUserId` = the resolved owner AND `tenantId` = the active tenant, `resourceStatus != DELETED`, sorted `createdAt desc, id desc`, keyset-paged (`cursor`, `limit` ≤ 100), filters `read`, `category`, `since` (ISO), `consultationId`. A row of another user in the same tenant is never returned.
2. **AC-2 Unread count.** `GET notifications/unread-count` → `{ unread: number }` for the resolved owner, one indexed `count`.
3. **AC-3 Mark read.** `PATCH notifications/:id` body `{ read: boolean }` → 200 with the row; sets `readAt`. A foreign-user or foreign-tenant id → 404 (never 403). Idempotent: re-marking a read row is 200 with no sys-event and no version bump.
4. **AC-4 Read all.** `POST notifications/read-all` body `{ before?: ISO, category?, consultationId? }` → `{ updated: n }`; one `updateMany` scoped to owner + tenant.
5. **AC-5 Producer — note ready.** When a `processing_changed` lifecycle event satisfies `isNoteReady` (`packages/types/src/consultation-lifecycle.ts:82`), exactly one `NOTE_READY` notification is written for `consultation.doctorId`, with `data = { consultationId, encounterSeq, lifecycleVersion, processingReason }`. A re-delivered event (same consultation + `version`) writes nothing (unique `dedupeKey`).
6. **AC-6 Producer — failure.** `processing = FAILED` writes one `NOTE_FAILED` notification (same dedupe rule). A later `NOTE_READY` for the same consultation + encounter marks the unread `NOTE_FAILED` row read with `metaData.supersededBy` (fixes the "stale failure after success" defect seen by ALaaS, `docs/implementation/TASK-1092-E2E-Round17/README.md:110`).
7. **AC-7 Producer is best-effort.** A producer failure is logged and never fails or rolls back the lifecycle change; a disabled setting (AC-12) writes nothing.
8. **AC-8 Per-user stream.** `GET notifications/stream/:userId` (SSE) emits one frame per new/changed row of that owner: `{ type: 'created'|'read'|'read_all', id?, category?, consultationId?, unread }`. Accepts bearer JWT (`:userId` = `me` or own id), API key (bound user), or a single-use ticket with scope `user_notifications:<userId>`. Any other `:userId` → 404.
9. **AC-9 Ticket mint.** `POST auth/stream-ticket` with `user_notifications:<id>` succeeds only when `<id>` = caller id; otherwise 404. The namespace is registered in `KNOWN_SCOPE_NAMESPACES` (`apps/api/src/modules/auth/auth.controller.ts:1331`).
10. **AC-10 Machine access.** A service account reaches AC-1..AC-4 with `clinicianUserId` (required → 400 `CLINICIAN_REQUIRED` without it; a clinician outside the working tenant → 404), and `GET notifications/stream` (no `:userId`) streams every notification of its working tenant (OD-3). An API key acts only for its bound user; naming another user → 400 `CLINICIAN_NOT_ALLOWED`. A human JWT may not name another user (OD-1).
11. **AC-11 PHI.** No patient name, MRN/UHID, transcript or note text in `title`, `data`, sys-event payloads, SSE frames or logs. `title` comes from a fixed category catalogue (OD-2).
12. **AC-12 Settings.** `notifications.consultationNote.enabled` (boolean, default `true`) and `notifications.inbox.retentionDays` (number, default 30) are registry descriptors, `global-kv`, `maxScope: 'tenant'`, `failMode: 'open-to-default'`, resolved tenant → SYSTEM.
13. **AC-13 Retention.** A daily sweep soft-deletes (`resourceStatus = DELETED`) rows older than the tenant's `retentionDays`; Redis lock, one run at a time.
14. **AC-14 DTO defect fixed.** `CreateNotificationRequest.message` / `.data` persist (encrypted body / `metaData.data`) and `NotificationResponse.message` / `.data` are populated; the gate-abandon producer (`harness-internal.service.ts:3151`) then carries its `consultationId`.
15. **AC-15 Contract.** All five API artifacts regenerated; route-authz matrix green; vox-node `hope.notifications.*` and vox `useNotifications()` shipped with a minor changeset.

### Out of scope
Web Push / VAPID / device registry (ALaaS); the bell/pane UI; the END_OF_DAY producer (G-14 — this ticket reserves `data.trigger`); email/SMS; admin-console inbox screen; `ResourceSubscription`-driven fan-out (model untouched); per-user notification preferences.

### Owner decisions required
| OD | Question | Options | Recommendation |
|---|---|---|---|
| OD-1 | Route shape | (a) `users/me/notifications` (backlog G-05 wording); (b) `notifications` business plane with owner resolution + `clinicianUserId` for machines | **(b).** Existing `users/me/*` routes 403 a service account with no linked user (`user-preferences.controller.ts:18-20`), and the ALaaS server is a service account. (b) mirrors `dna-writing-styles/ingest` (TASK-974). A human may read only their own inbox; admins keep `admin/notifications`. |
| OD-2 | PHI in notification text (PRD tile wants patient name + UHID, module doc 09 §Notifications) | (a) ids only, fixed titles; client renders patient from `GET consultations/:id` / its EMR link; (b) patient display name in the Vault-Transit-encrypted body; (c) name in `title` | **(a).** `title` is plaintext (`notification.prisma:12-13`) and flows into sys-events, audit and webhooks. ALaaS already holds the consultation ↔ encounter link (09-target-architecture.md:6). (b) is a later additive option; (c) rejected. Links ALaaS R-03 posture (`00-decisions-register.md:43`). |
| OD-3 | How the ALaaS server fans out | (a) tenant-wide SSE for a service account; (b) one SSE per clinician; (c) webhooks only (Notification `ResourceCreated`) | **(a)**, with (c) still available. N clinicians × 1 SSE each does not scale; frames carry ids only (AC-11). Scope `svc:notification:inbox:read`. |
| OD-4 | Retention | 7 / 30 / 90 days / never; soft vs hard delete | **30 days, soft delete** via `notifications.inbox.retentionDays`. Hard delete needs an explicit owner approval (rule 02). |
| OD-5 | Categories in v1 | NOTE_READY, NOTE_FAILED (+ existing GATE_ABANDONED); optionally NOTE_HELD (guardrail hold, needs clinician action, TASK-1072) | **NOTE_READY + NOTE_FAILED + GATE_ABANDONED**; NOTE_HELD only if the owner wants holds in the bell (ALaaS already shows hold notices in-session). |
| OD-6 | Does `AWAITING_REVIEW` count as "note ready" | follow `isNoteReady` (yes, unless a guardrail hold) / only IDLE+NOTE_READY | **Follow `isNoteReady`** — one definition across SDKs. |

## Current State Evaluation

### Exists
| Item | Evidence |
|---|---|
| `Notification` model: `title` plaintext, `type` (STANDARD/LINK/ACTION), `read`, encrypted body columns, `targetUserId`, `tags`; only index `tenantId` | `packages/database/src/prisma/db_main/notification.prisma:1-49`; enum `enums.prisma:182-188` |
| Tenant-scoped + `ResourceType.Notification` | `packages/database/src/extensions/tenant-scope.ts:74`; `packages/domains/src/enums/generated/ResourceType.ts:13`; `audit.prisma:132` |
| Admin-only controller, `@CanManage('Notification')`, `@ForbidApiKey()`, `svc:admin:notification:manage` | `apps/api/src/modules/notification/notification.controller.ts:23-28` |
| Service: tenant-pinned list, load-then-assert 404, non-CAS `update`, ciphertext stripped from sys-events | `packages/applications/src/services/notification/notification.service.ts:110-147,154-180,270-297,393-398` |
| CASL "own notifications" already seeded for every user | `packages/database/src/prisma/db_main/seed/01-policy.ts:471` (`read`,`update` where `targetUserId = ${user.id}`) |
| Only producer: harness gate abandon → `notificationService.create` | `packages/applications/src/services/consultation/harness/harness-internal.service.ts:3151-3168` |
| Lifecycle bus: `ConsultationPipelineEvent.LifecycleChanged` (in-process), Redis frame + replay, sys-event `ResourceUpdated` | `packages/applications/src/services/consultation/lifecycle/lifecycle-event.publisher.ts:67-78,94-139` |
| Note outcome helper already used by two listeners | `note-generation/note-generation.service.ts:51,237`; `workflow-dispatch/encounter-refinalize.service.ts:197-203` |
| SSE-over-Redis helper (refcounted, heartbeat) | `packages/applications/src/common/sse/redis-channel-sse.ts:81` |
| Stream tickets: 30 s, single-use; consume checks `scope === <namespace>:<route param>` and restores `{id, tenantId}` | `apps/api/src/modules/auth/stream-ticket.service.ts:25`; `apps/api/src/guards/jwtauth.guard.ts:96-150`; mint `auth.controller.ts:979-1010`; fail-closed registry `:1331` |
| Machine clinician resolution (TASK-933 shape) | `consultation/lifecycle/attributed-actor.ts:33`; rule `consultation/summary/clinician-attribution.ts:108-150` |
| Cron-from-setting exemplar | `services/tenant-bucket/retention/tenant-storage-purge.service.ts:94-130` |

### Missing
No owner-scoped routes; no unread index (`targetUserId`,`read`); no `readAt`, `category`, `dedupeKey`; no note-ready/failed producer; no per-user stream; no scopes `notification:inbox:*` / `svc:notification:inbox:*`; no SDK surface (`packages/vox-node/src/resources/` has no notifications resource; `agentic-sdk-v2` has none).

### Code contradicts / extends the backlog
| Finding | Evidence |
|---|---|
| **Latent defect:** `CreateNotificationRequest` has `message` and `data` (`dto/createNotification.request.ts:18,25`), but `NotificationFactory.CreateNotification` reads only `messageText`/`messageRichText`/`messageContent` (`packages/domains/src/factories/generated/core/NotificationFactory.ts:12-14,46-48`) and has no `data`. The gate-abandon producer's message and `data.consultationId` are therefore dropped; `NotificationResponse.message`/`.data` (`dto/notification.response.ts:14,20`) are never populated by `AutoClassMapper`. The unit test passes only because its mock entity invents `message`/`data` (`__tests__/notification.service.test.ts:68-69,88-89`). Backlog does not mention this. |
| Backlog says the producer sits at `harness-internal.service.ts:443`; that line is the DI injection, the call is `:3151`. |
| Backlog proposes `users/me/notifications`; that prefix excludes service accounts (see OD-1). |
| `StreamScope` requires a route param (`jwtauth.guard.ts:113-119`), so a param-less `users/me/.../stream` cannot take a ticket — the stream route needs `:userId`. |

### Related tickets
TASK-933 (machine clinician posture), TASK-974 (DNA ingest — machine-reachable business route exemplar), TASK-1045 (lifecycle events, `X-Hope-Lifecycle: 2`), TASK-1072 / TASK-1092 (ALaaS notification defects D6/D7), G-14 (future END_OF_DAY producer).

## Implementation Plan

### Design

**Schema (additive migration `task_1104_notification_inbox`)** — `notification.prisma`:
```prisma
  category        NotificationCategory @default(GENERAL)
  readAt          DateTime?
  dedupeKey       String?              // e.g. "note:<consultationId>:v<lifecycleVersion>:NOTE_READY"
  subjectType     String?              // "Consultation"
  subjectId       String?              // consultationId — FK-less pointer, not PHI
  @@unique([tenantId, targetUserId, dedupeKey], map: "Notification_tenant_target_dedupe_key")
  @@index([tenantId, targetUserId, read, createdAt], name: "Notification_inbox_idx")
  @@index([tenantId, subjectType, subjectId], name: "Notification_subject_idx")
```
`enum NotificationCategory { GENERAL NOTE_READY NOTE_FAILED GATE_ABANDONED }` in `enums.prisma` (NOTE_HELD only if OD-5). Non-secret structured payload lives in `metaData.data` (`{consultationId, encounterSeq, lifecycleVersion, processingReason, trigger?}`). Postgres treats NULL `dedupeKey` as distinct, so legacy rows are unaffected.

**Title catalogue (OD-2a)** — `notification-catalogue.ts`: `NOTE_READY → 'Case note ready'`, `NOTE_FAILED → 'Case note could not be generated'`, `GATE_ABANDONED → 'Consultation awaiting review'`. Product copy, not config (no tenant would supply a different value; localisation is the client's).

**Owner resolution** — `resolveInboxOwner({ named, caller, tenantId })` in `services/notification/inbox-owner.ts`:
| Credential | `clinicianUserId` absent | named |
|---|---|---|
| JWT | caller | = caller → caller; else 400 `CLINICIAN_NOT_ALLOWED` |
| API key | bound user | = bound user → ok; else 400 |
| Service account | 400 `CLINICIAN_REQUIRED` | `assertAttributedClinicianInTenant` (`clinician-attribution.ts`) → 404 if not a member |
Do not reuse `resolveAttributedClinician` as-is: it forces every API key to name a clinician and lets admins act for others — right for writes on a note, wrong for reading an inbox.

**Routes** (`apps/api/src/modules/notification/notification-inbox.controller.ts`, `@Controller('notifications')`, class `@Authorize()`):
| Route | Decorators | Notes |
|---|---|---|
| `GET notifications` | `@CanRead('Notification')`, `@RequiredScopes('notification:inbox:read')`, `@RequiredSvcScopes('svc:notification:inbox:read')` | `?clinicianUserId&read&category&consultationId&since&cursor&limit` |
| `GET notifications/unread-count` | same | `{ unread }` |
| `PATCH notifications/:id` | `@CanUpdate('Notification')`, `notification:inbox:write`, `svc:notification:inbox:write` | body `{ read: boolean, clinicianUserId? }`; no If-Match (`// AUTH-NOTE:` owner-scoped self-service; read flag is idempotent, OCC adds nothing) |
| `POST notifications/read-all` | same as PATCH | `{ before?, category?, consultationId?, clinicianUserId? }` |
| `GET notifications/stream/:userId` | `@Sse()`, `@StreamScope({ namespace: 'user_notifications', param: 'userId' })`, read scopes | human/API key; `me` alias for bearer only |
| `GET notifications/stream` | `@Sse()`, `@RequiredSvcScopes('svc:notification:inbox:read')`, `@ForbidApiKey()` | service account only (JWT → 403 `AUTH-NOTE`), tenant-wide (OD-3) |
Static paths (`unread-count`, `read-all`, `stream`) are declared before `:id`; add a route-precedence test like `users-me-route-precedence.test.ts`.

Example:
```http
GET /api/v1/notifications?read=false&limit=20
200 { "data": [ { "id": "0199…", "category": "NOTE_READY", "type": "LINK", "title": "Case note ready",
  "read": false, "readAt": null, "createdAt": "2026-10-26T09:14:03Z",
  "data": { "consultationId": "0199…", "encounterSeq": 1, "lifecycleVersion": 14 } } ],
  "nextCursor": "eyJ…", "hasMore": false }
```
SSE frame: `data: {"type":"created","id":"0199…","category":"NOTE_READY","consultationId":"0199…","unread":3}`.

**Fan-out** — after commit, publish to Redis `notifications:user:{tenantId}:{userId}` and `notifications:tenant:{tenantId}` (pattern of `lifecycle-event.publisher.ts:254`); stream via `sseFromRedisChannel`. No replay buffer: the inbox is persistent; a reconnecting client calls `GET notifications?since=<last createdAt>`.

**Producer** — `ConsultationNoteNotifier` (`services/notification/producers/consultation-note.notifier.ts`), `@OnEvent(ConsultationPipelineEvent.LifecycleChanged, { async: true })`: ignore unless `event.type === 'processing_changed'`; classify with `noteJobOutcomeOf`/`isNoteReady`; read setting for `payload.tenantId`; `cls.run` with worker session (as `encounter-refinalize.service.ts:204-206`); load consultation (tenant-checked), target `doctorId`; `createSystem({ … dedupeKey })` — a new service method that takes an explicit tenant (no CLS widening), swallows the unique violation (P2002 → no-op), then publishes. Supersede unread `NOTE_FAILED` for the same `subjectId` + `encounterSeq` on NOTE_READY.

**Settings descriptors** — `descriptors/notifications.descriptors.ts`: the two keys in AC-12 (validate: retention integer 1–365). Registering them is the only step to govern them.

**Scopes** — API key `notification:inbox:read|write` (`services/apiKey/apikey-scopes.registry.ts`); service account `svc:notification:inbox:read|write` (`services/serviceAccount/service-account-scopes.registry.ts` + seed `94-service-account.ts`, → `read|update:Notification`).

### Layer order and files
| # | Layer | Files |
|---|---|---|
| 1 | Database | `db_main/notification.prisma`, `enums.prisma`, migration `<ts>_task_1104_notification_inbox/migration.sql` (shadow DB), seed `94-service-account.ts` scopes |
| 2 | Domain | `pnpm gen:model`; hand-edit `entities/generated/core/NotificationEntity.ts`, `factories/.../NotificationFactory.ts` (+`category`, `readAt`, `dedupeKey`, `subjectType`, `subjectId`, `metaData`), `mappers/.../NotificationEntityMapper.ts` (keep `FIELDS_NOT_WRITABLE`), `repositories/notification/notification-inbox.repository.ts` extension (`findInbox`, `countUnread`, `markAllRead`, `createIfAbsent`); `enums/` `NotificationCategory`; then `gen:entity` + `gen:factory` |
| 3 | Services | `services/notification/`: fix `create` DTO→factory mapping (AC-14), `inbox-owner.ts`, `notification-inbox.service.ts` + `INotificationInboxService.ts`, `notification-catalogue.ts`, `notification-fanout.ts`, `producers/consultation-note.notifier.ts`, `retention/notification-retention.service.ts`, DTOs (`inbox-query.request.ts`, `mark-read.request.ts`, `read-all.request.ts`, `inbox-page.response.ts`, `unread-count.response.ts`), module + barrel; `settings-registry/descriptors/notifications.descriptors.ts` + index; scope registries |
| 4 | API | `modules/notification/notification-inbox.controller.ts`, `notification.module.ts`; `auth.controller.ts` (namespace + `assertUserNotificationsScope`); regen 5 artifacts |
| 5 | SDK | vox-node `src/resources/notifications.ts` (`list`, `unreadCount`, `markRead`, `markAllRead`, `subscribe` handler-style with required `onError`), `HopeClient` wiring; vox `src/core` `NOTIFICATION_ENDPOINTS`, `src/hooks/useNotifications.ts` (TanStack-free hook over `AgenticClient` + `SSEClient`, ticket mint); `.changeset/task-1104-notifications.md` (minor) |
| 6 | Docs | ticket README evidence; `docs/traceability/index.md` row; `apps/api` OpenAPI tag `notifications` in `src/openapi/tags.ts` |

### TDD test list (RED first)
| Layer | Test | Asserts |
|---|---|---|
| Domain | `NotificationFactory` maps `category`, `dedupeKey`, `subjectId`, `metaData.data` | fields set; `version` not writable |
| Services | `notification.service.test.ts` — **real factory, no invented mock fields** | `message` → encrypted body, `data` → `metaData.data`; response exposes both (AC-14) |
| Services | `inbox-owner.test.ts` | the 6 cells of the owner table (400/404/ok) |
| Services | `notification-inbox.service.test.ts` | list filters owner+tenant; foreign id → 404; re-mark read = no sys-event; read-all scoped; sys-event on each mutation; no ciphertext/PHI in payload |
| Services | `consultation-note.notifier.test.ts` | ready → 1 row; duplicate event → 0; FAILED → NOTE_FAILED; READY supersedes unread FAILED; guardrail hold → nothing; non-`processing_changed` → nothing; setting false → nothing; repo throw → swallowed + logged; missing doctor → nothing |
| Services | `notifications.descriptors.test.ts` | validate bounds, `failMode`, `maxScope` |
| Services | `notification-retention.service.test.ts` | soft-deletes only older rows per tenant; lock held |
| Integration | `notification-inbox.integration.test.ts` (test DB) | unique dedupe under concurrent inserts; inbox index used (EXPLAIN not required) |
| API unit | controller tests + route precedence | `unread-count`/`read-all`/`stream` not captured by `:id` |
| API unit | `auth.controller` stream-ticket | own id → ticket; other id → 404; unknown namespace still 404 |
| E2E | `notification-inbox.spec.ts` | JWT clinician list/mark/read-all; API key bound user; service account with/without `clinicianUserId`; SSE `created` frame after a forced lifecycle event |
| E2E | `notification-inbox-cross-tenant.spec.ts` | tenant-B id → 404 for every route; same-tenant colleague id → 404; SA naming a foreign-tenant clinician → 404 |
| E2E | `task-776-route-authz-matrix.spec.ts` | new routes picked up from manifest; SA-only stream 403 for JWT/API key |
| SDK | vox-node `notifications.test.ts`; vox `useNotifications.test.ts` | URLs, headers (`X-Service-Account-Token`, no `X-Tenant-Id`), ticket flow, `onError` required |

### Agent execution plan
| Lane | Agent type | Tier | Effort | Worktree/branch | Owns | Must NOT touch | Gate |
|---|---|---|---|---|---|---|---|
| S0 scout | hope-scout | haiku | low | none (read-only) | verify cites above still hold; list webhook filter for `Notification` | anything | report table |
| L1 db+domain | hope-lane | sonnet | medium | `../hope-v2-task-1104-l1`, `task-1104/l1` off `dev-2.3` | `packages/database/src/prisma/db_main/{notification,enums}.prisma`, seed 94, `packages/domains/**/Notification*`, `repositories/notification/**`, enum | migrations apply, `db:*`, `pnpm install`, `gen:mapper` | `pnpm --filter @arcaai/domains build test`; `gen:entity:check`, `gen:factory:check` |
| L2 services | hope-lane-deep | opus | high | `../hope-v2-task-1104-l2` (after L1 merge) | `packages/applications/src/services/notification/**`, descriptors file + index, both scope registries | consultation lifecycle files (listen only), API | `pnpm --filter @arcaai/applications build test` |
| L3 api | hope-lane | sonnet | medium | `../hope-v2-task-1104-l3` (after L2) | `apps/api/src/modules/notification/**`, `auth.controller.ts` namespace + assertion, `openapi/tags.ts`, e2e specs | DB, services | `pnpm api:build`, `pnpm test:unit`, e2e filter (below) |
| L4 sdk | hope-lane | sonnet | medium | `../hope-v2-task-1104-l4` (parallel to L3 on frozen contract) | `packages/vox-node/src/resources/notifications.ts` + client wiring, `packages/agentic-sdk-v2/src/{core,hooks}/**notification**`, changeset | `src/resources/admin/**` (generated) | `pnpm --filter @arcaai/vox-node test typecheck`, `pnpm --filter @arcaai/vox build test lint typecheck` |
| R1 correctness | hope-reviewer | opus | high | none | producer dedupe/supersede, keyset paging, DTO fix | — | findings file:line |
| R2 security/tenancy | hope-reviewer | opus | high | none | owner resolution, 404-over-403, ticket mint, SA tenant stream, PHI in frames/logs | — | findings |
| R3 contract/SDK | hope-reviewer | sonnet | medium | none | OpenAPI, manifest, SDK parity, changeset | — | findings |
Tier rationale (rule 14 §1): scout is extraction → haiku; L1/L3/L4 follow a frozen contract with exemplars → sonnet; L2 decides correctness of the producer (idempotency, best-effort, tenancy) → opus/high, never downshifted; R1/R2 issue the merge verdict → opus. Orchestrator owns: shadow-DB migration + `db:push`, `pnpm install` per worktree, merges into `dev-2.3` (ask owner first, rule 14 §5), regeneration of the five API artifacts after L3+L4 merge.

### Instructions for implementers
1. Migration via the shadow DB recipe (rule 02); name `task_1104_notification_inbox`; use `map:` on `@@unique` (the `name:` trap); review that the new columns are nullable/defaulted (no backfill needed).
2. `pnpm gen:model` only; hand-edit entity/factory/mapper/repository. **Never run `pnpm gen:mapper`.** Keep `FIELDS_NOT_WRITABLE = ['version']`.
3. `ResourceType.Notification` already exists in both enums — no `ADD VALUE` needed.
4. `createSystem` takes the tenant explicitly from the event payload; it must not call `resolveEffectiveTenantId` (that path 403s a tenant-less worker) and must still `assertUserBelongsToTenant` for `doctorId`.
5. Swallow only the unique-violation on `dedupeKey`; any other DB error is logged (`notification.producer_failed`) and swallowed — never rethrown into the lifecycle emitter.
6. Publish to Redis only after the insert committed; frames are ids + category + unread count only.
7. Settings: register the descriptor; read with `getValueWithDefault` keyed by tenant (tenant → SYSTEM); no env var, no literal default outside the descriptor.
8. Ticket: add `user_notifications` to `KNOWN_SCOPE_NAMESPACES` AND a mint assertion (suffix must equal caller id); consume path then needs a route-side check that `params.userId === request.user.id` (or `me`).
9. Every route: `@ApiTags('notifications')` (declare in `openapi/tags.ts`), summary, description, a 4xx response; `// AUTH-NOTE:` on the SA-only stream and on the no-If-Match PATCH.
10. Regenerate all five artifacts: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin` (admin area unchanged, but the check must stay green).
11. vox-node: zero runtime deps, `globalThis` fetch/SSE parsing off `response.body`; `subscribe` returns `{ close() }` with required `onError` (rule 08).
12. Do not touch `packages/ui` tests (rule 01 exclusion).

### Best practices / references
`dna-writing-style-ingest.controller.ts` (machine-reachable business route), `consultation-lifecycle-events.controller.ts` (SSE + `@StreamScope`), `lifecycle-event.publisher.ts` (Redis fan-out), `encounter-refinalize.service.ts:197` (lifecycle listener with worker CLS), `tenant-storage-purge.service.ts` (setting-driven cron + lock), `consultation-completion.descriptors.ts` (descriptor shape), `common/cursorPagination.ts` (keyset).

### Verification criteria
| Gate | Command | Green means |
|---|---|---|
| Domain | `pnpm --filter @arcaai/domains build && pnpm --filter @arcaai/domains test`; `pnpm gen:model:check && pnpm gen:entity:check && pnpm gen:factory:check` | pass, "no drift", "schema coverage OK" |
| Services | `pnpm --filter @arcaai/applications build && pnpm --filter @arcaai/applications test` | pass, no new `databaseService.client` warnings |
| API | `pnpm api:build && pnpm test:unit && pnpm lint` | pass, 0 errors |
| Artifacts | `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | no diff |
| E2E | `pnpm test:up:api` then `RESET_DB=false npx dotenv -e .env.test -- npx playwright test notification-inbox task-776-route-authz-matrix` | all pass |
| SDK | `pnpm --filter @arcaai/vox-node test typecheck check:exports`; `pnpm --filter @arcaai/vox build test lint typecheck` | pass |

### Rollout & compatibility
Additive schema; `notifications.consultationNote.enabled` defaults `true` (owner may flip the platform default to `false` for a dark launch). `admin/notifications` unchanged. SDK family minor bump (5.1.0 → 5.2.0) via changeset; published locally per `docs/operations/vox-sdk-release/`. ALaaS: replace the interim job/lifecycle broker (`09-target-architecture.md:60`) with `hope.notifications.subscribe` (tenant stream) → its Web Push; browser uses `useNotifications()`; ALaaS drops its own notification table after cut-over (keeps web-push subscriptions).

### Risks
| Risk | Mitigation |
|---|---|
| Lifecycle event emitted in a process that does not import the notifier module (e.g. a worker) → no notification | S0 maps every `LifecycleChanged` emitter's process; register the notifier wherever `ConsultationLifecycleEventPublisher` is provided |
| Duplicate notifications on regenerate/refinalize | `dedupeKey` on lifecycle `version`; a deliberate regenerate yields a new version → one new row (intended) |
| Tenant-wide SA stream widens exposure | ids only, SA scoped to its working tenant, `svc:` scope required |
| Inbox growth | composite index + 30-day retention sweep |
| Fixing the DTO changes admin response shape (`message`/`data` now populated) | additive; note in changeset |

## Owner Decisions (approved 2026-10-31, owner Tap Huynh, in chat with Claude)
- OD-1: **(b)** business-plane `notifications` with owner resolution, plus `clinicianUserId` for machine callers.
- OD-2: **REVISED 2026-10-31 after Phase A.** HOPE stores no patient name or UHID (`Consultation.patientId` is an opaque external id, and no Patient model exists). Ids are MANDATORY (`consultationId`, `encounterSeq`, `patientId`). The patient display name is OPTIONAL: if ALaaS submitted it in a tenant-declared consultation context item (encrypted `ContextItem`), the producer copies it into the Vault-encrypted notification body (`encryptedMessage*`, via `NotificationService.encryptMessage`). `title` stays fixed with no PHI, and SSE frames stay ids-only. Clinician identity mapping and name capture are split out to TASK-1115.
- OD-3: **(a)** tenant-wide SSE for a service account (`svc:notification:inbox:read`). Webhooks stay available.
- OD-4: **CHANGED:** **90 days**, soft delete (`notifications.inbox.retentionDays`).
- OD-5: NOTE_READY, NOTE_FAILED and GATE_ABANDONED. No NOTE_HELD.
- OD-6: follow `isNoteReady`.


### Phase B answers (owner, 2026-11-01)
- PB-1: `patientId` goes in plaintext `data` only, never in SSE frames.
- PB-2: the `patientDisplay` marker is added to the seeded ALaaS schema (`07g`) in this ticket (lane L1).
- PB-3: no admin-console field-role support for `patientDisplay` in v1.

## Phase B Plan Refresh (2026-10-31, re-verified at `e1466ccec`)

This section supersedes conflicting text in the Current State Evaluation and Implementation Plan above.

### Citation fixes
- Controller `notification.controller.ts:25-28`.
- Service: `encryptMessage` :70, `stripCiphertext` :84, `create` :110-147, `fetchAll` :154-180, `update` :271-299, `assertTenantOwnership` :375-380. The old :393-398 is past the end of the file.
- CASL own-notifications rule `01-policy.ts:480`.
- Gate-abandon producer: `harness-internal.service.ts:3191-3216`, call at :3202, DI at :450.
- Publisher: `PUBLISH_SCRIPT` :44-49, `publish` :94-139, `pushFrame` :254, SSE :192.
- `noteJobOutcomeOf` (`note-generation.service.ts:58`) counts a guardrail-hold AWAITING_REVIEW as 'completed', so the producer uses `isNoteReady` (`packages/types/src/consultation-lifecycle.ts:82`).
- Listener exemplar `encounter-refinalize.service.ts:243-262`.
- Ticket mint `auth.controller.ts:968-1026`, namespace registry :1331, check :1345.
- `resolveAttributedClinician` `clinician-attribution.ts:108`; `assertAttributedClinicianInTenant` :191.
- The `me` rule: `user-preferences.controller.ts:18-20`.
- Purge exemplar `tenant-storage-purge.service.ts:111-173`. Lock exemplar `workflow-run-result-retention.service.ts:174-178`.
- Descriptors register in `settings-registry/registry.ts`; there is no `descriptors/index.ts`.
- Encryption chain: `phi-field-encryption.ts:54` → `NotificationRepository.encryption.ts:54/:82`; `PHI_TRANSIT_KEY` at `field-encryption.ts:26`.
- ContextItem `kindKey` and `contextSchemaVersionId` (`consultation.prisma:278-279`); `findLatestByKindKey` `ContextItemRepository.ts:195`; decrypt exemplar `client-clinical-context.ts:484`.
- **New defect:** `toObject()` copies plaintext `messageText` into sys-events. Only the ciphertext is stripped (:31).

### Design deltas
- **Payload.** `data = { consultationId, encounterSeq, patientId, lifecycleVersion, processingReason }`. `encounterSeq` falls back to `consultation.currentEncounterSeq`.
- **Patient name.** New `patientDisplay: { field }` marker in the open-binding grammar: singleton, STRUCTURED kind, cardinality ONE (`openBindingsFromDefinition`). On NOTE_READY or NOTE_FAILED the producer:
  1. finds the consultation's newest ContextItem that has a `contextSchemaVersionId`;
  2. reads that version's binding;
  3. calls `findLatestByKindKey`, then decrypts, parses, and reads `payload[field]` (trimmed, at most 200 characters).
- **Missing name.** No marker, item or value, or a decrypt or parse failure, means no name and no error.
- **Body.** `messageText` is fixed copy with no name. `messageContent = { patient: { displayName } }` only when a name is found. The response exposes `patient?.displayName`, decrypted with `Promise.all` over at most 100 rows.
- **Sys-events** strip `messageText`, `messageRichText` and `messageContent` as well as the ciphertext.
- **Gate abandon** sets `category: GATE_ABANDONED`.
- **Retention.** `notifications.inbox.retentionDays` defaults to 90 (bounds 1–365). A daily sweep resolves it per tenant, takes a `SET NX EX` lock and soft-deletes.
- **TASK-1101.** `STOPPED + IDLE + TRANSCRIPT_READY` gives `isNoteReady` = false, so no notification is written.

### TDD additions
1. The name is copied when the marker and value exist.
2. Marker absent, value absent, or a decrypt failure: no name and no error.
3. The name never appears in `title`, `data`, SSE frames, sys-events or audit.
4. Retention defaults to 90 days and rows past the window are soft-deleted.
5. TRANSCRIPT_READY writes no NOTE_READY.
6. A guardrail hold writes nothing.
7. The `patientDisplay` grammar is a singleton, STRUCTURED/ONE, and additive in the definition diff.

### Test-impact map
- `notification.service.test.ts`: mocks `NotificationFactory` (:130) and invents `message`/`data` (:68-69, :88-89). Rewrite against the real factory.
- `notification.service.encryption.test.ts`: uses a non-existent `NotificationType.INFO` (:111). Add assertions that the plaintext body is stripped.
- `NotificationEntity.test.ts`, `phase3c-rest-encryption.phase3c.test.ts`.
- `harness-internal.gate-abandon-close.task1001-wave5.test.ts:116-117` (category); `harness-internal.service.test.ts:404` (DI position).
- `context-schema-definition.open-bindings.task951.test.ts:116,445-469`; `definition-diff*.test.ts`.
- `notification.controller.test.ts`; `service-account-seed.test.ts`.
- e2e: `admin-golden-sets-webhooks.spec.ts:160,183`, `task-776-route-authz-matrix.spec.ts`, `task-776-audit-phi-scrub.spec.ts`.
- Regenerate vox-node `resources/admin/schemas.ts`.

### Lanes (branch `task-1104/<lane>`; merge L1 → L2 → (L3 ∥ L4))
| Lane | Agent / tier / effort | Files owned |
|---|---|---|
| L1 db+domain | hope-lane / sonnet / medium | `notification.prisma`, the `enums.prisma` hunk, seed `94-service-account.ts`, `packages/domains/**/Notification*`, `NotificationCategory`, new `ContextItemRepository.findLatestContextSchemaVersionId` |
| L2 services | hope-lane-deep / opus / high | `services/notification/**`, `context-schema-definition.ts` (`patientDisplay`), the notifications descriptor and `settings-registry/registry.ts`, both scope registries, a one-line `category` change in `harness-internal.service.ts` |
| L3 api | hope-lane / sonnet / medium | `modules/notification/**`, `auth.controller.ts` (namespace and mint check), `openapi/tags.ts`, e2e specs |
| L4 sdk | hope-lane / sonnet / medium | vox-node `resources/notifications.ts`, `client.ts`, `resources/index.ts`, `types/consultation-context-schema.ts`; vox `core/constants.ts`, `hooks/useNotifications.ts`, `hooks/index.ts`; changeset |

The orchestrator authors the migration and regenerates the five artifacts. The lane does not touch `consultation.controller.ts`, `consultation.service.ts`, `packages/types/src/consultation-lifecycle.ts` or `lifecycle/**`.

Files shared with other tickets:
- `enums.prisma` and `settings-registry/registry.ts`: TASK-1101.
- `apikey-scopes.registry.ts` and `service-account-scopes.registry.ts`: TASK-1103.
- `context-schema-definition.ts`: TASK-1115.

### Gates
- **② each lane:** `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`, plus typecheck and lint of the touched packages. L1 also runs `gen:entity:check` and `gen:factory:check`. Lanes never run `db:*`, `pnpm install`, `gen:mapper` or Docker.
- **③:** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]` and the `gen:*:check` scripts. Then the five artifacts and their checks, and `pnpm test:integration` (`notification-inbox.integration.test.ts`). Then `RESET_DB=false npx dotenv -e .env.test -- npx playwright test notification-inbox task-776-route-authz-matrix task-776-audit-phi-scrub admin-golden-sets-webhooks`.

### Open questions (Phase B)
- PB-1: `patientId` may be an MRN/UHID. Recommendation: plaintext `data` only, and left out of SSE frames.
- PB-2: The seeded ALaaS schema (`07g`) has no patient-name field. Who adds the marker?
- PB-3: Should the admin-console field-role table support `patientDisplay` in v1?

## Implementation Summary
W1 implemented: Notification inbox columns + migration; inbox repository/service with owner resolution; NOTE_READY/NOTE_FAILED producer (isNoteReady, per-write dedupe key); patientDisplay marker → patient name in the encrypted body only; per-user SSE + single-use ticket and tenant SSE for service accounts; 90-day retention with events; vox-node `hope.notifications` + `useNotifications`; DTO body-drop and sys-event plaintext/patientId leaks fixed.

**Gate ③ evidence (2026-11-01, dev-2.3 @ c170ce86e):**
- Unit: applications 22,349 passed | 4 skipped; api 5,646 passed | 5 skipped; vox 3,588; vox-node 935; types 284. `vitest related` over the last mapper fix: 1,341 files / 16,908 tests passed.
- Typecheck green (api, applications, types, vox-node, vox, admin-console). Generator checks `gen:model|entity|factory:check` 0 errors. Artifacts regenerated; `api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check` green.
- Integration: `notification-inbox.integration.test.ts` 3/3 passed (real Vault-backed SecretsService).
- e2e (live test gateway 8968, `RESET_DB=false`, after a `RUN_SEED=all` reset): **275 passed, 1 failed, 17 skipped**. The failure is `task-933-service-account-consultation` "recording/start must record the governing run": an environment gap already recorded in TASK-1112 before this work (no Temporal harness worker locally). With the harness down, `task-779-core-business` passes 8/8; with the harness up but no worker, its summary test gets a 502 (environment-dependent).
- Boot audits (service-account surface, API-key exemptions) passed: the test gateway booted with the new routes.
- Reviews: correctness and security/tenancy/PHI found no blockers. Two majors and five minors were fixed TDD (see Change History).
- NOT RUN: harness pytest (no harness change); full-stack e2e with the Temporal worker and STT weights.

## Change History
- 2026-10-26 — Drafted from ALaaS coverage assessment G-05.
- 2026-10-31 — Owner ruled on all ODs (see Owner Decisions). Owner approved the five-ticket program plan: Phase A re-verification, Phase B detailed plans with a second approval gate, waves 1104+1103+1101 → 1100 → 1105, merges into `dev-2.3`, pushes to `origin`. Implementation not yet approved.
- 2026-10-31 — Phase B plan refresh: citations re-verified, OD-2 revised (optional name via `patientDisplay` marker), OD-4 = 90 days, test-impact map and lanes added.
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved.
- 2026-11-01 — W1 L1 (`ee9f6a9bb`) + L2 (`e6db06186`) merged, plus orchestrator fix `0823e0ac9` (filter map). Deviations: inbox scopes live in `CONSULTATION_REALTIME_SCOPE_SOURCES` (TASK-1102 precedent; the boot surface audit rejects a new family); the service nulls `resourceSubscriptionId` after the factory (follow-up: fix the factory default); the producer reuses worker session kind `note-written-event`; SSE frames add `userId` for tenant-stream routing; retention soft-deletes per row (bounded; follow-up: `softDeleteOlderThan`).
- 2026-11-01 — W1 review fixes merged (`task-1104/w1-fix` @ d1788cd2a): (1) MAJOR: the dedupe key is `note:<cid>:v<version>:s<seq>:<at>:<category>`, so a regenerated note notifies again while a re-delivered event still dedupes (trade-off: an AWAITING_REVIEW reason change writes a second NOTE_READY). (2) The 'read' SSE frame carries `read: boolean`, and a new 'expired' frame follows a retention sweep. (3) `metaData.data` (patientId) is stripped from every Notification sys-event. (4) Retention emits an ids-only ResourceDeleted per row plus an owner badge refresh.
- 2026-11-01 — Owner confirmed closure. Status: Completed; README moved to docs/archive/.
