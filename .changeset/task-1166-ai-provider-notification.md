---
'@arcaai/vox': minor
'@arcaai/vox-node': minor
---

TASK-1166: `NotificationCategory` gains `AI_PROVIDER`, sent to a tenant's admins when the platform suspends, restores, edits or deletes one of the tenant's own AI endpoints (with who acted and why). `hope.admin.*` is regenerated for the new AI Platform routes (built-in providers, `register-from-provider`, model availability, tenant opt-outs, inference requests and activity, endpoint governance).
