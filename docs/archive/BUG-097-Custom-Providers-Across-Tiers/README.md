# BUG-097: Custom providers across AI provider tiers

| Field | Value |
|---|---|
| Status | Review (Text, STT and TTS delivered by TASK-1150; Embeddings and Vector store refused by owner decision; not verified against this issue) |
| Type | feature |
| Tier | Major: config cascade, tenancy |
| Source | https://github.com/ArcaAI/project-hope/issues/97 |
| Reporter | Indumatibv |

## Requirement Analysis

Administration > AI providers offers a fixed provider list on every tab. The issue asks to add custom providers and endpoints (vLLM, Ollama, llama.cpp, OpenAI-compatible) on Text generation, Speech-to-text, Text-to-speech, Embeddings and Vector store.

## Current State Evaluation

| Tier | State |
|---|---|
| Text, STT, TTS | `openai-compatible` custom endpoints shipped under TASK-1150 (OD-2, OD-12) |
| Embeddings | Refused: platform-only (TASK-1150 OD-12, AC-7) |
| Vector store | Refused for tenant endpoints (TASK-1150 AC-7) |
| Non-OpenAI-wire backends | Not covered: endpoints must follow the OpenAI API (OD-2) |

No TASK-1150 or BUG-100 record names this issue, and no record found shows the add-endpoint flow run live on the AI providers screen.

## Implementation Plan

1. Run the add-endpoint flow on `admin.taphuynh.dev` for Text, STT and TTS and record it here.
2. Tell the reporter that Embeddings and Vector store are out of scope by owner decision, or take a new decision.

## Implementation Summary

No code under this ticket. See `docs/implementation/TASK-1150-Tenant-Self-Hosted-Inference/README.md` and BUG-100.

## Change History

- 2026-11-05: Ticket created from the GitHub issue audit. Coverage mapped from TASK-1150; nothing re-tested.
- 2026-11-06: Verified against issue text, code and dev deployment. Verdict: partly fixed; the remainder is out of scope by owner decision. Add custom endpoint exists for Text, STT and TTS at tenant scope only (`self-hosted-panel.tsx:124`, tabs from `TENANT_SELF_HOST_SERVICES`, `provider-meta.ts:427`); the platform view has no such button (`ai-providers-screen.tsx`, `platform-provider-sections.tsx:113`). Embeddings and Vector store refused (AC-7, OD-12). No engine-type selector or custom REST: OpenAI wire only (OD-2, OD-19). Dev runs `d3816bf1` (deployment `bb96eca0`, Argo Synced and Healthy, 2026-11-05 16:20 UTC); `de840ad16` is not deployed. Live proof: Text on the cluster only. STT batch on the test stack only, TTS on mock transports only. The add flow was not re-run for this ticket.
