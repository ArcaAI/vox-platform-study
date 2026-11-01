# TASK-1115 — Capture the clinician's name from the context payload when HOPE provisions or resolves the user

**Status:** Completed · **Type:** feature · **Branch:** `dev-2.3` · **Source:** owner, 2026-10-31 (split from TASK-1104 OD-2) · **Builds on:** TASK-950 (archived: `docs/archive/TASK-950-Context-Schema-User-Identity-Provisioning/`)

## Summary
ALaaS already sends the clinician's staff identifier in the context field a tenant marks as `userIdentity`; HOPE maps it to a `User` and provisions one when none exists (TASK-950). The owner now wants ALaaS to be able to send the clinician's NAME too, as a second, optional context field, and HOPE to keep it on the `UserProfile`.
Rule (owner): set the name when HOPE provisions the user; on later opens fill the profile name ONLY while it is still empty; never overwrite a name a human or the IdP set.
Approach: add an optional `nameField` to the existing `userIdentity` marker, carry it through the same three planes via the one shared `ContextUserIdentityService.resolveOrProvision`, and apply a compare-and-set "fill if blank" write under the existing advisory lock. No migration (see OD-A).
Tier: Major (tenancy/authz, personal data, contract). Next step: owner answers OQ-1..OQ-5, then plan approval.

## Requirement Analysis

### Acceptance criteria (each becomes a test)
| # | Given / When / Then |
|---|---|
| AC-1 | Given a schema whose `userIdentity` marker declares `nameField`, when it is published, then a `nameField` that is not a string property of the same STRUCTURED kind (or equals `field`) is rejected with a named authoring problem; a marker without `nameField` publishes exactly as today and its frozen artifacts keep their checksum. |
| AC-2 | Given a service account that opens a consultation (or invokes an agent, or runs a workflow) with a staff id and a name, when no user carries that staff id and auto-provisioning is on, then the user is provisioned and its `UserProfile` has that name in the same transaction as the other four rows. |
| AC-3 | Given a resolved existing user whose profile name is EMPTY (both `firstName` and `lastName` null or blank), when a request carries a valid name, then the profile name is set once and the response is otherwise unchanged. |
| AC-4 | Given an existing user whose profile has ANY non-blank name part (set by an admin, by the IdP/JIT path, or by an earlier capture), when a request carries a different name, then the profile is not written (no row change, no `_version` bump, no event) and the request still succeeds. |
| AC-5 | Given the name value is blank, over the length bound, or contains control characters (same character class as the staff-id guard), when the request is processed, then it is refused per OQ-3 and nothing is written. |
| AC-6 | Given two simultaneous first requests for the same new staff id with different names, when both run, then exactly one user is provisioned (existing guarantee) and the stored name is the winner's; the loser neither errors nor overwrites. |
| AC-7 | Given two simultaneous requests for an existing user with an empty name, then exactly one write happens (compare-and-set), never a lost or doubled update. |
| AC-8 | Given any outcome, then the name value appears in no log line, no sys-event payload, no error message and no `_metadata` (events carry field names and `userId` only), like the staff id today. |
| AC-9 | Given a human (JWT or API-key) caller, then a name in the context is validated as content and otherwise ignored: no identity resolution, no profile write (TASK-950 D-5). |
| AC-10 | Given a request without a name field, or an agent/workflow frozen before this change (no `nameField` in its binding), then behaviour is byte-identical to today. |

### Out of scope
- Overwriting or "refreshing" a non-empty name, a provenance flag, or any admin-visible "name was auto-filled" marker (OD-A).
- Capturing email, phone, department, role or any other profile field from the context.
- A name for a user named by `clinicianUserId` alone (no staff id => no identity resolution => nothing to attach a name to).
- The staff-id uniqueness model, seat quota, role/department resolution (unchanged TASK-950 behaviour).
- Editing the ALaaS schema seed (`07g-arcaai-two-schemas.ts`) to declare `nameField`: an ALaaS contract change, done with the ALaaS team after this ships.

### Owner decision recorded
- OD-A (owner, 2026-10-31): set on provisioning; later opens fill only while EMPTY; never overwrite. Recommended reading: "empty" is a property of the stored profile, so no provenance column is needed (the rule protects an auto-filled name exactly like a human-set one).

### Open questions (each with a recommendation)
| ID | Question | Options | Recommendation |
|---|---|---|---|
| OQ-1 | `UserProfile` has `firstName` and `lastName`, not one name. ALaaS sends one string. | (a) split like `oidc.strategy.ts:76-77` (first token -> `firstName`, remainder -> `lastName`); (b) put the whole string in `firstName`; (c) marker declares two fields, `firstNameField` + `lastNameField` | **(c) if ALaaS can send two fields, otherwise (a)** with the remainder rule (not the oidc `[1]` which drops a third token). Decide before coding: it changes the marker shape. |
| OQ-2 | How to tell "empty" and how to treat half-filled profiles | (a) empty = BOTH parts null/blank; any non-blank part blocks the write; (b) fill each blank part independently | **(a)**. (b) can produce a Frankenstein name (human first name + ALaaS last name). |
| OQ-3 | Invalid optional name (blank, too long, control chars) | (a) 400 `USER_IDENTITY_NAME_INVALID`, nothing written; (b) ignore the name, continue | **(a)**: the caller learns of its defect, mirrors `USER_IDENTITY_INVALID` for the staff id. Cost: a bad name fails an otherwise valid open. Length bound proposed 200 chars after trim and whitespace collapse; also refuse bidi-override and zero-width characters (display spoofing), which the staff-id guard does not cover. |
| OQ-4 | Which planes capture | consultation-open only, or all three that call `resolveOrProvision` | **All three.** The marker lives on the shared schema and the service is shared; a marker honoured on one plane and silently ignored on two is a trap. The extra cost is one extractor call per plane. |
| OQ-5 | Provenance flag for "auto-filled" names | (a) none; (b) `UserProfile` column; (c) key in `User._metadata.provisioning` | **(a)**. Under OD-A the flag has no behavioural use. If audit wants "who set this name", the sys-event (`ResourceUpdated` for `UserProfile`, fields changed, `responsibleServiceAccountId` from CLS) already says so without storing it on the row. (c) is the no-migration fallback (`User.metaData` is written directly in `runProvisioningTransaction`, `:489`). |
| OQ-6 | Admin console: add a "Clinician name" role to the field-role table, or JSON-only for now | UI now, or follow-up | **Include the minimal UI** (second lane); without it tenant admins cannot author the marker except through raw JSON. It adds the UI-screen gate (rule 13). Drop the lane if the owner prefers JSON-only. |

## Current State Evaluation

### What exists (HEAD `056723b92`, grep-verified)
| Item | Evidence |
|---|---|
| Shared resolver, one entry point for all three planes | `packages/applications/src/services/user/identity/context-user-identity.service.ts`: `resolveOrProvision` `:145` (find `:149`, early return for an existing user `:150`, gate `:154`, provision `:161`) |
| Staff-id guard (the model for the name guard) | `normaliseStaffId` `:175`; `MAX_STAFF_ID_LENGTH = 128` `:47`; `CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/` `:56`; refusal code `USER_IDENTITY_INVALID` |
| `auto_` usernames, `identity.autoProvision.{enabled,roleId,departmentId}` | `PROVISIONED_USERNAME_PREFIX` `:59`, `generateUsername` `:570`; settings read at `:325` (`enabled`), `:336` (`roleId`, fail-closed), `:350` (`departmentId`) via `user-identity.descriptors.ts` |
| Advisory lock + in-lock re-check | `runProvisioningTransaction` `:443`; `pg_advisory_xact_lock(hashtext(tenantId:staffId))` `:464`; re-check `findUserIdByStaffIdInTx` `:270` |
| Profile created with only `{ userId, staffId }` | `UserProfileFactory.CreateUserProfile` call `:509` (no name today) |
| The existing-user path takes NO lock and does no write | `:149-150` |
| Logging posture | the provision log line (`:561`) carries tenantId/userId/plane/role/department/serviceAccountId and deliberately NOT the staff id (`:557-560`); sys-event `ResourceCreated` for `UserProfile` carries `{ tenantId, userId }` only (`:538-543`) |
| Marker | `kinds[].userIdentity?: { field: string }` `context-schema-definition.ts:312`; `UserIdentityBinding { kindKey, field }` `:236`; validator `userIdentityProblems` `:606` -> `fieldMarkerProblems`; derivation `userIdentityBindingFromDefinition` `:981`; restated in `openBindingsFromDefinition` `:1034`; `SINGLETON_KIND_ROLES` `:167`. Called from `consultation-context-schema.service.ts` (`resolveBinding`-style result carries `userIdentity: userIdentityBindingFromDefinition(version.definition)`, ~`:538`) |
| Value extraction | `user/identity/extract-user-identity-value.ts` `extractUserIdentityValue(payload, binding)` |
| Plane 1: consultation open | `consultation.service.ts` `resolveIdentityClinicianId` (~`:954-990`; `resolveOrProvision` call `:970`), binding from `resolveOpenContext` (`:815`) |
| Plane 2: agent invocation | `agent-invocation.service.ts:778` (`resolveOrProvision`), binding `boundUserIdentityBinding` `:1020`, frozen at agent publish in `agent.service.ts` |
| Plane 3: workflow run | `workflow-exposure.service.ts:988`, binding `triggerUserIdentityBinding` `:1195`, frozen at workflow compile in `workflow-definition.service.ts` |
| `UserProfile` name fields | `packages/database/src/prisma/db_main/user.prisma:154` model `UserProfile`: `firstName String?` `:161`, `lastName String?` `:162`, `staffId String?` `:177` (indexed `UserProfile_staffId_idx`); no tenant column (tenant = `UserRoleAssignment`), no `metaData` surfaced on the entity (`UserProfileEntity` has no `metaData` getter) |
| PHI / encryption | The name columns are plain `String?`, NOT field-encrypted and not patient PHI. They are workforce personal data (PII) and, once on the profile, flow into the consultation response (`consultation.dto.mapper.ts:120-121`) and the note inputs (`consultation/harness/note-inputs.ts`), so a captured name appears in clinical documents. The log redactor already lists `firstName` (`baseServices/logging/redactor.ts`). |
| Other writers of the name (what AC-4 must not clobber) | IdP/JIT: `oidc.strategy.ts:76-123` (`getOrCreateOidcUser` passes `firstName`/`lastName`), directory sync via `FederatedAuthService.resolveOrProvisionUser` (`federated-auth.service.ts:378`; the profile branch there only upserts `email`, `:462`), admin console profile write (`userProfile.service.ts` `upsertByUserId` `:201`, OCC via `updateEntity`) |
| Existing tests | `user/identity/__tests__/context-user-identity.service.task950.test.ts`, `extract-user-identity-value.task950.test.ts`; schema: `context-schema-definition.user-identity.task950.test.ts`, `definition-diff.user-identity.task950.test.ts`, `context-schema-definition.open-bindings.task951.test.ts`, `context-schema-reference.task890.test.ts`; planes: `consultation.service.context-identity.task950.test.ts`, `agent-invocation.user-identity.task950.test.ts`, `agent.service.context-schema-user-identity.task950.test.ts`, `workflow-exposure.user-identity.task950.test.ts`; controller `consultation.controller.context-identity.task950.test.ts`; e2e `task-950-consultation-identity.spec.ts`, `task-950-invocation-identity.spec.ts`, `task-951-open-mappings.spec.ts`; admin console `definition-editor.user-identity.task950.test.tsx`; vox-node `consultations.context.task950.test.ts` |

### Findings
| ID | Finding |
|---|---|
| F-1 | The existing-user path is lock-free and read-only, so a "fill if blank" there needs its own atomic guard; reusing the advisory lock is possible but the real race protection is a conditional write (`WHERE firstName/lastName blank`). |
| F-2 | The tx client from `baseClient.$transaction` has no extensions (comment `:453-458`): any write in the lock block goes through the raw `tx.userProfile` delegate and must restate the soft-delete clause, exactly as `staffIdWhere` does. |
| F-3 | A direct conditional `updateMany` bypasses `updateWithVersion`; it must bump `_version` itself so an admin console edit holding an older `If-Match` correctly sees a conflict. |
| F-4 | Frozen artifacts (agent `compiledConfig`, workflow compiled trigger) carry the binding. Adding `nameField` only when declared keeps every existing checksum; agents and workflows published BEFORE the schema gains a `nameField` will not capture a name until re-published (document this). |
| F-5 | A name in the context payload is content that may be logged or audited by the open path; the kind's `phiClass` must be declared accordingly and `task-776-audit-phi-scrub.spec.ts` must still hold. |

## Implementation Plan

### Design
1. **Marker.** `kinds[].userIdentity: { field, nameField? }` (or `firstNameField`/`lastNameField` per OQ-1). `fieldMarkerProblems` validates `nameField` the same way as `field` (string property of the same STRUCTURED, cardinality ONE kind) plus `nameField !== field`. `UserIdentityBinding` gains `nameField?: string`; `userIdentityBindingFromDefinition` (`:981`) and `openBindingsFromDefinition` (`:1034`) include it ONLY when present. `definition-diff` reports a `nameField` change.
2. **Extraction.** New `extractUserIdentityName(payload, binding)` beside `extractUserIdentityValue`; same "undefined = absent" semantics; no second validator for TYPE (the schema validator already ran).
3. **Contract.** `ResolveUserIdentityInput.displayName?: string` (raw); `ResolveUserIdentityResult.nameCaptured?: boolean` (for tests and plane logging only).
4. **Service (`ContextUserIdentityService`).**
   - `normaliseDisplayName(raw)`: trim, collapse internal whitespace, non-blank, <= 200, no control characters, no bidi-override/zero-width characters; invalid -> per OQ-3. Split per OQ-1/OQ-2.
   - Provision path: pass the split name into `UserProfileFactory.CreateUserProfile` at `:509`. Same transaction, same lock.
   - Existing path (`:149-150`): extend the find to also select `firstName`/`lastName`. If no name was sent OR the profile has any non-blank part, return as today (no transaction, no cost: the common case). Otherwise run a short `$transaction`: take `pg_advisory_xact_lock(hashtext(tenantId:staffId))` (same key), then `tx.userProfile.updateMany({ where: { userId, resourceStatus: not DELETED, AND blank(firstName), AND blank(lastName) }, data: { firstName, lastName, version: { increment: 1 }, updatedBy: <service account id> } })`. `count === 0` => someone else filled it first: no event, no error.
   - Events: `ResourceUpdated` for `ResourceType.UserProfile` on a successful fill with `data: { tenantId, userId, fields: ['firstName','lastName'] }` after commit; NEVER the values. `ResourceCreated` payload for provisioning unchanged. Log line: add `nameCaptured=true|false` only.
5. **Planes.** Each of the three call sites passes `displayName: extractUserIdentityName(<its payload>, binding)`; nothing else changes. A human caller never reaches the resolver (AC-9).
6. **Admin console (lane 2, OQ-6).** `field-role-table.tsx` + `definition-editor.tsx` + `api/types.ts`: a "Clinician name" role on string fields of the identity kind; vox-node `types/consultation-context-schema.ts` gains `nameField`.
7. **Settings / config:** none. No new key; capture rides the existing `identity.autoProvision.enabled` gate only for provisioning, and applies to existing users regardless (it is not a provisioning act).

### Migration
None. `UserProfile.firstName/lastName` already exist; no provenance column (OQ-5 a). The only database-adjacent change is a conditional update. If the owner later wants a flag, it is a separate migration ticket.

### Layer order
Database: none. Domain: none expected (use the raw `tx.userProfile` delegate like the existing re-check; if a repository method is preferred, `UserProfileRepository.fillNameIfBlank(userId, name, tx)`). Services: `context-schema-definition.ts`, `extract-user-identity-value.ts`, `context-user-identity.service.ts` + interface, the three plane call sites (and the freeze sites only if they restate the binding shape). API: none (no route changes; the schema definition JSON gains an optional key, so regenerate the five artifacts only if the OpenAPI schema for the definition changes: check with `pnpm api:openapi:check`). SDK/UI: vox-node type, admin console editor.

### TDD test list (RED first)
| # | Level | File | Asserts |
|---|---|---|---|
| T1 | unit | `consultation-context-schema/__tests__/context-schema-definition.user-identity-name.task1115.test.ts` | AC-1: valid `nameField`; not a property; equals `field`; wrong kind primitive; absent key leaves the binding byte-identical |
| T2 | unit | `user/identity/__tests__/extract-user-identity-name.task1115.test.ts` | present, absent, non-string, wrong kind, array kind |
| T3 | unit | `user/identity/__tests__/context-user-identity.service.name.task1115.test.ts` | AC-2 (profile created with name), AC-3 (empty -> filled once), AC-4 (any non-blank part -> no write, no event), AC-5 (blank/long/control/bidi), AC-7 (`updateMany` count 0 -> silent), AC-8 (logger and event payload spies never contain the name or staff id), `_version` incremented |
| T4 | unit | same file | AC-6: loser of the provisioning race returns the winner's user and does not write the name |
| T5 | unit | three plane tests (`consultation.service.context-identity.task950`, `agent-invocation.user-identity.task950`, `workflow-exposure.user-identity.task950`, extended) | each passes `displayName`; a binding without `nameField` passes none (AC-10); a human caller never calls the resolver (AC-9) |
| T6 | unit | `definition-diff.user-identity.task950.test.ts` (extend) | `nameField` change is reported |
| T7 | component | `definition-editor.user-identity.task950.test.tsx` (extend) | role selection writes `nameField` (OQ-6) |
| T8 | e2e | `apps/api/tests/e2e/task-1115-clinician-name-capture.spec.ts` | open with staff id + name on a new id provisions a profile with the name; second open with a different name keeps the first; a profile edited by an admin keeps its name; a bad name per OQ-3; cross-tenant staff id does not leak/attach a name; `task-776-audit-phi-scrub` unaffected |

### Test-impact map
| Existing test / artifact | Why | Action |
|---|---|---|
| the TASK-950/951 unit specs listed in Current State | `UserIdentityBinding` and `ResolveUserIdentityInput` gain optional members; call-shape assertions with strict `toHaveBeenCalledWith({...})` on `resolveOrProvision` will fail when `displayName` is added | update in the same commit; a request without a name must pass NO `displayName` key |
| `context-schema-reference.task890.test.ts`, `07g` seed tests (`task-951-arcaai-two-schemas.test.ts`, `task-1020-same-day-return.test.ts`) | pin the seeded marker shape | expect no change (seed untouched); run |
| `task-950-*`, `task-951-open-mappings.spec.ts`, `task-776-audit-phi-scrub.spec.ts`, `consultation-context-*` e2e | open/invocation paths | run in stage 3 |
| frozen `compiledConfig` checksum tests (agent publish, workflow compile) | binding shape change | confirm byte-identical when `nameField` absent (AC-1) |
| admin console `definition-editor` tests, vox-node `consultations.context.task950.test.ts` | marker type | update |
| route manifest / openapi | no route change expected | run the `:check` commands; regenerate only on a diff |

### Agent execution plan
Wave: AFTER wave 1 (TASK-1101/1103/1104) merges, because `consultation.service.ts` is shared with 1101 (`openEpisode`) and 1103 (`listConsultations`); 1115 edits only `resolveIdentityClinicianId`.
| Lane | Agent | Tier / effort | Branch | Owns | NOT to touch | Gate 2 |
|---|---|---|---|---|---|---|
| L1 core | `hope-lane-deep` | opus / high (identity + personal data + lock/CAS, the decision everything rests on) | `task-1115/core` | `consultation-context-schema/context-schema-definition.ts`, `user/identity/**`, the three plane call sites (`consultation.service.ts` `resolveIdentityClinicianId` only, `agent-invocation.service.ts`, `workflow-exposure.service.ts`), unit tests T1-T6 | admin console, vox-node, e2e, migrations, `pnpm install`, DB | `vitest related <files> --run`; `pnpm --filter @arcaai/applications typecheck lint` |
| L2 UI+types+e2e (only if OQ-6 UI) | `hope-lane` | sonnet / medium | `task-1115/ui` (after L1 freezes the binding type) | `apps/admin-console/src/features/context-schemas/**`, `packages/vox-node/src/types/consultation-context-schema.ts`, T7, T8 | services | admin-console typecheck/lint and the component test; the e2e is run by the orchestrator |
| R-sec | `hope-reviewer` | opus / xhigh | none | - | - | no-overwrite rule, 404-over-403 preserved, the name absent from every log/event/error, lock and CAS |

### Verification criteria (stage 3, orchestrator, once)
`pnpm turbo run build lint typecheck test --filter=...[origin/dev-2.3]`; e2e `npx dotenv -e .env.test -- npx playwright test task-1115 task-950 task-951-open-mappings task-776-audit-phi-scrub`; UI gate (rule 13: runtime check, both themes, axe) for the editor change if OQ-6 UI is included; `pnpm api:openapi:check` and the other artifact checks only to prove no diff; no `packages/database/**` change. Evidence = pasted output with each RED before GREEN.

### Risks
| Risk | Mitigation |
|---|---|
| A wrong or spoofed name ends up in clinical documents (it flows to the doctor's report) | fill-blank-only, length/charset guard, only a service account holding the scope can send it, tenant admin can edit it afterwards |
| ALaaS names a different person for an existing staff id | by rule the first non-blank name wins; mismatches are not surfaced (OQ: add a metric later) |
| Half-filled profiles from the IdP path | OQ-2 (a): any non-blank part blocks |
| Frozen agents/workflows ignore the new marker until republished | documented (F-4) |

## Owner Decisions

### Phase B answers (owner, 2026-11-01)
- OQ-1: two optional marker fields (first-name and last-name fields).
- OQ-2: 'empty' means both parts are blank.
- OQ-3: an invalid name gets a 400 (200-character cap; bidi and zero-width characters refused).
- OQ-4: capture on all three planes.
- OQ-5: no provenance flag.
- OQ-6: no admin-console UI in v1.

## Implementation Summary
Core implemented and pushed:
- Two optional name fields on the `userIdentity` marker.
- Fill-on-provision, then fill-blank-only, under the advisory lock with a version CAS. Skipped for SUPER_ADMIN, service accounts and multi-tenant users. `updatedBy` is stamped, and the loser of a provisioning race also fills.
- All three planes.
- A shared display-text rule (NFC; refuse \p{Cf} except ZWJ/ZWNJ, fillers, variation selectors and tags; require a visible letter or number). The owner allowed ZWJ/ZWNJ on 2026-11-01 for Indic names.
- The vox-node type mirror.

Not done: an e2e T8 (no live identity-provisioning e2e harness was set up); the admin-console UI (owner: not in v1). Agents and workflows published before this must be republished to capture names (README F-4).

**Gate ③ evidence (2026-11-01, pushed: origin/dev-2.3 = ea7cc3c37):**
- Unit: applications 22,728 passed; api 5,758; vox 3,599; vox-node 976; domains 2,248; types 297. Python `stt:test` 4,520 passed. Typecheck (api, applications, types, vox-node, vox, admin-console) clean; `sdk-node:check:exports` clean; artifacts regenerated with `api:openapi:check`, `api:portal:check` and `gen:admin:check` green.
- Integration: tag upsert concurrency + notification inbox, 4/4.
- e2e (test gateway 8968 + test STT 8961, `RESET_DB=false`): 1,626 passed, 3 failed, 63 skipped. All 3 failures are environment gaps with no harness/text worker: `task-933` (already recorded in TASK-1112), plus `workflow-run-live-audio-cross-tenant` and `agentic-policy` C, which both get 503 GATEWAY.DOWNSTREAM_UNAVAILABLE. Capture-group specs 22/22.
- Known flake to follow up: the first e2e run after a test-gateway restart fails with "Invalid or expired service-account token", then passes when rerun. The gateway likely reports healthy before service-account verification is ready.

## Change History
- 2026-10-31 — Drafted from the owner's requirement (split from TASK-1104 OD-2) and a read of TASK-950's code at HEAD `056723b92`. Status: Pending; awaiting OQ-1..OQ-6 and plan approval.
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved.
- 2026-11-01 — Implemented, reviewed and pushed to origin/dev-2.3 (ea7cc3c37). Awaiting owner closure.
- 2026-11-01 — T8 e2e `task-1115-clinician-name-capture.spec.ts` added and run live: 9/9 green (provision with name, fill-blank-only, admin name kept, U+200B / bidi / >200 refused with 400 and no echo, Malayalam ZWJ accepted, cross-tenant untouched). The spec temporarily pins a marker version of the ArcaAI schema (owner-approved) and restores the pin (verified: arcaai_consultation_scribe pinned v1).
- 2026-11-01 — Owner confirmed closure. Status: Completed; README moved to docs/archive/.
