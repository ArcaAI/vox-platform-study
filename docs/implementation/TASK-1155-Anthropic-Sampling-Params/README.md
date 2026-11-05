# TASK-1155 — Anthropic calls fail with HTTP 400 because sampling parameters are always sent

| Field | Value |
|---|---|
| Status | Review (built locally, not committed, AC-7 not run) |
| Type | bugfix |
| Tier | Standard under the recommended option (OD-1 A). Major under OD-1 B |
| Risk flags | None under OD-1 A. Public contract and config tier under OD-1 B |
| Source | Comment by karanarca on [ArcaAI/project-hope#99](https://github.com/ArcaAI/project-hope/issues/99#issuecomment-6628510578), 2026-11-04. It has no GitHub issue of its own |
| Branch | `dev-2.3` |

## Requirement Analysis

In LLM Playground, Text Generation, provider `anthropic` with model `claude-haiku-5-5` fails with
`Upstream failure: Error code: 400 ... temperature is deprecated for this model.`

### Acceptance criteria

Given / When / Then, one test each (see the test list).

- **AC-1** Given any Anthropic request, when `generate` runs, then the `messages.create` call carries neither `temperature` nor `top_p`.
- **AC-2** Given the same request, when `generate_stream` runs, then the call carries neither field.
- **AC-3** Given a request that named `temperature` or `top_p`, when the field is left out, then one `text.generation.sampling_dropped` WARNING is recorded per provider and parameter, and the call still runs.
- **AC-4** Given a request that named neither field, when the adapter runs, then nothing is warned: a floor nobody asked for is not a dropped setting.
- **AC-5** Given an Anthropic request, when the span is opened, then it does not report `gen_ai.request.temperature`, because that value no longer reaches the model.
- **AC-6** Given Azure OpenAI, LM Studio and every other adapter, when a request runs, then its payload is unchanged.
- **AC-7** Given a real Anthropic key on the cluster, when `claude-haiku-5-5` runs in the Playground in both modes, then it answers with no 400.

### Out of scope

- Upgrading the `anthropic` SDK or moving to API version `2026-10-21`.
- The adjacent defects listed under Current State, unless OD-3 pulls them in.
- Any change to document templates, prompts or agent content.

### Assumptions

- No seeded model or agent depends on Anthropic sampling values. A grep of the seeds found Anthropic connection and price-book rows, and no `claude-*` model rows. Tenant-declared rows on a live database were not checked.

## Current State Evaluation

### Root cause

`AnthropicProvider._build_create_kwargs` sends both fields on every call, whatever the model
(`apps/text/src/text/providers/anthropic.py:204-205`). `resolve_request_defaults` guarantees they
are present, filling `temperature` 0.1 and `top_p` 0.95 when nobody set them
(`apps/text/src/text/core/defaults.py:66-70`). Streaming and non-streaming share that builder.

### Why the existing capability does not stop it

`AiModel._metadata.capabilities.supportedGenerationParams` and `withSupportedGenerationParams`
already exist, but cannot prevent this failure:

1. The filter runs for fallback candidates only (`text-agent-resolver.service.ts:328`, `kind !== 'primary'`).
2. It filters the agent's generation block. The Playground has no agent: it posts `provider`, `model` and `temperature` straight to `/generate` (`playground-llm-screen.tsx:356`).
3. Removing a value upstream does not help, because `apps/text` refills it from the floors.
4. An undeclared capability means unknown, so everything is sent. The BUG-099 Cloud provider tab sets no capabilities, and the connection editor only preserves them.

### Vendor rule

From the Claude API reference bundled with Claude Code, cached 2026-10-06. Not tested against the live API.

| Model | `temperature` / `top_p` / `top_k` on `2023-06-01` |
|---|---|
| Fable 5 and 5.1, Opus 5.5, 5, 4.8, 4.7, Sonnet 5 | Removed: 400 |
| Sonnet 5.5, Haiku 5.5 | Non-default values: 400 |
| Opus 4.6, Sonnet 4.6, Haiku 4.5 | Allowed |

- On API version `2026-10-21` all three return a 400 on every model, even at the default value.
- The default for `temperature` is 1, and any `top_p` counts as non-default. Fixing `temperature` alone would therefore probably fail next on `top_p` 0.95.
- There is no replacement setting.
- `uv.lock` pins `anthropic` 0.122.0, which is below the 2.0.0 release that switches the version. No code sets the version explicitly.

### Adjacent defects found, not fixed here

Read from code and the same reference. None reproduced.

| Defect | Where | Effect |
|---|---|---|
| `thinking: {type: "disabled"}` | `anthropic.py:224` | 400 on Opus 5.5 and Sonnet 5.5 at every effort, and on Fable. An agent with reasoning off would fail |
| Forced `tool_choice: {type: "tool"}` for `json_schema` | `anthropic.py:251` | 400 on Opus 5.5, Sonnet 5.5 and Fable 5.1. Structured output would fail |
| Bedrock Converse sends `temperature` and `topP` | `bedrock.py:268-270` | Claude on Bedrock may fail the same way. Not confirmed |
| Routing policy reads the top-level key | `ai-routing-policy.service.ts:434` | Other readers use `_metadata.capabilities`, so a nested declaration may read as unknown. Not confirmed |
| The capability filter skips the primary | `text-agent-resolver.service.ts:328` | Intended or not is unknown. The same gap exists for every provider |

## Owner Decisions

### OD-1 — How to stop sending the parameters

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** The Anthropic adapter never sends `temperature` or `top_p` | `apps/text` only. No schema, contract or console change. Same shape as the dropped repetition penalties at `anthropic.py:210-214` | Opus 4.6, Sonnet 4.6 and Haiku 4.5 lose custom sampling now rather than at the version switch |
| B Honour `supportedGenerationParams` per model | New request field, gateway stamping on every path, primary filtering, a console field to declare it, backfill of existing rows | Major. Keeps custom sampling on three models that lose it anyway at `2026-10-21`. Rows that declare nothing still fail unless the default flips |

Hardcoding a list of Claude model names is rejected under the configuration rule in `00-project-context.md`.
Option A is not configuration: it states what this adapter puts on the wire.

### OD-2 — What the Playground shows

The temperature slider would still move for Anthropic with no effect. **Recommended:** ship with the
log warning only, and treat a console notice as a follow-up. This leaves the reporter's "appropriate
error handling" criterion only partly met.

### OD-3 — Thinking and forced tool use

These two defects sit in the same adapter and would be the next failures on Sonnet 5.5 and Opus 5.5.
**Recommended:** a separate ticket, because changing structured output affects note generation and
needs its own tests. Haiku 5.5, the reported model, is not on the forced tool use list.

## Implementation Plan

### File order

1. `apps/text/src/text/core/defaults.py` — add `SAMPLING_DROPPED_EVENT` and `record_dropped_sampling(request, provider, model)`, which warns once per provider and parameter, only for a value the request carried.
2. `apps/text/src/text/providers/anthropic.py` — remove both fields from `_build_create_kwargs`, call `record_dropped_sampling`, and remove `gen_ai.request.temperature` from both spans.
3. Tests as below.

### Test list (each seen RED first)

| AC | Test | File |
|---|---|---|
| AC-1, AC-2 | Built kwargs omit both fields, with and without `stream` | new `test_task1155_anthropic_sampling.py` |
| AC-3 | A named value warns once, and the call runs | same |
| AC-4 | An unset value warns nothing | same |
| AC-5 | The span attributes omit temperature, on both paths | same |
| AC-6 | Azure, LM Studio and Bedrock payloads still carry the fields | existing tests, no duplicate added: `test_provider_edge_cases.py:65` and `:261`, `test_task1050_w5_native_chat.py:317` |
| AC-7 | Live check on the cluster, needs a real Anthropic key | manual, evidence pasted here |

### Test-impact map

| Test | Impact |
|---|---|
| `test_provider_edge_cases.py:65` | None, Azure |
| `test_provider_edge_cases.py:261` | None, Bedrock |
| `test_task1001_repetition_penalties.py:616-636` | Builds Anthropic kwargs. Expected to pass, must be run |
| `test_task1050_w5_native_chat.py:317` | None, LM Studio (confirmed during the build) |
| `test_task970_reasoning_posture.py`, `test_cloud_model_task579.py`, `test_provider_overrides.py`, `test_task818_*`, `test_task1150_*` | Use the Anthropic adapter, with no matching sampling assertions found. Covered by the related run |

### Gates

- Stage ① the new test file. Stage ② the modules importing `text.providers.anthropic` and `text.core.defaults`, plus `text:lint` and `text:typecheck`. Stage ③ `pnpm text:test`.
- `conda run` fails in the sandbox, so call the `arcaenv` binaries directly.
- No extra stage ③ gate applies under OD-1 A.

### Rollout

`apps/text` image only. No migration and no reseed. AC-7 needs a deploy, so it cannot be proven locally.

## Implementation Summary

The Anthropic adapter no longer sends `temperature` or `top_p`, on either path, and its spans no
longer report a temperature. A value a request named is logged once per provider and parameter as
`text.generation.sampling_dropped`, and the call runs.

### Files changed

- `apps/text/src/text/core/defaults.py` — `record_dropped_sampling`, `SAMPLING_PARAMS`, `SAMPLING_DROPPED_EVENT`, `REASON_ENGINE_REFUSES_SAMPLING`
- `apps/text/src/text/providers/anthropic.py` — both fields and both span attributes removed
- `apps/text/src/text/tests/unit/test_task1155_anthropic_sampling.py` — new, 8 tests

No migration, API or SDK contract change. Other adapters are untouched.

### Gate evidence (2026-11-05, `dev-2.3` at `d9d0f0c58` plus this uncommitted change)

Commands used the `arcaenv` binaries directly, because `conda run` fails in the sandbox.

RED, before the change. The one pass is AC-4, which already held:

```text
E   AssertionError: assert 'temperature' not in {'model': 'claude-haiku-5-5', 'max_tokens': 16384, 'temperature': 0.2, 'top_p': 0.8, ...}
E   AssertionError: assert [] == [('text.gener...': 0.2, ...})]
E   AssertionError: assert 'gen_ai.request.temperature' not in {'gen_ai.system': 'anthropic', ...
7 failed, 1 passed in 0.04s
```

GREEN, after the change:

```text
test_task1155_anthropic_sampling.py: 8 passed in 0.04s
src/text/tests/unit: 2751 passed, 4 skipped, 28 warnings in 40.44s
ruff check apps/text/src/: All checks passed!
black --check (the 3 changed files): 3 files would be left unchanged.
mypy --config-file apps/text/pyproject.toml apps/text/src/:
  apps/text/src/text/providers/pool.py:645: error: Returning Any from function declared to return "httpx._client.AsyncClient | httpx2._client.AsyncClient"  [no-any-return]
  Found 1 error in 1 file (checked 92 source files)
```

The mypy error is in a file this ticket did not change. Whether it predates this work on a clean
tree was not checked.

### NOT RUN

| Gate | Reason |
|---|---|
| AC-7 live Playground check | Needs a deploy and a real Anthropic key |
| `apps/text` integration tests | Need live infrastructure, and this change touches no `**/integration/**` code |

### Known limits

- The Playground temperature slider still moves for Anthropic and has no effect (OD-2).
- The 400 was never reproduced here. The fix rests on the reporter's error text, the code, and the bundled API reference.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Built test-first. Status moved to Review. Not committed |
| 2026-11-05 | Plan approved by Tap Huynh: OD-1 option A. OD-2 and OD-3 follow the recommendations unless the owner says otherwise |
| 2026-11-05 | Ticket opened and plan written from a code read. Nothing reproduced, no code changed. Number taken from the git log, because listing `docs/implementation` was denied. Re-check it before committing |
