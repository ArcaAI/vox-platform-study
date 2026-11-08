---
'@arcaai/vox-node': major
---

TASK-1167: the TRIAL plan and the trial clock are removed. `TenantPlan` is now `STARTER | PRO | ENTERPRISE` everywhere in `hope.admin.*`, the tenant `trialEndsAt` field is gone, and `hope.admin.entitlements.runTrialExpiry()` (`POST admin/entitlements/trial-expiry/run`) is removed with its route.

**Breaking** (major: `docs/operations/versioning.md` section 1): a caller that sends or switches on `TRIAL`, reads `trialEndsAt`, or calls `runTrialExpiry()` must drop it. Existing TRIAL tenants were moved to STARTER by the migration.
