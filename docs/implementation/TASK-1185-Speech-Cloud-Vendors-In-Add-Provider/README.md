# TASK-1185 — Speech cloud vendors (Sarvam, Azure Speech, Azure AI Foundry) in Add provider

**Status:** Review · **Type:** bugfix (regression) · **Tier:** Standard · **Branch:** `dev-2.3`

## Requirement Analysis

TASK-1166 W5-C1 (`4d7cb7c60`, 2026-11-08) retired the old AI providers screen, which had one
Cloud tab per service with a vendor card for each `CLOUD_BYO_PROVIDERS` entry. The new
Add provider wizard (tenant) and Register provider flow (platform) offer only the LLM vendors
(`CLOUD_VENDOR_IDS` = azure, openai, anthropic, bedrock, vertex). Nobody decided to drop the
speech-only vendors, and nobody asked the owner, but since then there has been no screen where
an admin can add a Sarvam, Azure Speech or Azure AI Foundry connection or change its key. The
gateway still accepts all three (`CLOUD_BYO_PROVIDERS.stt/tts`) and the connection test probes
`stt:sarvam`, `tts:sarvam` and `stt:azure-speech`.

**Acceptance criteria**

- AC-1: Given the tenant Add provider wizard with "Your own cloud account", when the admin opens
  Cloud vendor, then Sarvam, Azure Speech and Azure AI Foundry are offered.
- AC-2: Given Sarvam is chosen, then Speech-to-text and Text-to-speech are offered and LLM is not;
  saving writes `stt/sarvam` and `tts/sarvam` rows with `provider: 'sarvam'` and the base URL.
- AC-3: Given the platform Register provider flow, then the same three vendors appear as Cloud cards.
- AC-4: The console's cloud vendor list equals the union of `CLOUD_BYO_PROVIDERS` for llm, stt, tts.

**Out of scope:** backend changes (none needed); bringing back the old screen; the existing
`azure` id meaning Azure Speech under TTS while its card reads "Azure OpenAI" (pre-existing).

## Approval

2026-11-21, owner: add the speech vendors to the new wizard (not restore the old screen), under a
new ticket TASK-1185.

## Implementation Plan

1. `apps/admin-console/src/shared/ai-platform/provider-types.ts`: add the three ids and their copy.
2. `features/ai-providers/model/provider-catalogue.ts`: drop the three now-duplicate labels from
   `OTHER_PROVIDER_LABELS` (they come from the vendor table).
3. Tests: tenant wizard Sarvam test (AC-1, AC-2); platform wizard card test (AC-3); replace the
   `provider-catalogue.task1166.test.ts` pin "equals CLOUD_BYO_PROVIDERS.llm" with AC-4.

**Test-impact map:** `provider-catalogue.task1166.test.ts:59` (pin changes, reason: the list is no
longer LLM-only); `provider-types.task1166.test.ts` (label parity, holds unchanged);
`add-endpoint-wizard.test.tsx`, `register-provider-wizard.task1166.test.tsx` (new cases).

## Implementation Summary

- `apps/admin-console/src/shared/ai-platform/provider-types.ts`: `CLOUD_VENDOR_IDS` and
  `CLOUD_VENDOR_COPY` gain `sarvam`, `azure-speech`, `azure-foundry`. Both wizards render from it,
  and their capability, field and row-writing logic was already per vendor, so no wizard code changed.
- `features/ai-providers/api/types.ts`: the console mirror of `CLOUD_BYO_PROVIDERS.stt` was missing
  `azure-foundry` (the gateway has had it since TASK-880); now matches the gateway.
- `features/ai-providers/model/provider-catalogue.ts`: three duplicate labels removed from
  `OTHER_PROVIDER_LABELS` (now read from the vendor table).
- Tests: AC-1/AC-2 in `add-endpoint-wizard.test.tsx` (new describe); AC-3 in
  `register-provider-wizard.task1166.test.tsx:56` (5 → 8 cards, reason: list no longer LLM-only);
  AC-4 replaces the LLM-only pin in `provider-catalogue.task1166.test.ts`.

**Gate evidence (stage ①/②, 2026-11-21)**

- RED: 4 failed / 53 passed (new and changed cases), before the fix.
- GREEN: `vitest related … --run` → `Test Files 41 passed (41)`, `Tests 505 passed (505)`.
- `pnpm typecheck` (admin-console): exit 0. `pnpm lint` (`--max-warnings 0`): exit 0.
- NOT RUN: live-browser check (local infra down: no Postgres/Vault/Redis containers); stage ③.

## Change History

| Date | Change |
|---|---|
| 2026-11-21 | Ticket opened; regression traced to `4d7cb7c60`; approach approved. |
| 2026-11-21 | Speech vendors restored in both wizards; console STT mirror aligned with gateway; gate ② green. |
