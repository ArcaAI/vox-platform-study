# TASK-1148 — Blob download URLs name the internal storage host

**Status:** Review · **Type:** bugfix · **Tier:** Major (config tier, infra/deploy)

## Requirement Analysis

Downloading a stored file from the admin console returns a URL on the in-cluster storage host
instead of the console's public domain, so the link cannot open.

Acceptance criteria:

- **AC-1** Given an S3/MinIO endpoint only reachable inside the cluster and no public download
  endpoint, when any presigned GET/PUT/part URL is requested, then signing is refused with the named
  503 `STORAGE_PUBLIC_ENDPOINT_NOT_CONFIGURED`, and no internal URL is returned.
- **AC-2** Given a public download endpoint is set, when a URL is signed, then it names that origin.
- **AC-3** Given a browser-reachable endpoint (`localhost`, an IP, a dotted public host, or real AWS
  with no endpoint) and no public download endpoint, signing keeps working as before.
- **AC-4** A platform admin can set or change the public download endpoint per instance from the
  console, with no deploy of code, and no URL is hardcoded in code, seed or env defaults.

Out of scope: MLflow's own presigned artifact URLs (a separate owner decision in the deployment
repo's `docs/mlflow-database.md`); `console.publicBaseUrl`, unset on dev for the same reason.

Assumptions: only the gateway signs, and every signed URL goes to a client outside the cluster.

## Current State Evaluation

- `hope-v2-dev`'s only `TenantStorageConfig` row (SYSTEM, `_version` 1, created by the seed on
  2026-10-18) has `endpoint=https://hope-minio:9000` and an empty `publicEndpoint`. The whole database
  was recreated at that moment, which wiped the value set by hand under TASK-984.
- `S3BlobProvider` then silently signs for the internal endpoint.
- Every signing site goes through that provider: `storage.controller.ts`, `tenant-bucket.service.ts`,
  `checkpoint-store.ts`, `consultation-recording.ts`, `consultation-history.service.ts`,
  `context.service.ts`, `workflow-exposure.service.ts`, `tts-blob-delivery.ts`,
  `consultation-attachment.service.ts`.
- The admin path already exists: `/tenants/storage` → Configs → Public download endpoint.

## Implementation Plan

Owner direction, 2026-11-04: the platform admin sets the URL per instance; do NOT hardcode any URL.
So there is no seed value and no new env var (this also matches the owner's 2026-09-17 ruling recorded
on the `storage.platformDefault.publicEndpoint` descriptor).

**OD-1 (owner, 2026-11-04):** fail closed, not warn-only. Approved for commit to `dev-2.3`.

Test list: `s3-blob.provider.public-endpoint.test.ts` — one case per AC-1 signing method, AC-2, AC-3.

Test-impact map: `s3-blob.provider.public-endpoint.test.ts` (two cases signed with the internal host
and no public origin); other suites using an internal endpoint are checked by `vitest related`.

Gates: stage ② `vitest related` + typecheck + lint of `@arcaai/applications`, `@arcaai/admin-console`.

## Implementation Summary

`S3BlobProvider` refuses all four presign methods with the named 503 when its endpoint is cluster-only
(a bare service name, or `.svc` / `.cluster.local` / `.internal`) and no public origin is set. The
console panel help and the settings descriptor now describe this. No URL was added to code, seed or
env, no schema or route changed, and the admin console save path needed no change.

Files changed: `s3-blob.provider.ts`, `__tests__/s3-blob.provider.public-endpoint.test.ts`,
`storage.descriptors.ts`, `platform-storage-default-panel.tsx`; in `hope-v2-deployment`,
`docs/exposure-and-access.md` (new-domain steps).

Behaviour to know: recording, attachment and context-media reads catch signing errors, so on an
unconfigured instance they return no link and log a warning rather than a 503. A save refreshes only
the replica that handled it; `hope-api` runs one replica today.

Gate evidence (stage ②, 2026-11-04):

- RED before the fix: `Tests  8 failed | 11 passed (19)`
- `vitest related` on the changed provider and descriptor: `Test Files  1535 passed (1535)`,
  `Tests  19186 passed | 1 skipped (19187)`
- `tsc --noEmit` clean for `@arcaai/applications` and `@arcaai/admin-console`; eslint on the changed
  files reports 0 errors (one existing `no-silent-catch` warning on a line this change did not touch)

NOT RUN:

- `vitest related` on the panel: no test file covers it (`No affected test files found`)
- Panel in a running console, both themes, axe: the local gateway and database are down
- Real download through the public domain: this code is not deployed and the dev row is still empty
- Stage ③: nothing is merged yet

## Change History

- 2026-11-04 — Ticket opened, root cause recorded. Fail-closed refusal implemented and confirmed by
  the owner (OD-1). Closure waits on the NOT RUN items above.
