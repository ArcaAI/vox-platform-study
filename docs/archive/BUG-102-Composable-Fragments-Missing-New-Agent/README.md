# BUG-102: Composable Fragments missing during new agent creation

| Field | Value |
|---|---|
| Status | Review (fixed by TASK-1157; deployed at `ddcbf4dce`; verified on ArcaAI UAT and BCMCH) |
| Type | bugfix |
| Tier | Standard |
| Source | https://github.com/ArcaAI/project-hope/issues/102 |
| Reporter | karanarca |

## Requirement Analysis

Knowledge & Agents > New Agent > Model & Prompt no longer offers Composable Fragments. Reported on the ArcaAI and BCMCH tenants.

## Current State Evaluation

The option was hidden at `instruction-binding-form.tsx:222`, because both callers passed `simple`.

## Implementation Plan

Delivered under `docs/implementation/TASK-1157-Agent-Fragments-And-Template-Truth/README.md`.

## Implementation Summary

| Item | Value |
|---|---|
| Repo / branch | `arca/hope-v2`, `dev-2.3` |
| Commits | `3a2447fab`, merge `bf241c93e`, follow-up merge `9d5083c69` |
| Deployed | `ddcbf4dce`, promoted `dev-ddcbf4dc`, deployment repo `0e9e703`, pipeline #1090 |
| Cluster evidence | ArcaAI UAT: Advanced options reveals fragments; the wizard built and published a fragments agent; the option survives leaving and returning |
| Not run | API e2e, per-screen axe, light theme (TASK-1157 records the rest) |

## Change History

- 2026-11-05: Ticket created to link the GitHub issue to TASK-1157. Evidence copied from TASK-1157; nothing re-tested.
- 2026-11-05: Re-verified on `ddcbf4dce` in ArcaAI UAT and BCMCH: option present and selectable. See `evidence/reverify-2026-11-05/`.
