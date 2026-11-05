# TASK-1156 — Anthropic structured output and thinking-off requests the Claude API rejects

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3`, not pushed, AC-12 not run) |
| Type | bugfix |
| Tier | Standard under the recommended options. Major under OD-2 B |
| Risk flags | Clinical: structured output feeds note generation. Compliance: OD-3 |
| Source | Split from TASK-1155 OD-3 |
| Branch | Target `dev-2.3`, built on `agent/busy-haslett-3a41bc` from `662ad22d3` |

## Requirement Analysis

TASK-1155 stopped the Anthropic adapter sending `temperature` and `top_p`. Two more request shapes
were suspected. This ticket confirms them from the code and the Claude API reference, and fixes them.

The read found three more defects on the same path. Two of them fail on **every** Claude model, so
structured output on Anthropic has probably never worked for the seeded note templates or the note
plan. Nothing here has been run against the real API (see Verification limits).

### Acceptance criteria

Given / When / Then, one test each.

- **AC-1** Given a `json_schema` request within the documented limits, when `generate` runs, then the call carries `output_config.format` with the bare schema, and no `tools` or `tool_choice`.
- **AC-2** Given the same request, when `generate_stream` runs, then the call carries the same `output_config.format`.
- **AC-3** Given the OpenAI envelope `{name, strict, schema}`, when the adapter builds the call, then only the inner `schema` is sent, and a bare schema is sent as it came.
- **AC-4** Given a schema with `type: [X, "null"]`, or with no `additionalProperties: false`, when the adapter builds the call, then the sent schema is one the API documents as valid, and the nullable field stays nullable.
- **AC-5** Given a schema over a documented limit, or one that cannot be converted, when `generate` runs, then the call carries one non-strict tool with a fixed valid name and `tool_choice: auto`, never `any` or `tool`, and one `text.structured_output.unconstrained` WARNING is recorded.
- **AC-6** Given the case in AC-5 on `generate_stream`, when the call runs, then it carries no tool, as it does today, and the same warning is recorded.
- **AC-7** Given a response with text JSON, a `tool_use` block, or a thinking block before either, when `_extract` runs, then `content` is the JSON string, and the thinking text stays in `reasoning`.
- **AC-8** Given reasoning OFF, when the first call is built, then it carries `thinking: {"type": "disabled"}`, as it does today.
- **AC-9** Given that call answers the documented 400 naming `thinking.type.disabled`, when the adapter handles it, then it retries once, on both paths, and the retry carries `between_tools` if the error names it and no `thinking` otherwise.
- **AC-10** Given the retry leaves thinking on, when it runs, then `off_not_expressible` is recorded through `record_unenforceable`, and the call still runs.
- **AC-11** Given any other 400, when the adapter handles it, then it does not retry and the error propagates.
- **AC-12** Given a real Anthropic key, when the matrix under Verification limits is run, then no request answers 400.

### Out of scope

- Any change to document templates, prompts, agent content or schema producers. Templates are frozen.
- Bedrock (OD-4), the SDK version, and API version `2026-10-21`.
- Rendering a named effort as `output_config.effort`, and `response_format.type = "json"`.

### Assumptions

- `/generate` callers read `content` as a JSON string and do not care which block it came from.
- No schema carries patient data (OD-3 asks the owner to confirm this).

## Current State Evaluation

### Confirmed defects, all in `apps/text/src/text/providers/anthropic.py`

| # | Defect | Where | Fails on | How confirmed |
|---|---|---|---|---|
| D-1 | `thinking: {"type": "disabled"}` | `:229` | 400 on Opus 5.5, Sonnet 5.5, Fable. On Opus 5 and Haiku 5.5 accepted at effort `high` or below. The adapter sends no effort, so Opus 5 is fine. Haiku 5.5 defaults to `medium`, so it is fine too | Reference, including the 400 text |
| D-2 | Forced `tool_choice: {"type": "tool"}` | `:256` | 400 on Opus 5.5, Sonnet 5.5, Fable 5.1, Mythos 5.1 | Reference and live docs |
| D-3 | Tool name taken from the schema `title` | `:248` | **Every model**, for a title outside `^[a-zA-Z0-9_-]{1,128}$`. Both seeded note titles fail: `Consultation Note — New / Referral Visit` | Live docs plus seed read |
| D-4 | The `{name, strict, schema}` envelope is sent as `input_schema` | `:253` | **Every model**: the sent object has no `type: object`. Hits the note plan and every agent `outputSchema` | Probe of the current adapter, output below |
| D-5 | `generate_stream` never applies the schema | `:358` onward | Every model. Not a 400: the constraint is silently lost | Code read |

Probe of the current adapter with the note plan's real shape:

```text
{"tools": [{"name": "output", "description": "Structured output schema",
  "input_schema": {"name": "note_plan_sections_output", "strict": true, "schema": {"type": "object", ...}}}],
 "tool_choice": {"type": "tool", "name": "output"}}
```

No test covers this: a grep for `_apply_structured_output`, `tool_forced` and `tool_choice` across
`apps/text/src/text/tests` finds nothing.

### Who sends what

| Producer | Shape | Unions | Reaches Anthropic through |
|---|---|---|---|
| `buildTurnResponseFormat`, `turn-contract.ts:210` (live turn) | Bare, 4 unions per section | **40 and 44** on the two seeded notes | `generate` |
| Document compiler, `document-template-compiler.ts:263` | Bare, nullable sections, `type` arrays | 10 and 11 | `generate` |
| `section_response_format`, `note_plan/executor.py:206` | Envelope, flat required strings | 0 | `generate` and `generate_stream` |
| `output_schema_response_format`, `core.py:3374` (agents) | Envelope, tenant-authored | Unknown | `generate` and `generate_stream` |
| `SOAP_RESPONSE_FORMAT`, `_soap.py:76` | Bare, objects not closed | 0 | `generate` |
| DNA writing style, `dna-writing-style.processor.ts:939` | Agent-authored | Unknown | `generate` |

### Vendor limits on `output_config.format` (live docs, read 2026-11-05)

- Available on all current models and on Bedrock.
- Every object needs `additionalProperties: false`. Numeric and string constraints are unsupported.
- At most **16** union parameters (`anyOf` or `type` arrays) and **24** optional parameters per request.
- Beyond a limit, or if the grammar is too big, it answers 400 `Schema is too complex for compilation`. Compilation has a 180 second timeout, and the compiled schema is cached for 24 hours.
- Works with thinking and streaming. Citations and prefill are incompatible, and this adapter uses neither.
- **PHI must not appear in a schema**, because cached schemas lack the protections prompts get.

### SDK, checked against the installed `anthropic` 0.122.0

| Need | Result |
|---|---|
| `output_config={"format": ...}` | Typed parameter on `messages.create`, reaches the body unchanged (probed) |
| `thinking: {"type": "between_tools"}` | Not in the types, but reaches the body unchanged (probed). `kwargs` is `dict[str, Any]`, so mypy should not object |
| `anthropic.transform_schema` | Public. Closes objects and moves unsupported keywords into the description. **Raises `AssertionError` on `type: ["string", "null"]`** and `ValueError` on a property with no type (probed). Using it directly would crash on every note template |
| Models API `capabilities.thinking.types` | Only `adaptive` and `enabled`. It cannot say whether `disabled` is accepted, so a live lookup does not solve D-1 |

No SDK upgrade is needed.

### Bedrock: does Claude fail the same way?

**Very likely yes, and for more models, but it is not proven.** `bedrock.py:268-270` sends
`temperature` and `topP` on every Converse call.

- The reference says sending both errors on every Claude 4 and later model, so even the older Claude models this path can reach should fail, not only the newest.
- Anthropic documents Converse only for Opus 4.6 and earlier. Opus 4.7 and later are documented through `InvokeModel` and the Messages-API endpoint. Whether they work through Converse at all is undocumented.
- `bedrock.py:278-289` has D-2, D-3 and D-4 too, in Converse's spelling.
- A fix must not touch other families, because this adapter serves more than Claude. See OD-4.

### Other findings, not fixed here

| Finding | Where |
|---|---|
| `thinking: {"type": "adaptive"}` on Haiku 4.5, which takes only `budget_tokens`, is probably a 400 | `anthropic.py:231` |
| The class comment says no effort can be sent. `output_config.effort` is now typed in the SDK | `anthropic.py:92-99` |
| `response_format.type = "json"` is ignored by this adapter | `anthropic.py:246` |
| The reasoning-off budget guard (TASK-1069) exists only in LM Studio | `lmstudio.py:229` |

## Owner Decisions

All four approved as recommended by the owner, 2026-11-05: OD-1 A, OD-2 A, OD-3 accepted, OD-4 separate ticket.

### OD-1 — How `json_schema` reaches Anthropic

The rule is decided by the **schema**, never the model, so no Claude model list exists.

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** `output_config.format` when the schema fits the limits, otherwise one non-strict tool with `auto` | Guaranteed JSON for the note plan and document schemas. Works on every model | Two paths. The live turn schema (40+ unions) takes the weaker path: the model may answer in text, which the gateway's existing prose handling must catch |
| B `output_config.format` always | One path, the replacement the reference suggests | The live turn schema would be over the documented limit by 2.5 times, so every live note turn on Anthropic should 400 |
| C Tool with `auto` always | One path, no limits, no cached schemas | Loses the guarantee everywhere, including final notes, and `auto` does not promise a call |

The 16 and 24 limits become constants in the adapter. They are vendor wire facts like the
`budget_tokens` floor, not tuning values. Grammar-size 400s have no published threshold, so they
cannot be predicted: they fail loudly, as today. Under A, `generate_stream` also gains the constraint,
which changes the streamed note plan from unconstrained to JSON-constrained.

### OD-2 — What reasoning OFF does when `disabled` is refused

No single request honours OFF on every model. This matters because seeded generation agents run with
reasoning off (`25-agents.ts:817`, `:891`).

| Option | Behaviour | Cost |
|---|---|---|
| **A (recommended) Retry on the documented 400** | Send `disabled`. On that exact 400, retry once with `between_tools` if the error names it, otherwise with no `thinking`, and record it | OFF stays honoured wherever it works today. `apps/text` only, no fixture change. Couples to vendor error text: if it changes, the request fails as it does now. One extra fast rejected call per request on those models. Fable's exact text is undocumented |
| B Declare it on the model | New `_metadata.capabilities` key, gateway stamp, wire field, console field, backfill, fixture change | Fits the config rule most directly. Major. Claude rows are tenant-declared and undeclared rows still need a default, and the Playground has no agent |
| C Always omit `thinking` when OFF | Smallest change, no 400 possible | **Regression:** thinking turns on for Opus 5, Sonnet 5 and Haiku 5.5, which honour OFF today. More cost and latency, and thinking shares `max_tokens` with the note |

Lowering effort instead is rejected: `core/reasoning.py` rule 3 forbids approximating OFF that way.
On Opus 5.5 and Fable, OFF cannot be honoured at all, so thinking runs and shares `max_tokens`. An
over-spent note ends with `stop_reason: max_tokens`, reported as `length`, not an empty success.

### OD-3 — PHI in cached schemas

`output_config.format` schemas are cached for up to 24 hours outside the PHI protections. Reading the
producers, schemas hold template titles, section keys and tenant-authored instructions, not patient
data. A tenant could still type PHI into a template. **Recommended:** accept, and record it here.
The alternative is OD-1 C.

### OD-4 — Bedrock

**Recommended:** a separate ticket. It needs a live AWS check, a rule for recognising Claude among
the adapter's families, and possibly a move off Converse. Say if you want it folded in here.

## Implementation Plan

Written for the recommended options. It changes if the owner chooses differently.

### File order

1. `apps/text/src/text/core/structured_output.py` (new): `bare_schema(rf)`, `constrainable_schema(schema)` returning the converted schema or `None`, `UNCONSTRAINED_EVENT`, `record_unconstrained(...)`.
   - `type` arrays become `anyOf`, then `anthropic.transform_schema` runs. A `ValueError`, `AssertionError` or a count over a limit returns `None`.
   - `lmstudio.py` keeps its own envelope helper. Unifying them is not this ticket.
2. `apps/text/src/text/providers/anthropic.py`:
   - `_build_create_kwargs` sets `output_config` for both paths.
   - `_apply_structured_output` becomes the fallback tool, for `generate` only: fixed name `structured_output`, `tool_choice: {"type": "auto", "disable_parallel_tool_use": true}`, and one sentence appended to the system prompt telling the model to answer through the tool. `strict` is not set.
   - `_create_with_thinking_fallback` wraps `messages.create` on both paths and catches `anthropic.BadRequestError` for AC-9 to AC-11.
   - Update the `reasoning_support` comment.
3. Tests as below. `tests/contracts/reasoning-posture.fixture.json` is unchanged: the class stays `native-off`.

### Test list (each seen RED first)

New file `apps/text/src/text/tests/unit/test_task1156_anthropic_structured_output.py`.

| AC | Test |
|---|---|
| AC-1, AC-2 | Built kwargs on both paths carry `output_config.format` and no tools |
| AC-3 | Envelope is unwrapped, bare passes through, a bare schema with a `schema` property is not mistaken for an envelope |
| AC-4 | Real shapes copied from the document compiler, the turn contract and `_soap.py`: nullable preserved, every object closed |
| AC-5 | The 44-union turn shape and an untyped property take the tool path. A title with spaces and an em dash yields a valid tool name. Exactly 16 unions and 24 optionals stay on `output_config` |
| AC-6 | Streaming over the limit sends no tool and warns |
| AC-7 | `_extract` on text JSON, on `tool_use`, and with a thinking block first |
| AC-8 to AC-11 | Mocked `BadRequestError` carrying each documented message, on both paths, counting calls |
| AC-12 | Live, manual, evidence pasted here |

### Test-impact map

| Test | Impact |
|---|---|
| `test_task970_reasoning_posture.py:383` | Still true: the first call sends `disabled` |
| `test_task818_prompt_cache_prefix.py` | Reads Anthropic kwargs, and the fallback appends to `system`. Expected to pass because it sends no schema. Must run |
| `test_task1155_anthropic_sampling.py`, `test_task1001_repetition_penalties.py`, `test_provider_overrides.py`, `test_cloud_model_task579.py`, `test_vision_capability.py`, `test_task818_client_cache.py`, `test_task1050_w5_native_chat.py`, `test_task1150_*` | Use the adapter or its client. A mocked `messages.create` must still work through the wrapper. Must run |
| `apps/harness` note plan and `core.agent` | No code change. The response shape is the same JSON string. A streamed note plan now gets constrained JSON, which its parser already expects from LM Studio. To be checked by reading `_read_generation_stream`, and `pnpm harness:test` runs if anything looks shape-dependent |
| `packages/applications` live documentation | No code change. On the fallback path a text answer takes the existing prose branch (`live-documentation.service.ts:5133`, `:5179`). Read during the build, not run |
| Azure, LM Studio, Bedrock and other adapters | Untouched |

### Gates

- Stage ① the new file. Stage ② all `apps/text` unit tests, `text:lint`, `black --check`, `text:typecheck`.
- TASK-1155 recorded one mypy error at `providers/pool.py:645`. Check it on a clean tree first, so it is not attributed to this work.
- Stage ③ `pnpm text:test`.

### Rollout

`apps/text` image only. No migration, no reseed, no contract change. Merge target is confirmed with the
owner before merging. Never pushed by this session.

## Verification limits

No Anthropic key is used in this ticket. AC-12 needs one, against this matrix:

| Check | Models |
|---|---|
| Plain JSON schema, both paths | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.1, Opus 4.8 |
| Real document schema with `anyOf` nullables: accepted, and how long first compile takes | Opus 5.5, Haiku 5.5 |
| Live turn schema on the tool path: how often the model calls the tool, and what the gateway does when it does not | Opus 5.5, Sonnet 5.5 |
| Reasoning OFF: exact 400 text, retry outcome | Opus 5.5, Sonnet 5.5, Fable 5.1 |
| Reasoning OFF: accepted first time, no retry | Opus 5, Haiku 5.5, Opus 4.8 |
| Whether the 16 and 24 limits are enforced as documented | Any |

Separately, the Bedrock question needs an AWS credential.

## Implementation Summary

Structured output on Anthropic now goes through `output_config.format` on both paths when the schema
fits the documented limits. Otherwise `generate` offers one non-strict tool with `auto`, and a stream
sends no tool. Either way a schema that was not enforced logs `text.structured_output.unconstrained`.
Reasoning OFF still sends `disabled`, and a model that refuses it is retried once.

### Files changed

- `apps/text/src/text/core/structured_output.py` — new: `bare_schema`, `constrainable_schema`, `record_unconstrained`
- `apps/text/src/text/providers/anthropic.py` — `_apply_output_format`, `_apply_structured_output` rewritten as the fallback, `_create`, `tool_forced` renamed `tool_offered`, the class comment corrected
- `apps/text/src/text/tests/unit/test_task1156_anthropic_structured_output.py` — new, 42 tests

No migration, API, SDK, fixture, template or prompt-content change. Other adapters are untouched.

### What differs from the plan

| Change | Why |
|---|---|
| A free-form object (`additionalProperties` not `false`, or no `properties`) and a `definitions` block also take the fallback | The API requires every object closed, so `transform_schema` would turn a free-form map into an empty object and silently lose the answer. The SDK also leaves `definitions` unconverted, which would dangle its `$ref`s |
| Three tests run the real `AsyncAnthropic` client over a stubbed HTTP transport | The retry matches `exc.message`, which the SDK builds from the JSON body. Hand-built exceptions could not prove that match |
| The warning is per call, not once per process | It is a fact about one generation, like `record_unenforceable` |

### Gate evidence (2026-11-05, on top of `c592f596e`)

Commands used the `arcaenv` binaries directly.

RED, before the change. The 13 passes are behaviour that already held, and the 8 errors are the
fixture importing the module that did not exist yet:

```text
18 failed, 13 passed, 8 errors in 44.78s
```

GREEN, after the change:

```text
test_task1156_anthropic_structured_output.py: 42 passed in 0.53s
src/text/tests/unit: 2793 passed, 4 skipped, 28 warnings in 45.31s
src/text/tests (stage 3): 2809 passed, 4 skipped, 16 deselected, 28 warnings in 32.17s
ruff check apps/text/src/: All checks passed!
black --check (the 3 changed files): 3 files would be left unchanged.
mypy --config-file apps/text/pyproject.toml apps/text/src/:
  apps/text/src/text/providers/pool.py:645: error: Returning Any from function declared to return "httpx._client.AsyncClient | httpx2._client.AsyncClient"  [no-any-return]
  Found 1 error in 1 file (checked 93 source files)
```

The mypy error is not from this ticket: the same line failed on a clean tree before any code changed
(`checked 92 source files`). The 16 deselected tests are excluded by the suite's default marker
filter, which this run did not change.

After the merge into `dev-2.3` (`65670a268`), run from the primary checkout:

```text
src/text/tests: 2809 passed, 4 skipped, 16 deselected, 28 warnings in 37.71s
ruff check apps/text/src/: All checks passed!
black --check (the 3 changed files): 3 files would be left unchanged.
mypy: the same single error at providers/pool.py:645 (checked 93 source files)
```

### Consumers, read and not run

- Harness streaming: `_read_generation_stream` collects `chunk` text, so JSON arrives the same way as any text.
- Live documentation on the fallback: clean prose goes to the tolerant parser, and malformed JSON gets a repair retry (`live-documentation.service.ts:5133`, `:5179`). Because the gateway sets `structured` for every non-Ollama provider, a truncated answer here counts as a JSON failure even if it is prose.
- `apps/harness` and `packages/applications` were not changed, and their suites were not run.

### NOT RUN

| Gate | Reason |
|---|---|
| AC-12 live matrix, above | No Anthropic key used. Every vendor rule here comes from the docs, and no 400 was reproduced |
| Bedrock | Separate ticket (OD-4), needs an AWS credential |

### Known limits

- The live turn schema has no enforcement on Anthropic. `auto` does not promise a tool call, and non-strict input is not validated by the API.
- A recursive `$ref`, or a schema whose grammar is too large, still answers 400. Neither can be detected by counting.
- If the vendor rewords the `thinking.type.disabled` error, those models fail as before. Fable's text is undocumented, so Fable may not retry until AC-12 confirms it.
- On Opus 5.5 and Fable, OFF cannot be honoured. Thinking runs and shares `max_tokens` with the note, and the TASK-1069 budget guard does not cover this adapter.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Merged into `dev-2.3` on the owner's instruction as `65670a268`, gates re-run on the result. Not pushed |
| 2026-11-05 | Built test-first and committed locally. Status moved to Review |
| 2026-11-05 | Plan approved by the owner in session: OD-1 A, OD-2 A, OD-3 accepted, OD-4 separate ticket |
| 2026-11-05 | Ticket opened and plan written. D-1 and D-2 confirmed from the reference, D-3 to D-5 found. No application code changed. Number taken from `dev-2.3` and all agent branches, highest was TASK-1155. `docs/archive` was not read (off-limits this sprint), so re-check before merging |
