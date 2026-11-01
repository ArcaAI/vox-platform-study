---
'@arcaai/vox-node': minor
'@arcaai/vox': minor
---

Clinician notification inbox (TASK-1104).

`@arcaai/vox-node`: new `hope.notifications` resource. `list(options)` returns one cursor page, `iterate(options)` is an async generator over every page, `unreadCount()` returns a number, `markRead(id, { read? })`, `markAllRead({ before?, category?, consultationId? })` returns how many rows changed. `subscribe([userId], handlers)` streams one clinician's frames (default `me`, bearer only) and `subscribeTenant(handlers)` streams the whole working tenant (service account only). Both streams are handler subscriptions with a required `onError`, ids and counters only, no replay (reload with `list({ since })` after a reconnect). A service-account client must name `clinicianUserId` on every owner-scoped call (`ClinicianRequiredError`). `ContextKindDeclaration.patientDisplay` types the new context-schema marker that lets a notification carry `patient.displayName`.

`@arcaai/vox`: new `useNotifications({ userId, read?, category?, consultationId?, limit?, live? })` returning `{ items, unread, hasMore, isLoading, error, streamStatus, refresh, loadMore, markRead, markAllRead }`, with live updates over the per-user stream (ticket scope `user_notifications:<userId>`) and cleanup on unmount. New `NOTIFICATION_ENDPOINTS` and `userNotificationsScopeFor`.

Requires the gateway routes under `notifications` (TASK-1104).
