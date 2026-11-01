# TASK-1103 — Consultation list, patient history and note versions for machine callers acting for a named clinician

**Status:** Completed · **Type:** feature (+ one bugfix) · **Branch:** `dev-2.3` · **Source:** ALaaS coverage gap G-04 (2026-10-26) · **Stories:** US-02, US-03 (P0)

## Summary
The ALaaS server (vox-node, service account) cannot build "View AI Data" or the revision drawer: `GET consultations`, patient history and the summary/context version routes declare no `svcScopes`, `list` and patient history are pinned to the JWT user, and vox-node has no list/versions methods.
Owner ruled on OD-1..OD-6 on 2026-10-31 (see Owner Decisions, which override the older recommendations in the tables below). OD-4 changed: `visitType` is filtered through `Encounters: { some: { visitType } }` with NO new column and NO migration; visit-type SORT stays client-side (US-02-AC3 is partly server-side).
Approach: reuse the existing `svc:consultation:{session,report}:*` scopes, copy the TASK-933 `clinicianUserId` posture from `open`, add a validated list-filter DTO, bind version reads to their consultation (fixes F-3), and record EMR sync as a `Tag` on the `ContextItemVersion`. Offset pagination stays (OD-6). Layers: services, API, artifacts, SDKs. No database layer.
Next step: Phase B plan approval (second gate), then wave 1 runs in parallel with TASK-1101 and TASK-1104 under the file partition in "Agent execution plan".

## Requirement Analysis

### Problem (ALaaS PRD, `ALaaSDocs/docs/technical/rtm.csv` rows US-02-AC1..6, US-03-AC1..4; module 09 / UC-09)
| AC | Paraphrase | HOPE part |
|---|---|---|
| US-02-AC2 | "View AI Data" opens the patient's past sessions | list / patient history reachable by the ALaaS service account, for the launching clinician |
| US-02-AC3 | Columns Date, Department, Visit Type, Duration, Status are sortable | server `sort` on date / department / status; visit type and duration sort client-side (OD-4 b; derived from `encounters`), so this AC is partial on the server |
| US-02-AC4 | Dropdown and date filters narrow the rows | `from`, `to`, `departmentId`, `status`, `visitType` |
| US-02-AC5 | Progressive search as the user types | `q` (see OD-3) |
| US-02-AC6 | Empty state | `data: []`, `count: 0` (already true) |
| US-03-AC2 | Revisions newest first | already true (`ContextItemVersionRepository.ts:22-27`, `versionNumber desc`) |
| US-03-AC4 | Each revision shows timestamp, editor, **EMR sync status** | new per-version `externalSync` |
| US-03-AC5 | Full content per revision | `…/versions/:n` reachable by machine callers |

Consumers: the ALaaS server via `@arcaai/vox-node` (service account, primary); browser `@arcaai/vox` (`useArca().listConsultations`, `useArcaSummary` versions) for parity; admin console unaffected (it uses `admin/consultations/*`).

### Acceptance criteria
| # | Criterion |
|---|---|
| AC-1 | `GET consultations`, `GET consultations/patient/:patientId/history`, `GET consultations/:id/summary/:contextItemId/versions`, `GET …/summary/:contextItemId/diff`, `GET …/context/:contextId/versions`, `GET …/context/:contextId/versions/:versionNumber` and `GET …/summary/:contextItemId/tags` carry `@RequiredSvcScopes` (session/report **read**) and appear so in a regenerated `apps/api/route-manifest.json`. |
| AC-2 | A service account calling `GET consultations` or patient history MUST send `clinicianUserId` → else 400 `CLINICIAN_REQUIRED`. A clinician not in the bound tenant → 404. The result is exactly what that clinician would see with a JWT (own rows + shared-patient rows when the tenant's sharing gate is on). |
| AC-3 | A human JWT caller that sends `clinicianUserId` gets 400 `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER` unless OD-1 (b) is chosen. An API key acts for its bound user; naming another clinician follows OD-1. |
| AC-4 | `GET consultations` accepts `from`, `to` (ISO `YYYY-MM-DD`, inclusive, on `appointmentDate`), `departmentId` (UUID), `status` (seven-value `ConsultationStatus`, repeatable), `processing`, `visitType` (`new-visit`/`revisit`), `sort` (`field:asc|desc` from an allow-list), `q` (per OD-3), `page`, `limit` (1..100). Unknown params, bad values, `from > to` and unlisted sort fields → 400 (validation pipe runs on a real class DTO). |
| AC-5 | Version reads verify the context item belongs to `:id` → 404 otherwise (fixes a same-tenant read-across today, see Current State F-3). |
| AC-6 | `PUT consultations/:id/summary/:contextItemId/versions/:versionNumber/external-sync` (svc `svc:consultation:report:write`, key `consultation:report:write`) records `{ target, status, syncedAt, externalRef? }` idempotently per `(version, target)`; versions responses carry `externalSync[]`; list items carry `noteSync` for the latest note version (OD-5). Writes broadcast a sys-event. |
| AC-7 | `@RequiresConsent(HISTORY_RETRIEVAL)` on patient history records a machine caller as `actor.kind: 'service'` with its principal id, not `kind: 'user'` with an undefined id. |
| AC-8 | vox-node gains `consultations.list(query)`, `consultations.patientHistory(patientId, query)`, `consultations.contextVersions(...)`, `summaries.versions(...)`, `summaries.version(...)`, `summaries.diff(...)`, `summaries.setExternalSync(...)`; browser `ListConsultationsParams` matches the gateway query exactly. Changeset bumps the SDK family minor (5.1.0 → 5.2.0). |
| AC-9 | Route-authz matrix, credential-class depth spec and a cross-tenant spec cover every changed route; all five API artifacts regenerated and their checks green. |

### Out of scope
- Full-text search over note content (encrypted; see OD-3 option C — separate ticket if wanted).
- A per-user notification inbox (G-05), capture lock (G-06), recording wrapper (G-16).
- Admin-plane `admin/consultations/*` (already machine-reachable via `svc:admin:consultation-admin:manage`).
- Server-side sort by duration (derived from encounters; ALaaS sorts the page).
- Writing to the EMR itself — ALaaS writes Behive and then calls AC-6.

### Owner decisions required
| ID | Question | Options | Recommendation |
|---|---|---|---|
| OD-1 | Who may a machine list/history FOR? | (a) Service account: must name `clinicianUserId`; API key: bound user only, may name another only if the bound human is SUPER_ADMIN/TENANT_ADMIN in this tenant (the TASK-974 DNA-ingest rule); human JWT: never. (b) as (a) but tenant admins on JWT may also name a clinician. (c) Service account may omit it and list tenant-wide (mirrors `verifyConsultationAccess` machine branch, `consultation.controller.ts:600`). | **(a)** — least PHI exposure, same shape as `open` (`:506`) and DNA ingest. (c) turns one ALaaS credential into a tenant-wide patient index. |
| OD-2 | Patient history for a machine: whose relationship gates it? | (a) the named clinician's (`doctorHasPatientRelationship(clinicianUserId, …)`); (b) tenant-wide for a service account. | **(a)**, consistent with OD-1. Note the asymmetry it leaves: `GET consultations/:id` stays tenant-wide for a service account (TASK-933 §3.3). Flag for a later ticket, do not widen here. |
| OD-3 | `q` when `ContextItem` / `ContextItemVersion` content is Vault-Transit ciphertext (`consultation.prisma` §ContextItem `encryptedContent`; plaintext column dropped) | (a) Drop `q`; ALaaS filters the fetched page client-side. (b) `q` matches plaintext, non-PHI-text columns only: `externalRef`, `patientId`, department name, doctor display name (ILIKE, min 2 chars). (c) Blind-index / search table over decrypted summaries (new PHI index; L, own ticket). | **(b) + (a)**: server narrows on columns, ALaaS does keyword match over summaries it already decrypts per row. The backlog's "ILIKE over the latest summary text" is impossible as written (C-xx: none; new conflict → add to `07-prd-hope-conflicts.md`). |
| OD-4 (SUPERSEDED by Owner Decisions: option b, no column) | `visitType` filter/sort — `Consultation` has no column; the response derives it from the current encounter, then `metadata.visitType`, then the parent link (`consultation.dto.mapper.ts:50-55`) | (a) Add `Consultation.visitType String?` (denormalised, written at open/encounter-append by the same resolver, back-filled from the current `ConsultationEncounter.visitType`), indexed `(tenantId, doctorId, visitType)`. (b) Filter on `Encounters: { some: { visitType } }` (approximate: any encounter, not the current). (c) No server filter. | **(a) was recommended; the owner chose (b).** The original reasoning: `open-markers.ts:6-11` names the column as the upgrade path "for the day one of these needs an index"; this is that day. Migration via shadow DB. |
| OD-5 | Where EMR-sync status lives, given `ContextItemVersion` is immutable (trigger `context_item_version_immutability_guard`, migration `20261005160100_task_1045_consultation_lifecycle/migration.sql:426-448`) | (a) `Tag` row: `resourceTypeName = ContextItemVersion`, `resourceId = version.id`, `tagKey = external-sync:<target>`, `tagValue = COMMITTED|FAILED|ISOLATED`, `metaData = {syncedAt, externalRef, actor}`; unique key `Tag_tenantId_resource_key_unique` gives one status per (version, target). (b) New append-only `ContextItemVersionSync` table (history of every attempt). (c) Free summary tag on the `ContextItem` (backlog option) — per item, not per revision; fails US-03-AC4. | **(a)** — no schema change, `ResourceType.ContextItemVersion` already exists (`packages/domains/src/enums/generated/ResourceType.ts:29`), sys-events come from `TagService`. Choose (b) only if an attempt history is a compliance need. The backlog's `ContextItemVersion.metadata.externalSync` would raise `restrict_violation`. |
| OD-6 | Pagination | (a) Keep offset (`page`/`limit`, `count`), cap `limit` at 100. (b) Opt-in keyset (`cursor`) via `packages/applications/src/common/cursorPagination.ts`. | **(a)** — the route, browser SDK (`useArca.ts:521-545`, normalises `count`→`total`) and multi-column sort are offset-shaped; a keyset cursor needs a composite key per sort field. Per-patient lists are small (tens of rows). Revisit if a clinician-wide list exceeds ~10k rows. Version lists stay unpaginated arrays. |

## Current State Evaluation

### What exists (re-verified 2026-10-31 at HEAD `056723b92`, after TASK-1102)
| Item | Evidence |
|---|---|
| Route scopes (manifest) | `apps/api/route-manifest.json`: `GET /consultations`, `/patient/:patientId/history`, `/patient/:patientId/date/:date`, `/:id/summary/:contextItemId/{versions,diff,tags,provenance}`, `/:id/context/:contextId/versions[/:versionNumber]`, `/:id/context/shared` all have `svcScopes: []`; `apiKeyScopes: ['consultation:session:write']` (class default; still `svcScopes: []` in the regenerated manifest at HEAD, re-checked). |
| Reusable scopes | `svc:consultation:session:read`, `svc:consultation:report:{read,write}` already in `packages/applications/src/services/serviceAccount/service-account-scopes.registry.ts`; API-key twins in `apikey-scopes.registry.ts`. **No new scope needed.** |
| `list` handler | `consultation.controller.ts:985` — `@Query() PaginatedQuery & { patientId? }`, `doctorId: this.getDoctorId()` (`:408`, throws 401 for a service account: it is never on CLS `user`). |
| Patient history | `getPatientHistory` `:1006` (carries `@RequiresConsent(HISTORY_RETRIEVAL)`), `verifyPatientAccess` `:706` also uses `getDoctorId()`; service `getPatientHistoryPaginated` (`consultation.service.ts:2046`) tenant + patient, sorted `appointmentDate desc`. |
| List service | `consultation.service.ts:2113` `listConsultations` → `ConsultationRepository.findPaginatedWithSharedAccess` (`packages/domains/src/repositories/generated/core/ConsultationRepository.ts:333`, `where` built at `:349`, `patientId` added at `:356`) / `countWithSharedAccess` (`:384`, `where` at `:392`). The two build the same `where` independently; every new filter MUST be added to both (or to one shared builder). |
| Filters already built for admin | `listConsultationsForTenant` (`consultation.service.ts:2189`) has `departmentId/status/processing/sort`; sort allow-list `CONSULTATION_SORTABLE_FIELDS` + `parseConsultationSort` (`packages/applications/src/services/consultation/consultation/dto/consultation-sort.ts:10-56`). |
| TASK-933 posture to copy | `resolveActingClinicianId` (`consultation.controller.ts:506`, codes `CLINICIAN_REQUIRED`, `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`); `callerOf` (`:464`) distinguishes service-account / api-key (with `boundUserId`) / jwt. |
| Item-bound version reads (admin plane) | `ConsultationHistoryService.listItemVersions/getItemVersion/diffItemVersions` (`packages/applications/src/services/consultation/history/consultation-history.service.ts:705-790`; grep again before use), `loadItem` asserts `item.consultationId === consultationId` (`:891-895`). |
| Consent guard | `apps/api/src/guards/patient-consent.guard.ts:84-98` (re-checked at HEAD) always sends `actor: { userId: user?.id, kind: 'user' }`; `IConsultationConsentService.ts:5` already allows `'service'`. |
| vox-node | `packages/vox-node/src/resources/consultations.ts` (no `list`/history), `consultation-summaries.ts:57-170` (no `versions`). SDK family at 5.1.0. |
| Browser SDK | `useArca().listConsultations` (`packages/agentic-sdk-v2/src/hooks/useArca.ts:521-545`), `ListConsultationsParams` (`:54-61`); summary versions `useArca.ts:1336`, endpoints `core/constants.ts:203-256`. |
| Visit type storage | `ConsultationEncounter` (`consultation.prisma:149`, `visitType String` `:162`); `Consultation.Encounters ConsultationEncounter[]` `:107`; `Consultation` has no `visitType` column. The response derives it (`consultation.dto.mapper.ts`, current encounter first). |
| Tests to extend | see "Test-impact map". |

### Findings (code vs backlog, and defects)
| ID | Finding |
|---|---|
| F-1 | **API keys already reach `list`** (scope `consultation:session:write`) and act for their bound user; only service accounts are deny-by-default. Backlog G-04 says "machine callers are denied" — true for service accounts only. |
| F-2 | Browser `ListConsultationsParams` sends `doctorId`, `departmentId`, `hasSummary` (`useArca.ts:54-61`) that the gateway silently drops: the handler reads only `page/limit/patientId`, and the intersection-typed `@Query()` disables the validation pipe (documented in `consultation-sort.ts:27-36`). |
| F-3 | **Bug:** `getSummaryVersions`, `getContextVersions`, `getContextVersion` (`getSummaryVersions` `:2344`, `getContextVersions` `:2195`, `getContextVersion` `:2208`) check access to `:id` and then read ANY `contextItemId` in the tenant (`context.service.ts` `getVersionHistory` `:1264`, `getVersion` `:1277` have no parent check; `diffSummaryVersions` calls `diffVersions` the same way). A doctor with access to consultation A reads summary versions of consultation B. Same-tenant only (`ContextItemVersion` is in `TENANT_SCOPED_MODELS`, `tenant-scope.ts:56`). `diffVersions` asserts tenant only (`:1290-1297`). |
| F-4 | `listConsultations` includes shared-patient rows without consulting the tenant sharing gate, while `verifyConsultationAccess` (`:600`, refusal near `:641`) refuses them when the gate is off — list shows rows `GET :id` then 403s. |
| F-5 | Backlog says summary `…/versions/:n` exists; only the **context** route has `:versionNumber` (manifest). A summary is a context item, so that route serves it; vox-node `summaries.version()` calls it. |
| F-6 | Backlog's `externalSync` on `ContextItemVersion.metadata` is blocked by the immutability trigger (OD-5); backlog's `q` over summary text is blocked by encryption (OD-3). |
| F-7 | `verifyConsultationAccess` / `verifyConsultationOwnership` throw 403 (`ForbiddenException`) for a same-tenant non-owner; that is existing posture, unchanged here (cross-tenant is 404 via `getById`). |

**Drift since 2026-10-26 (TASK-1102 touched `consultation.controller.ts`, `consultation.prisma`, `vox-node resources/consultations.ts`, `route-manifest.json`, `service-account-scopes.registry.ts`):** all line numbers above were re-grepped at HEAD; the `svcScopes: []` state of every AC-1 route is unchanged; no `visitType` column was added by 1102.

Related tickets in `docs/implementation/`: TASK-1079 (version reads name the tenant, `ContextItemVersionRepository.ts:30-31`). TASK-933/950/974/1045 are cited by code comments only (their READMEs are archived, not read).

## Implementation Plan

### Design

**`GET /api/v1/consultations`** — new class DTO `ListConsultationsQuery` (replaces the intersection type so the pipe validates).
```
GET /api/v1/consultations?clinicianUserId=<uuid>&patientId=MRN-0001&from=2026-01-01&to=2026-10-26
    &departmentId=<uuid>&status=STOPPED&status=APPROVED&visitType=revisit&sort=appointmentDate:desc&q=card&page=1&limit=25
X-Service-Account-Token: <token>      X-Hope-Lifecycle: 2
→ 200 { "data": [ConsultationResponse & { "noteSync": { "versionNumber": 3, "targets": [{ "target": "behive", "status": "COMMITTED", "syncedAt": "2026-10-26T09:12:00Z" }] } | null }], "count": 7, "page": 1, "limit": 25 }
```
| Param | Rule | Error |
|---|---|---|
| `clinicianUserId` | UUID; per OD-1 | 400 `CLINICIAN_REQUIRED` / `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`; 404 not in tenant |
| `from`,`to` | `IsISO8601({strict})` date; `from ≤ to` | 400 `DATE_RANGE_INVALID` |
| `status` | array of `ConsultationStatus` (seven values) | 400 |
| `processing` | `ConsultationProcessing` | 400 |
| `visitType` | `new-visit` \| `revisit` (vocabulary from `visit-type.catalogue.ts`, not restated). Filter = `Encounters: { some: { visitType } }` (OD-4 b: matches a consultation if ANY of its encounters has that type, not only the current one; document this on the `@ApiQuery`) | 400 |
| `sort` | `parseConsultationSort` with an extended allow-list: existing 4 + `departmentName`. NO `visitType` sort (OD-4 b): the client sorts the page by the derived visit type | 400 |
| `q` | OD-3(b): 2–64 chars, ILIKE on `externalRef`, `patientId`, `Department.name`, doctor profile name | 400 |
| `limit` | 1..100, default 10 | 400 |

**Patient history** — same DTO subset (`clinicianUserId`, `from`, `to`, `departmentId`, `status`, `sort`, `page`, `limit`); relationship check uses the acting clinician (OD-2).

**Version reads** — controller delegates to an item-bound path (`loadItem`-style assert `item.consultationId === :id` → 404) for summary versions, context versions, `:versionNumber`, diff. Each `ContextItemVersionResponse` gains `externalSync: Array<{ target, status, syncedAt, externalRef | null }>` (empty array when none).

**EMR sync write (OD-5 a)**
```
PUT /api/v1/consultations/{id}/summary/{contextItemId}/versions/{n}/external-sync
{ "target": "behive", "status": "COMMITTED", "syncedAt": "2026-10-26T09:12:00Z", "externalRef": "CN-778812" }
→ 200 { "target": "behive", "status": "COMMITTED", "syncedAt": "...", "externalRef": "CN-778812", "versionNumber": 3 }
```
`target` `^[a-z][a-z0-9-]{1,31}$`; `status` enum `COMMITTED|FAILED|ISOLATED`; `externalRef` ≤ 128 chars, not PHI by contract (document it). Idempotent upsert on `(tenant, ContextItemVersion, versionId, external-sync:<target>)`; write gate = `verifyConsultationOwnership`; a machine caller is recorded as actor in `metaData.actor` (`callerOf`). Not OCC-guarded: last write wins per target (the tag's own `_version` is not exposed — document). Sys-event `ResourceCreated|ResourceUpdated` with `ResourceType.Tag` via `TagService`.

**Settings:** none. No new configuration key; the sharing gate is the existing `enable-consultation-sharing` cascade read (`isSharingEnabled`). `limit` cap 100 is a protocol bound like `MAX_CURSOR_LIMIT` (`cursorPagination.ts:22`).

### Layer order
Database layer: NONE (OD-4 b). No `consultation.prisma` edit, no migration, no `gen:*`. `Encounters` is an existing relation; the filter needs no index change (lookup is by `consultationId`; encounters per consultation are few).

| # | Layer | Files |
|---|---|---|
| 1 | Domain | `packages/domains/src/repositories/generated/core/ConsultationRepository.ts`: replace the ad-hoc `where` in `findPaginatedWithSharedAccess` (`:333`) and `countWithSharedAccess` (`:384`) with ONE private builder fed by a typed `ConsultationListFilter` (date range on `appointmentDate`, `departmentId`, `status[]`, `processing`, `visitType` -> `Encounters: { some: { visitType } }`, `q`, `patientIdFilter`, `sharedPatientIds`, `sort`); both methods call it so count and page can never disagree. For the history route add a matching optional filter path. `TagRepository` upsert-by-key if absent. |
| 2 | Services | `consultation/dto/list-consultations.query.ts` (new class DTO), `consultation-sort.ts` (extended allow-list; separate user-plane constant so the admin grid is unchanged), `consultation.service.ts` (ONLY `listConsultations` `:2113` and `getPatientHistoryPaginated` `:2046`; plus a small `assertClinicianInTenant` reuse if not present), `context.service.ts` (`getVersionHistory` `:1264`, `getVersion` `:1277`, `diffVersions`: take `consultationId`, assert the parent, 404), `tag.service.ts` `upsertByKey`, new `consultation/external-sync/external-sync.service.ts` (+ interface, module, DTOs, mapper) |
| 3 | API | `consultation.controller.ts` (functions listed in "File-collision contract" below), `patient-consent.guard.ts` (actor kind), `@ApiQuery`/`@ApiResponse` 400/404 docs |
| 4 | Artifacts | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin` (last should be a no-diff), committed together |
| 5 | vox-node | `resources/consultations.ts` (`list`, `patientHistory`, `contextVersions`, `contextVersion`), `resources/consultation-summaries.ts` (`versions`, `version`, `diff`, `setExternalSync`), types in `src/types/*`, `README` section |
| 6 | Browser SDK | `hooks/useArca.ts` `ListConsultationsParams` = gateway query (drop dead `doctorId`/`hasSummary`, add the new ones; `@deprecated` note one release), `core/constants.ts` endpoint, `useArcaSummary` `setExternalSync` |
| 7 | Docs | ticket README, `docs/traceability/index.md` rows, `.changeset/task-1103-consultation-history.md` (minor, fixed group) |

### File-collision contract with TASK-1101 (same wave 1)
TASK-1101 edits, in the same two files, the `stop` handler (`consultation.controller.ts:1171`, via the stop paths), the `summary/async` handler (`:2478`, the OD-4 409), and `ConsultationService.openEpisode` (`consultation.service.ts:1496`, the `summaryTrigger` stamp). TASK-1103 does NOT touch those.

TASK-1103 edits ONLY these functions:
| File | Functions |
|---|---|
| `apps/api/src/modules/consultation/consultation.controller.ts` | `list` (`:985`), `getPatientHistory` (`:1006`), `verifyPatientAccess` (`:706`, takes the acting clinician), `getContextVersions` (`:2195`), `getContextVersion` (`:2208`), `getSummaryVersions` (`:2344`), `diffSummaryVersions` (`:2375`), `getSummaryTags` (`:2395`, scope decorator only), NEW private `resolveListClinician` beside `resolveActingClinicianId` (`:506`), NEW `setExternalSync` handler after the summary tags block, and ONE appended optional constructor parameter (the external-sync service, via the existing `wired()` pattern at `:398`) |
| `packages/applications/.../consultation/consultation.service.ts` | `getPatientHistoryPaginated` (`:2046`), `listConsultations` (`:2113`) only |

Merge order inside wave 1: TASK-1101 L3 (controller) and TASK-1103 W1-API both edit `consultation.controller.ts` in different functions; the orchestrator merges them one after the other and re-runs the controller unit tests (gate 3), never in parallel worktrees on the same branch. The constructor parameter append is the one textual-conflict risk: 1103 appends last, rebases onto 1101's merge.

### TDD test list (RED first)
| # | Level | File | Asserts |
|---|---|---|---|
| T1 | unit | `apps/api/src/modules/consultation/__tests__/consultation.controller.list.task1103.test.ts` | SA without `clinicianUserId` -> 400 `CLINICIAN_REQUIRED`; JWT with it -> 400 `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`; API key bound user used; API key naming other clinician -> 400 unless bound human is admin (OD-1 a) |
| T2 | unit | same | Reflector metadata: `REQUIRED_SVC_SCOPES` present on all AC-1 handlers |
| T3 | unit | `packages/applications/src/services/consultation/consultation/__tests__/list-consultations.query.test.ts` | validation: bad date, `from>to`, unknown sort field (incl. `visitType:asc`), `limit=101`, unknown param (forbidNonWhitelisted), `visitType` outside the catalogue |
| T4 | unit | `.../consultation/__tests__/consultation.service.list.task1103.test.ts` | filter -> repository call shape; `visitType` becomes `Encounters.some`; sharing gate OFF excludes shared rows (F-4); clinician not in tenant -> 404 |
| T5 | unit | `packages/domains/src/repositories/__tests__/ConsultationRepository.list-filter.test.ts` | the page and the count use the IDENTICAL `where` for every filter combination; `q` touches only plaintext columns; `Encounters.some.visitType` present only when set |
| T6 | unit | `.../context/__tests__/context.service.versions.task1103.test.ts` | item of another consultation -> 404 (F-3, RED today) |
| T7 | unit | `.../external-sync/__tests__/external-sync.service.test.ts` | upsert idempotent per target; version of another item -> 404; sys-event broadcast; actor recorded |
| T8 | unit | `apps/api/src/guards/__tests__/patient-consent.guard.test.ts` (extend) | SA -> `actor.kind: 'service'` with principal id |
| T9 | unit | `packages/vox-node/src/resources/__tests__/consultations.list.test.ts`, `consultation-summaries.versions.test.ts` | URL + query encoding (repeated `status`), no `X-Tenant-Id` on SA, `X-Hope-Lifecycle: 2` |
| T10 | unit | `packages/agentic-sdk-v2/src/hooks/__tests__/useArca.listConsultations.test.ts` | params serialised; dead params absent |
| T11 | e2e | `apps/api/tests/e2e/task-1103-consultation-history-machine.spec.ts` | four credential classes x list/history/versions/external-sync; 400/404 codes; every filter incl. `visitType` across a two-encounter consultation (matches on a non-current encounter, documented); newest-first |
| T12 | e2e | `apps/api/tests/e2e/consultation-history-list-cross-tenant.spec.ts` | SA of tenant A naming a tenant-B clinician -> 404; version of tenant-B item -> 404; same-tenant other-consultation item -> 404 |
| T13 | e2e | `task-776-route-authz-matrix.spec.ts` | regenerated manifest drives it; no hand edits unless an assertion shape changes |

(The former T11 integration test for the column back-fill is deleted with OD-4.)

### Test-impact map
Found by grepping the changed symbols (`listConsultations`, `getPatientHistoryPaginated`, `findPaginatedWithSharedAccess`, `countWithSharedAccess`, `getVersionHistory`, `getVersion`, `getContextVersions`, `getSummaryVersions`, `diffVersions`), the changed routes, and `svcScopes`, at HEAD `056723b92`.
| Existing test / artifact | Why it is affected | Action |
|---|---|---|
| `apps/api/src/modules/consultation/__tests__/consultation.controller.test.ts` | calls `list`, `getPatientHistory`, `getContextVersions`; new query DTO, new `verifyPatientAccess` argument, constructor gains a parameter | update in the same commit |
| the other 5 controller specs that `new ConsultationController(...)` (e.g. `consultation.controller.service-account.task933.test.ts`, `...svc-plane.task1045.test.ts`) | constructor arity (new trailing optional parameter, so they should still compile) | run; fix only if arity breaks |
| `packages/applications/src/services/consultation/consultation/__tests__/consultation.service.test.ts`, `consultation.service.list-lifecycle-view.task1066.test.ts` | mock `findPaginatedWithSharedAccess` / `countWithSharedAccess` and the `listConsultations` / `getPatientHistoryPaginated` signatures | update call shapes |
| `packages/applications/src/services/consultation/context/__tests__/context.service.test.ts` | `getVersionHistory` / `getVersion` gain a `consultationId` parent assert | update; add the 404 case |
| `apps/api/src/guards/__tests__/patient-consent.guard.test.ts`, `apps/api/src/bootstrap/__tests__/consent-route-coverage-audit.test.ts` | actor kind changes for SA; the route set must keep covering `HISTORY_RETRIEVAL` | extend / run |
| `apps/api/src/openapi/__tests__/operation-security.test.ts` | pure function over `svcScopes`; no route data | run only |
| `apps/api/tests/e2e/task-933-service-account-consultation.spec.ts` (`GET /consultations` with API key at `:228`), `task-776-route-authz-matrix.spec.ts`, `task-776-credential-classes.spec.ts` | `GET /consultations` becomes SA-reachable; the matrix is manifest-driven and the credential-class spec asserts what an SA can reach | run; re-pin expectations the matrix derives only if an SA "denied" case is hard-coded for these routes (grep result: none found) |
| `consultation-history-cross-tenant.spec.ts`, `consent-abac.spec.ts`, `task-779-core-business.spec.ts` | call `patient/:patientId/history` and the version routes | run in gate 3 |
| `packages/agentic-sdk-v2/src/hooks/__tests__/useArca.api.test.ts`, `useArca.wsH.test.ts`, `core/__tests__/constants.test.ts`, `packages/vox-node/src/core/__tests__/url.test.ts` | `ListConsultationsParams`, endpoint constants, URL builder | update for the new params |
| admin console `apps/admin-console/src/features/consultations/api/__tests__/consultations-api.test.ts`, `playground-consultation/**` | use the admin plane (`admin/consultations`); `listConsultations` name collision only | run, expect no change |
| `apps/api/route-manifest.json`, `openapi.json`, portal, vox-node `resources/admin/**` | five generated artifacts; `gen:admin` expected no-diff | regenerate in one commit |
| `task-776-route-authz-matrix.spec.ts` "inventory of @Public() /internal/* routes" (44) | not affected: the new route is not `@Public()` and not `/internal` | none |

### Agent execution plan
Branch naming `task-1103/<lane>`, worktree `../hope-v2-task-1103-<lane>`, all branched from the CURRENT `dev-2.3`. Lanes run gate 2 (own + related tests, typecheck, lint of touched packages). Gate 3 is the orchestrator's, once, after the final merge. Lanes never run `pnpm install`, `db:*`, Docker, or merges.
| Lane | Agent type | Tier / effort | Branch | Files OWNED | NOT to touch | Gate 2 (lane) |
|---|---|---|---|---|---|---|
| S0 re-verify (optional, this plan already re-grepped) | `hope-scout` | haiku / low | none (read-only) | - | anything | table of every `file:line` above still true |
| W1-DOM+SVC | `hope-lane-deep` | opus / high | `task-1103/svc` | `packages/domains/src/repositories/generated/core/ConsultationRepository.ts` (+ its tests), `TagRepository`, `packages/applications/src/services/{consultation/consultation/{consultation.service.ts (2 functions),dto/**},consultation/context,tag,consultation/external-sync}/**` and their unit tests T3-T7 | controller, guard, SDKs, e2e, artifacts | `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`; `pnpm --filter @arcaai/domains typecheck lint`; `pnpm --filter @arcaai/applications typecheck lint` |
| W1-API | `hope-lane-deep` | opus / high | `task-1103/api` (after W1-DOM+SVC merges; the controller needs its signatures) | `apps/api/src/modules/consultation/consultation.controller.ts` (ONLY the functions in the collision contract), `apps/api/src/guards/patient-consent.guard.ts`, unit tests T1, T2, T8 | services, SDKs, e2e, artifacts, `open`/`stop`/`summary/async` handlers | `vitest related <changed files> --run`; `pnpm api:build`; `pnpm --filter @arcaai/api lint typecheck` |
| W2-SDK | `hope-lane` | sonnet / medium | `task-1103/sdk` (after the orchestrator freezes the W1 openapi diff) | `packages/vox-node/src/resources/{consultations,consultation-summaries}.ts` + types/tests, `packages/agentic-sdk-v2/src/{hooks/useArca.ts,hooks/useArcaSummary.ts,core/constants.ts}` + tests T9, T10, `.changeset/task-1103-*.md` | `src/resources/admin/**` (generated) | `vitest related`, `pnpm sdk-node:typecheck`, `pnpm --filter @arcaai/vox typecheck lint` |
| W2-E2E | `hope-lane` | sonnet / medium | `task-1103/e2e` | `apps/api/tests/e2e/task-1103-consultation-history-machine.spec.ts`, `consultation-history-list-cross-tenant.spec.ts` (T11, T12) | product code, `globalSetup` | typecheck only; the spec is RUN by the orchestrator in gate 3 |
| R-corr | `hope-reviewer` | opus / high | none | - | - | correctness lens: filters, count equals page, `Encounters.some` semantics, F-3/F-4 |
| R-sec | `hope-reviewer` | opus / xhigh | none | - | - | tenancy/PHI lens: OD-1 posture, 404-over-403, `q` never logged, consent actor, sys-events |
| R-contract | `hope-reviewer` | sonnet / medium | none | - | - | openapi <-> vox-node <-> browser parity, changeset, deprecations |

Tier rationale (rule 14 §1): the service/API lanes decide the authorization posture and fix a PHI read-across, the verdict everything else builds on, so opus/high and never downshifted. SDK and e2e lanes implement a frozen contract, so sonnet. Security review gates the merge, so opus/xhigh; contract parity is mechanical, so sonnet. With the database lane gone (OD-4 b) there is no DB worktree. The orchestrator owns `pnpm install` per worktree, merges into `dev-2.3`, the five-artifact regeneration, and e2e runs.

### Instructions for implementers
1. Read rules 00, 01, 03, 04, 05, 08, 14 before starting; read `consultation.controller.ts:408-520` (caller helpers) end to end.
2. Copy, do not reinvent: clinician resolution mirrors `resolveActingClinicianId`; API-key "bound human must be admin to name another" mirrors the DNA-ingest controller (`DnaWritingStyleIngestController.callerOf`, rule 05 table). Read roles from the tenant-scoped role assignments, never the JWT role list.
3. Replace the `PaginatedQuery & {…}` intersection with a class DTO extending `PaginatedQuery`; every field gets class-validator + `@ApiPropertyOptional` (rule 04: undeclared fields reject).
4. Machine branch never reads CLS `userAbility`. The named clinician's shared-patient set is computed for THAT clinician; the sharing gate is read via the existing `isSharingEnabled` cascade, passed into the service (no settings read in the repository).
5. `q`: never decrypt in the list path; never log `q` (it may carry a patient name) — log its length only.
6. Version reads: reuse `ConsultationHistoryService`'s item-bound helpers or add `assertParentInScope`-style parent check in `ContextService`; answer 404 for item/consultation mismatch.
7. External sync: `TagService` currently has `create` only (`tag.service.ts:29`); add `upsertByKey` on the unique key; never touch `ContextItemVersion` rows (trigger raises).
8. Domain: NO schema change, NO migration, no `gen:*` (OD-4 b). Never run `pnpm gen:mapper`. No new `ResourceType` value is needed (Tag and ContextItemVersion exist).
9. `visitType` filter is `Encounters: { some: { visitType } }` in the ONE shared `where` builder used by both the page query and the count; never filter in memory after paging.
10. Every changed route: `@ApiTags('consultations')`, summary + description + 400/404 responses; `// AUTH-NOTE:` on routes whose real gate is imperative (list clinician rule, external-sync write).
11. Regenerate all five artifacts together and commit them in one commit; `gen:admin:check` must be a no-diff.
12. Changeset: minor for the fixed SDK group; note F-2 dead params as deprecated in the browser SDK changelog.

### Best practices / references
| Topic | Exemplar |
|---|---|
| Machine clinician posture | `consultation.controller.ts:506`; e2e `task-933-service-account-consultation.spec.ts` |
| Sort allow-list | `consultation-sort.ts`; admin `admin-consultation.controller.ts` + `__tests__/admin-consultation.controller.sort.task999.test.ts` |
| Item-bound history reads | `consultation-history.service.ts:705-795, 884-895` |
| Cross-tenant e2e shape | `consultation-history-cross-tenant.spec.ts`, `tenant-bucket-cross-tenant.spec.ts` |
| Credential depth | `task-776-credential-classes.spec.ts` (`serviceAccountToken()` exchange; no `X-Tenant-Id` with SA) |
| vox-node resource style | `resources/consultation-summaries.ts`, `withLifecycleHeader` in `consultations.ts:213-221` |

### Verification criteria
Stage 2 (each lane, own + related tests) is in the Agent execution plan. Stage 3 runs ONCE after the final merge into `dev-2.3`, by the orchestrator. Risk flags: tenancy/authz, PHI (patient history, `q`), public API/route/SDK contract. No DB-schema flag.
| Gate (stage 3) | Command | Green means |
|---|---|---|
| Changed packages + dependents | `pnpm turbo run build lint typecheck test --filter=...[origin/dev-2.3]` | pass; no new `databaseService.client` warnings |
| Five generated artifacts | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | committed together; checks no-diff; `gen:admin` produces no diff (no admin route changed); every AC-1 route shows `svcScopes` in the manifest |
| E2E (terminal 1 `pnpm test:up:api`) | `npx dotenv -e .env.test -- npx playwright test task-1103 consultation-history-list-cross-tenant consultation-history-cross-tenant task-776-route-authz-matrix task-776-credential-classes task-933 consent-abac task-779-core-business` | all pass; a spec that cannot run is reported NOT RUN with the reason |
| SDKs | `pnpm sdk-node:build sdk-node:test sdk-node:typecheck sdk-node:check:exports`; `pnpm --filter @arcaai/vox build test lint typecheck` | pass; changeset present |
| Migration | not applicable (OD-4 b: no schema change). Confirm `git diff --stat` shows no `packages/database/**` file | empty |
Evidence = pasted command output, including the RED line for each of T1-T12 before its GREEN.

### Rollout & compatibility
- No schema change and no migration (OD-4 b). Additive for service accounts (were 403). API keys keep their current scope (`consultation:session:write`) on these routes; the new external-sync write uses `consultation:report:write`.
- **Behaviour change:** same-tenant version reads of another consultation's item now 404 (F-3); shared-patient rows disappear from `list` when the tenant's sharing gate is off (F-4). Call both out in the changelog.
- No flag: the posture is fail-closed (`CLINICIAN_REQUIRED`) by construction.
- SDK family 5.1.0 → 5.2.0 (minor). Browser `ListConsultationsParams.doctorId/hasSummary` marked `@deprecated` for one release (they never worked).
- ALaaS: list with `clinicianUserId` = launching clinician, filter `patientId`; render duration from `encounters`; sort the Visit Type column on the fetched page (no server `visitType` sort); after "Save to EMR" call `summaries.setExternalSync(...)` with the approved version number; map `noteSync` to the PRD Status column ("Saved to EMR" = `COMMITTED`, "Isolated" = `ISOLATED`).
- Record OD-3 and OD-5 outcomes as new conflict rows in `ALaaSDocs/hope-coverage-assessment/07-prd-hope-conflicts.md`.

### Risks
| Risk | Mitigation |
|---|---|
| OD-1 (c) chosen later widens PHI exposure | keep the resolver in one helper so the rule changes in one place; security reviewer signs off |
| `noteSync` on list adds N tag reads | one batched `findMany` by `resourceId IN (latest version ids of the page)`; page ≤ 100 |
| `departmentName` / `q` / `Encounters.some` relation filters slow on large tenants | tenant-leading indexes exist (`Consultation_tenant_doctor_idx`, `_tenant_patient_date_idx`); `EXPLAIN` on the seeded test DB in R-corr |
| `visitType` filter matches ANY encounter, not the current one (OD-4 b, approximate) | documented on the `@ApiQuery` and in the SDK doc; T11 pins it; the column upgrade path stays open (`open-markers.ts`) |
| Count and page `where` drift apart | one shared builder in the repository; T5 asserts identity |
| Breaking the admin grid by editing the shared sort allow-list | separate user-plane allow-list constant; admin test `…sort.task999.test.ts` unchanged |

## Owner Decisions (approved 2026-10-31, owner Tap Huynh, in chat with Claude)
- OD-1/OD-2: **(a)** named clinician only, with history gated by the named clinician's relationship.
- OD-3: **(b)+(a)** `q` over plaintext non-PHI columns, plus client keyword match.
- OD-4: **CHANGED: (b)** filter through `Encounters: { some: { visitType } }`. No column and no migration. Visit-type SORT stays client-side (US-02-AC3, partial on the server).
- OD-5: **(a)** `Tag` row per (version, target).
- OD-6: **(a)** offset pagination, `limit` ≤ 100.

## Implementation Summary
W2 complete and pushed:
- services + API + SDKs (vox-node list/iterate/patientHistory/versions/setExternalSync; vox useArca filters + useArcaSummary.setExternalSync).
- Review fixes: atomic external-sync Tag upsert (P2002 → update), summary-tag routes bound to their consultation, noteSync failure isolation, `q` wildcard escaping, the doctorId-ignored test, legacy doctorId/hasSummary accepted and ignored.
- TASK-1103 e2e: 50/50.

**Gate ③ evidence (2026-11-01, pushed: origin/dev-2.3 = ea7cc3c37):**
- Unit: applications 22,728 passed; api 5,758; vox 3,599; vox-node 976; domains 2,248; types 297. Python `stt:test` 4,520 passed. Typecheck (api, applications, types, vox-node, vox, admin-console) clean; `sdk-node:check:exports` clean; artifacts regenerated with `api:openapi:check`, `api:portal:check` and `gen:admin:check` green.
- Integration: tag upsert concurrency + notification inbox, 4/4.
- e2e (test gateway 8968 + test STT 8961, `RESET_DB=false`): 1,626 passed, 3 failed, 63 skipped. All 3 failures are environment gaps with no harness/text worker: `task-933` (already recorded in TASK-1112), plus `workflow-run-live-audio-cross-tenant` and `agentic-policy` C, which both get 503 GATEWAY.DOWNSTREAM_UNAVAILABLE. Capture-group specs 22/22.
- Known flake to follow up: the first e2e run after a test-gateway restart fails with "Invalid or expired service-account token", then passes when rerun. The gateway likely reports healthy before service-account verification is ready.

Implemented in W2 (services/API/SDK lanes merged into `dev-2.3` @ `38d77a367`), followed by the W2
review-fix lane (`task-1103/w2-fix`).

### Changelog / behaviour notes
- **Stricter list query.** `GET consultations` now validates its query: `page=0` and `limit>100` are
  400 (previously clamped silently); `departmentId` is now APPLIED as a filter and must be a platform
  department id.
- **Legacy params accepted and ignored.** `doctorId` and `hasSummary` are still accepted (no 400 for
  old clients) and have no effect; `doctorId` never widens or moves the caller's scope (pinned in
  `consultation.service.list.task1103.test.ts`).
- **`q` also matches the encounters' `externalRef`** (owner-relevant verdict): that column is an EMR
  event identifier, not clinical text, and the match is within the caller's scope only. `q` never
  touches note content (ciphertext). `%`, `_` and `\` in `q` are escaped and match literally.
- **W2 review fixes.** `TagRepository.upsertByKey` retries a lost insert race (P2002 on
  `Tag_tenantId_resource_key_unique`) as an update, so two concurrent first `PUT …/external-sync`
  calls are both an idempotent 200; the summary-tag GET/DELETE routes are bound to `:id` (404 for an
  item of another consultation) and DELETE refuses any non-`ContextItem` tag (an EMR-sync tag is never
  deletable there); a failed `noteSync` read logs a warning and answers `noteSync: null` instead of
  failing the list/history page.

## Change History
- 2026-10-26 — Drafted from ALaaS coverage assessment G-04 (stories US-02, US-03). Code verified on `dev-2.3`; findings F-1..F-7 recorded.
- 2026-10-31 — Owner ruled on all ODs (see Owner Decisions). Owner approved the five-ticket program plan: Phase A re-verification, Phase B detailed plans with a second approval gate, waves 1104+1103+1101 → 1100 → 1105, merges into `dev-2.3`, pushes to `origin`. Implementation not yet approved.
- 2026-10-31 — Phase B plan refresh: re-verified every file:line at HEAD `056723b92` (list `:985`, history `:1006`, `verifyPatientAccess` `:706`, `getDoctorId` `:408`, `callerOf` `:464`, `resolveActingClinicianId` `:506`, version reads `:2195/:2208/:2344`, service `:2046/:2113/:2189`, `ContextService` `:1264/:1277`, repository `:333/:384`); applied OD-4 = (b) (removed the `Consultation.visitType` column, back-fill, index, migration, DB lane and T11 integration test; visit-type sort is client-side); added the file-collision contract with TASK-1101, the Test-impact map, lane/branch/gate-2 plan and stage-3 verification. Status unchanged: Pending.
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved; this ticket runs in W2.
- 2026-11-01 — W2 review-fix lane: P2002-safe tag upsert, summary-tag routes bound to their consultation, `noteSync` failure isolation, LIKE-escaped `q`, `doctorId`-ignored pin; Changelog / behaviour notes added under Implementation Summary.
- 2026-11-01 — Implemented, reviewed and pushed to origin/dev-2.3 (ea7cc3c37). Awaiting owner closure.
- 2026-11-01 — Owner confirmed closure. Status: Completed; README moved to docs/archive/.
