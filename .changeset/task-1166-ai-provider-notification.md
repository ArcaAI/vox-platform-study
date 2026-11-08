---
'@arcaai/vox': minor
'@arcaai/vox-node': major
---

TASK-1166: AI Platform redesign.

- `NotificationCategory` gains `AI_PROVIDER`, sent to a tenant's admins when the platform suspends, restores, edits or deletes one of the tenant's own AI endpoints (with who acted and why).
- `hope.admin.*` is regenerated for the new AI Platform routes: built-in providers and `discover`, `register-from-provider`, model availability and tenant opt-outs, inference requests / attempts / activity, endpoint governance, and the routing-policy `tasks/{taskKey}/defaults`, `platform-defaults` and `tenant-overrides` routes.

**Breaking** (major for `@arcaai/vox-node`, `docs/operations/versioning.md` section 1): the model-create request no longer accepts `isPlatformDefaultFor`. The gateway refuses unknown fields, so a caller that sent it gets 400. Set a platform default with `PATCH admin/ai-models/:id/platform-default` (text generation, speech-to-text, text-to-speech); other task kinds are set on the routing policy. The response field `isPlatformDefaultFor` is unchanged.
