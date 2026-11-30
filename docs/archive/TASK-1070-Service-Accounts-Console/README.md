# TASK-1070 — Service Accounts console screen

**Status:** Review — code, unit/a11y tests and a local runtime pass all green
**Type:** feature · **Area:** `apps/admin-console`

## Requirement Analysis

A platform admin could not issue an `X-Service-Account-Token` credential from the console. The only
console flow — Users → Create user → "Service account" switch — creates a password User with
`isServiceAccount=true`, which has no client credentials. The token exchange
`POST /api/v1/auth/service-token` needs a real `ServiceAccount` (`clientId` `hope_svc_…` + a ≥32-char
secret), which only `POST admin/service-accounts` issues, and no screen called it.

Build a screen over `admin/service-accounts` (list, create, edit, rotate secret, revoke) that shows
the client ID + secret exactly once with copy buttons, gated to super admins, and clarify the
Create-user switch.

## Current State Evaluation

- `apps/api/src/modules/service-account/service-account.controller.ts`: `GET scopes`, `GET`, `GET :id`,
  `POST`, `PATCH :id` (`@RequiresIfMatch`), `POST :id/rotate`, `DELETE :id`. Class-level
  `@CanManage('ServiceAccount')` + `@ForbidApiKey` + `@ForbidServiceAccount`; every write is
  SUPER_ADMIN-only imperatively (`ServiceAccountService.assertMayIssue`).
- The list is scoped to the caller's working tenant (SYSTEM when none is selected).
- Closest console exemplar: `features/api-keys` (one-time raw-key dialog).

## Implementation Plan (approved 2026-10-15, incl. Edit)

1. Feature module `features/service-accounts` (api client/hooks/types/keys + components).
2. Route `(console)/(global)/service-accounts` — tier 10-19, so the `(global)` layout 404s
   non-elevated sessions; nav entry under Identity & Access, `required: [['manage','all']]`.
3. List (`ScreenTemplate` + `VirtualizedDataGrid`), create/edit dialog, `DetailDrawer` with
   Edit / Rotate secret / Revoke, one-time `ClientSecretDialog`.
4. Create-user switch relabelled "Non-human user", with help text linking to `/service-accounts`.

TDD list: list renders; create posts the DTO and shows clientId + secret once (Done armed only after
"I stored it", secret gone after close); edit sends `If-Match` from the read ETag; rotate confirms and
shows the new secret; revoke confirms and sends DELETE; axe 0 violations.

## Implementation Summary

| File | Change |
|---|---|
| `src/features/service-accounts/api/{types,keys,client,hooks,index}.ts` | New — gateway client; PATCH via `patchWithEtag` |
| `src/features/service-accounts/components/service-accounts-screen.tsx` | New — list, confirm flows, one-time secret state |
| `src/features/service-accounts/components/service-account-form-dialog.tsx` | New — create/edit: name, description, `svc:*` scope checklist, home tenant (working / platform SYSTEM), allowed tenant ids (platform only, UUID-validated), allowed IPs, token TTL 60–3600, super-admin switch; 412 → reload hint |
| `src/features/service-accounts/components/service-account-drawer.tsx` | New — `DetailDrawer` detail (never credential material) + footer actions |
| `src/features/service-accounts/components/client-secret-dialog.tsx` | New — client ID + secret, copy buttons, "won't be shown again" |
| `src/features/service-accounts/components/format-ttl.ts` | New |
| `src/features/service-accounts/components/__tests__/service-accounts-screen.test.tsx` | New — 6 tests incl. axe |
| `src/app/(console)/(global)/service-accounts/{page,loading}.tsx` | New route + skeleton |
| `src/shared/navigation/nav-config.ts` (+ test) | Nav entry `IconApiApp`, identity-access 10-19 order 2; inventory counts 65 / 25 / 68 |
| `src/features/users/components/create-user-dialog.tsx` (+ test) | Switch relabelled + link to the new screen |

No API, schema or SDK change.

## Verification

- `pnpm --filter @arcaai/admin-console lint` — exit 0 (`--max-warnings 0`).
- `pnpm --filter @arcaai/admin-console test` — 569 files / 5113 tests; the one failure
  (`emphasis-canon`: `text-primary` on the new link) was fixed and re-run green.
- `pnpm --filter @arcaai/admin-console build` — succeeds.
- Runtime pass (2026-10-15, owner-approved local stack: `pnpm setup:dev` after explicit consent to the
  fresh-DB force reset, then `api` + `admin-console` only — no LM Studio model touched), signed in as the
  seeded `super_admin`:
  - list + empty state render; create → 201 and the one-time dialog shows `hope_svc_…` (33 chars) and a
    64-char secret with both copy buttons;
  - **the shown secret exchanges**: `POST /api/v1/auth/service-token` → 200, `Bearer`, `expiresIn` 900,
    `scopes: ["svc:admin:department:manage"]`;
  - edit → `PATCH` 200 (If-Match sent; a missing one is 428); rotate → 200 + new secret, "Rotation
    overlap" badge; revoke ×2 → 204, list back to empty.
- **Defect found and fixed by the runtime pass:** Esc / an outside press closed the one-time secret
  dialog, forfeiting the secret. `ClientSecretDialog` now ignores every Radix dismiss path and closes
  only via "Done" (no close X); regression assertion added to the screen test. Also "1 accounts" → "1 account".

## Change History

- 2026-10-15 — Ticket opened, plan approved (with Edit), implemented, unit/a11y gates green.
- 2026-10-15 — Local runtime pass; fixed the dismissible secret dialog and the count plural.
