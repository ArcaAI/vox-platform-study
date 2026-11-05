# BUG-100: Custom inference endpoints

| Field | Value |
|---|---|
| Status | In Progress (part C fixed; part B settled by TASK-1150 OD-1 and delivered there; closure is the owner's) |
| Approval | 2026-11-04, Tap Huynh: "yes please", go-ahead to fix, push, deploy and run cluster e2e. Did not itself reverse the provider rule in part B; TASK-1150 OD-1 did (see Change History) |
| Type | bugfix (C); feature (B) |
| Tier | Major: config cascade, tenancy |
| Source | https://github.com/ArcaAI/project-hope/issues/100 |

## Requirement Analysis

- **C, keyless contradiction.** Given a super admin saves an enabled LM Studio, Ollama, vLLM or llama.cpp connection with a blank key, when a request resolves that provider, then it is served instead of failing with a 503.
- **A, coexistence.** Partly stale. TASK-958 lets a tenant keep the default OpenAI row and add a named sibling, reached through `AiModel.sourceConnectionId`. A sibling needs a key.
- **B, tenant-owned engines.** Blocked by the owner rule that self-hosted engines are platform-managed (`constants.ts`, `PLATFORM_SELF_HOST_PROVIDERS`). A tenant-supplied internal URL also needs an SSRF review.

Out of scope here: part B, and a dedicated console section.

## Current State Evaluation

`provider-requirements.ts` and the console allow a blank key, but `toOverrideEntry` drops a row with no key, so the save succeeded and the request failed. The seed and `built-in-defaults.ts` avoid this by storing the non-secret stand-in `not-needed`.

## Implementation Plan

The write path stores the stand-in when the row is enabled, has no key, and its built-in default declares the stand-in. The read side is unchanged, because several callers rely on key material being present.

Test list: create, repair on edit, a supplied key wins, disabled and cloud rows stay keyless.

Test impact: `ai-provider-connection.requirements.test.ts` asserted a null key for a keyless save. Updated, because that is the defect.

## Implementation Summary

- `ai-provider-connection.service.ts`: `keyToStore`, used by update, create and revive.
- Tests added to `ai-provider-connection.multiplicity.task958.test.ts`.

A row already stored without a key is repaired by its next save. On the cluster on 2026-11-04 every enabled self-hosted row already held a key.

Evidence: provider connection tests 348 passed; `vitest related` 1409 files passed (132 of them after building dependencies in the worktree); applications typecheck ok; eslint 0 errors.

## Change History

- 2026-11-04: Part C fixed test-first.
- 2026-11-04: Deployed on `dev-454d4d73`. Not exercised live: the stored platform session had expired. Part B awaited an owner decision (settled later, see below).
- 2026-11-04: Part C verified live on `dev-6085c473`, with owner approval: the SYSTEM `llm/ollama` row (no enabled model uses it) was blanked by SQL, and the console then read "Built-in default" with "Ollama needs none — leave blank". Saving with the key field empty stored an encrypted `vault:` value with `keyVersion` 1, and `_version` went from 1 to 2. Status stays In Progress for part B.
- 2026-11-04: Owner decided part B: tenants may bring self-hosted endpoints. That work and part A's breaker defect moved to `TASK-1150`. The status line above is left for the owner to close.
- 2026-11-05: Part B no longer needs an owner decision. `TASK-1150` OD-1 settled it: tenant admins may bring their own key and their own self-hosted service, reversing the tenant half of the 2026-08-24 rule. The work is tracked in `docs/implementation/TASK-1150-Tenant-Self-Hosted-Inference/README.md`. The status line is left for the owner to close.
