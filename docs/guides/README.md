# Guides

User guides and system/service integration guides for HOPE. Everything here is for people using or
integrating the product, not for developing it (see `docs/operations/` and `docs/architecture/`).

Last verified: 2026-11-30 against `hope-v2@9454ba28f`.

- [Tenant Admin User Guide](tenant-admin-user-guide.md) — a tenant administrator's onboarding path: departments, clinicians, consent, context schema, agents, workflows, API keys, with screenshots
- [Admin Console User Guide](admin-console-user-guide.md) — every console screen incl. platform-admin, AI Platform and playgrounds, with the full route/permission map
- [Client-side Development & Integration Guide](client-integration-guide.md) — credentials, codegen, opening a consultation, audio, finishing, runs and webhooks with `@arcaai/vox-node` / `@arcaai/vox`
- [Consultation Session Lifecycle](consultation-session-lifecycle.md) — the seven statuses, `processing`, commands, auto-close and the consultation settings
- [`images/tenant-admin/`](images/tenant-admin/README.md) — the twelve screenshots used by the tenant guide

Which one to read: setting up a new tenant → tenant guide, then the console guide for screens it
does not cover; writing an integration → client guide, with the lifecycle guide for the state model.
