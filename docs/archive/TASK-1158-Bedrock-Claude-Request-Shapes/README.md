# TASK-1158 — Claude on Bedrock: request shapes the model refuses, and structured answers that come back empty

| Field | Value |
|---|---|
| Status | Review (merged into local `dev-2.3` at `ad1feb310`, not pushed, AC-11 not run) |
| Type | bugfix |
| Tier | Standard under the recommended options. Major under OD-1 B |
| Risk flags | Clinical: structured output feeds note generation. Compliance: OD-3 |
| Source | Split from TASK-1156 OD-4 |
| Branch | Merged into `dev-2.3` from `agent/friendly-knuth-783eac` |

## Requirement Analysis

TASK-1155 and TASK-1156 fixed the request shapes the Claude API rejects in the direct Anthropic
adapter. `apps/text/src/text/providers/bedrock.py` has the same shapes, in Converse's spelling. This
ticket fixes them for Claude, and leaves every other Bedrock family's payload as it is.

Reading the adapter found two further defects, D-5 and D-6. D-5 is the most serious: a structured
answer is returned **empty** even when the call succeeds. Nothing here has been run against real
AWS (see Verification limits).

### Acceptance criteria

Given / When / Then, one test each.

- **AC-1** Given a Bedrock model id, when the adapter classifies it, then a bare id, a geo or global inference profile id, and a foundation-model or inference-profile ARN in the `anthropic` namespace are Claude, and every other id is not.
- **AC-2** Given a Claude request, when either path builds its call, then `inferenceConfig` carries `maxTokens` and no `temperature` or `topP`, one `text.generation.sampling_dropped` WARNING is recorded for a value the request named, and the span does not report a temperature.
- **AC-3** Given a non-Claude id, when either path builds its call, then the call is identical to today's, including the forced tool, and the span still reports the temperature.
- **AC-4** Given a Claude `json_schema` request within the limits, when either path builds its call, then it carries `outputConfig.textFormat` with the bare schema as a JSON string, and no `toolConfig`.
- **AC-5** Given a Claude schema over a limit, or one that cannot be converted, when `generate` builds its call, then it carries one tool named `structured_output`, `toolChoice: {"auto": {}}`, the instruction in `system`, and one `text.structured_output.unconstrained` WARNING. Exactly 16 unions and 12 optional properties stay on `outputConfig`.
- **AC-6** Given the case in AC-5 on `generate_stream`, when the call is built, then it carries no tool, and the same warning is recorded.
- **AC-7** Given a response holding text, a `toolUse` block, or a reasoning block before either, when `generate` reads it, then `content` is the answer as a string, and the reasoning stays in `reasoning`.
- **AC-8** Given a connection with a guardrail, when a Claude call is built on any route above, then `guardrailConfig` is still sent.
- **AC-9** Given a Bedrock client, when it is built, then its read timeout is `PROVIDER_TIMEOUT_FLOOR_S` and its retry setting is unchanged.
- **AC-10** Given the shared module changes, when the Anthropic adapter runs, then its limit stays 24 and its behaviour is unchanged.
- **AC-11** Given a real Bedrock key, when the matrix under Verification limits is run, then no request is refused.

### Out of scope

- Any change to document templates, prompts, agent content or schema producers. Templates are frozen.
- Payload changes for non-Claude families. D-3, D-4 and the empty stream reach them too (see OD-5).
- Rendering reasoning or effort on Bedrock. `reasoning_support` stays `UNSUPPORTED`, so `tests/contracts/reasoning-posture.fixture.json` does not change.
- A new gateway, console or wire field, under the recommended options.

### Assumptions

- `/generate` callers read `content` as a JSON string, as TASK-1156 assumed.
- No schema carries patient data (OD-3 asks the owner to confirm this for AWS too).

## Current State Evaluation

### Defects in `apps/text/src/text/providers/bedrock.py`

| # | Defect | Where | Fails on | How confirmed |
|---|---|---|---|---|
| D-1 | `temperature` and `topP` on every call | `:268-270` | Claude only. Opus 4.7 and later refuse them, and earlier Claude 4 models refuse the pair | Anthropic reference. Third-party reports of the 400 on Bedrock Converse (below). Not reproduced |
| D-2 | Forced `toolChoice` | `:288` | Models whose AWS card allows `auto` and `none` only: Opus 5.5 and Sonnet 5.5 confirmed. The Claude API refuses it on Fable 5.1 and Mythos 5.1 too | AWS cards and Anthropic reference. Not reproduced |
| D-3 | Tool name taken from the schema `title` | `:282` | **Every family** for a title outside `[a-zA-Z0-9_-]+`, 64 characters at most. Seeded note titles fail | Pinned service model `ToolName`, and the probe below. The rejection itself is not reproduced |
| D-4 | The `{name, strict, schema}` envelope is sent as the tool schema | `:284` | **Every family**: the object sent has no `type: object` | Probe below. The rejection itself is not reproduced |
| D-5 | **A tool answer is discarded.** `generate` joins `text` blocks only, so a successful forced-tool answer returns `""` | `:345-346` | **Every family, confirmed in code.** No test has a `toolUse` block in a response | Probe below |
| D-6 | The stream reads text deltas only, so a forced-tool stream carries no answer | `:431-442` | Every family | Code read |
| D-7 | No read timeout, so botocore's default of **60 seconds** applies. AWS says first schema compilation takes up to about 90 seconds, and to allow at least 120 | `:175` | Every family. Also any non-streamed generation over 60 seconds, with one attempt only | Probed the default. AWS docs |

Probe of the current adapter on `dev-2.3`:

```text
default read_timeout 60 connect 60
ToolName string {'min': 1, 'max': 64, 'pattern': '[a-zA-Z0-9_-]+'}
envelope {"inferenceConfig": {"temperature": 0.1, "maxTokens": 16384, "topP": 0.95}, "toolConfig": {"tools": [{"toolSpec": {"name": "output", "description": "Structured output schema", "inputSchema": {"json": {"name": "note_plan_sections_output", "strict": true, "schema": {"type": "object", ...
seeded title {..., "toolConfig": {"tools": [{"toolSpec": {"name": "Consultation Note — New / Referral Visit", ...
generate content with forced tool answer = ''
```

So structured output on Bedrock has probably never returned an answer on any family. No seeded
`AiModel` serves Bedrock today: the only seeded row, `bedrock-claude-3.5-haiku`, is retired, so a
Bedrock model is a tenant-declared row. Whether any tenant has one could not be checked: the local
database was not reachable from this session.

### Which APIs serve Claude on Bedrock

TASK-1156 recorded that Anthropic documents Converse only for Opus 4.6 and earlier. That is true of
Anthropic's pages, but it is not the whole picture. **AWS's own model cards list Converse as supported.**

| Source, read 2026-11-05 | Says |
|---|---|
| AWS model cards: Opus 5.5, Opus 5, Opus 4.8, Opus 4.7, Opus 4.6, Sonnet 5.5, Sonnet 5, Haiku 5.5, Haiku 4.5, Fable 5.1, Claude 3 Haiku | Converse **and** Invoke are supported on `bedrock-runtime` on all eleven. The Opus 5.5 card ships a Converse sample |
| The same cards, `bedrock-mantle` (Opus 5.5 card read in full) | Messages only. **Guardrails are not supported** there, and no application inference profiles. Opus 5.5 is in-Region in three regions only |
| AWS Opus 5.5 card | Recommends `bedrock-runtime` for new applications. Long-term Bedrock API keys work with Invoke and Converse |
| Anthropic "Claude on Amazon Bedrock (Opus 4.6 and earlier)" | Opus 4.7 and later are reachable through `InvokeModel` on `bedrock-runtime` |
| AWS "Structured outputs for Claude" | On `bedrock-runtime`, Converse, InvokeModel and the Messages API all work. Converse uses `outputConfig.textFormat` |

The third-party 400 reports point the same way: the refusal is a sampling complaint from the model,
which suggests the request reached it through Converse. Examples:
[langchain-aws#1094](https://github.com/langchain-ai/langchain-aws/issues/1094),
[vercel/ai#21380](https://github.com/vercel/ai/issues/21380),
[hermes-agent#36151](https://github.com/NousResearch/hermes-agent/issues/36151). These are community
reports, not vendor statements.

### Converse's structured output, checked against pinned botocore 1.43.72

| Need | Result |
|---|---|
| `outputConfig.textFormat` | On both `Converse` and `ConverseStream`. `{"type": "json_schema", "structure": {"jsonSchema": {"schema": "<JSON string>", "name": ...}}}`. Only `schema` is required, and it is a **string** |
| `toolChoice` | `auto`, `any`, `tool`. No `none`, and no way to say one call at most |
| `toolSpec.strict` | Exists. Not used, as in TASK-1156 |
| `outputConfig.effort` | Exists. The TASK-970 comment at `bedrock.py:188` and the posture fixture predate it. Out of scope, recorded under Other findings |

### Vendor limits differ from the direct API

| Limit | Anthropic direct | Bedrock |
|---|---|---|
| Union parameters | 16 | 16 |
| Optional parameters | 24 | **12**, counted across all nested objects |
| Over the optional limit | 400 | `ValidationException`, which can take up to about 90 seconds to arrive |
| Compile time | 180 second timeout | Up to about 90 seconds |
| Grammar cache | 24 hours, outside PHI protections | 24 hours, encrypted with AWS-managed keys |

### What `core/structured_output.py` gives this ticket

| Piece | Reuse |
|---|---|
| `bare_schema` | As it is |
| `record_unconstrained` | As it is, with `provider="bedrock"` |
| `constrainable_schema` | Reused, with a new keyword `max_optional` defaulting to today's 24. Bedrock passes 12. Hardcoding 24 would send schemas AWS refuses after a 90 second wait |
| `MAX_UNION_PARAMETERS` | As it is. Both vendors say 16 |
| `_STRUCTURED_TOOL_NAME`, `_STRUCTURED_TOOL_INSTRUCTION` in `anthropic.py` | Moved to the shared module, so the two adapters cannot drift |
| `AnthropicProvider._extract`, `_create` | Not reusable. `_extract` reads SDK objects where Converse returns dicts, and `_create` retries a `thinking` field Converse does not send |

The module's docstring says Anthropic and needs to say both.

### Other findings, not fixed here

| Finding | Where |
|---|---|
| `apply_timeout` has no caller in `apps/text/src`, so every adapter that defines it runs at the 300 second floor | `anthropic.py:137`, `openai.py:94`, `openai_compat.py:110` |
| `outputConfig.effort` exists, so the "no reasoning member" evidence is only partly current. Thinking is on by default on Opus 5 and Haiku 5.5, and always on for Opus 5.5, so it shares `maxTokens` with the note | `bedrock.py:188`, `reasoning-posture.fixture.json:118` |
| A `refusal` stop is not in the pinned `StopReason` enum. If Bedrock sends one it degrades to `other` | `stats.py:62` |
| `isKnownCloudVendorHost` does not match `*.api.aws`, which would matter only under OD-2 C | `ai-provider-connection/constants.ts:245` |

## Owner Decisions

All five approved as recommended by the owner in session, 2026-11-05: OD-1 A, OD-2 A, OD-3 accepted including the AWS grammar cache, OD-4 on every family's client, OD-5 as recommended.

### OD-1 — How Claude is recognised

The id Bedrock takes has a vendor grammar: `[geo.]<provider>.<model>`. AWS lists `anthropic` as a
provider, as it lists `meta` and `amazon`.

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** Read the provider namespace of the id | One pattern in the adapter, no model names, so a new Claude needs no change. Same standing as the `_BEDROCK_IMAGE_FORMATS` wire fact. The model id itself stays configuration on `AiModel` | An **application inference profile** or provisioned-model ARN is opaque, so it is classed non-Claude and keeps today's payload. Those Claude rows stay broken exactly as they are today |
| B Declare the family on the model row | New `_metadata.capabilities` key, gateway stamp, wire field, console field, backfill. Covers opaque ARNs. It is what the TASK-970 comment asked for | Major. Every existing row needs a value, and an undeclared row still needs a default, which is A again |
| C Send as today, and retry when refused | No recognition at all | A failed call on every Claude request, coupled to error wording that differs between models. Cannot tell a model that takes sampling from one that does not, so it changes other families' failure handling too |

Under A, B stays available later for opaque ARNs. There is no evidence yet that any tenant needs it.

### OD-2 — Whether Claude stays on Converse

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** Stay on Converse | Payload fixes only. Same client, host, bearer key, guardrail, byte hooks, stream loop and stats. AWS lists it on every card read | Reasoning stays unrendered. New Anthropic features arrive through Converse later or never, for example mid-conversation system messages |
| B `InvokeModel` for Claude | Native Anthropic body on the same host and key. Guardrails are parameters there. Opens the way to `thinking` and `output_config` as the direct adapter sends them | A second request builder, response parser, stream decoder and stats mapping, none testable here without AWS. Most of the risk for no fix this ticket needs |
| C The Messages API through the Anthropic SDK | Reuses the direct adapter almost whole. Two hosts offer it: `bedrock-mantle`, or `bedrock-runtime` at `/anthropic` as the AWS card shows | On `bedrock-mantle`, **no Guardrails**, which silently removes a tenant's safety control, plus a new host and only three regions for Opus 5.5. On `bedrock-runtime`, how a guardrail attaches to this path is undocumented in what I read, and the older models need the older API version. Not recommended |

Under A, the direct-adapter thinking retry is not needed: this adapter sends no `thinking`.

### OD-3 — Structured output on Converse, and PHI in cached grammars

**Recommended:** the same rule as TASK-1156 OD-1 A, decided by the schema and not the model.
`outputConfig.textFormat` when the schema fits, otherwise one non-strict tool with `auto` on
`generate`, and no tool on a stream.

As on the direct API, the seeded live turn schema has 40 to 44 unions, so it takes the weaker path and
is not enforced. The document compiler's 10 and 11 unions fit.

TASK-1156 OD-3 accepted schemas being cached outside PHI protections on Anthropic. That acceptance
does not cover AWS, so it needs its own yes. AWS caches compiled grammars for 24 hours per account,
encrypted with AWS-managed keys. AWS's page says nothing about PHI protections for them. Schemas hold
titles, section keys and tenant-authored instructions, not patient data, though a tenant could type PHI
into a template.
**Recommended:** accept. The alternative is tool-only, which loses the guarantee everywhere.

### OD-4 — The read timeout

D-7 is not Claude-only, and the fix reaches every family's client, though not its payload.
**Recommended:** set `read_timeout` to `PROVIDER_TIMEOUT_FLOOR_S` (300) on the one client factory, the
value every other cloud adapter runs at. Say if you want Claude-only, which needs a second client per
credential for no benefit I can see.

### OD-5 — Non-Claude families

The brief says other families keep their payloads, and this plan does. Two consequences need a yes:

- **D-5 fix on `generate` reaches every family.** It reads the response only, so no payload changes, and a non-Claude forced-tool answer stops being empty. **Recommended:** keep this, because it is the same line and leaving other families on `""` would need extra code.
- **D-3, D-4 and D-6 stay broken on non-Claude families.** **Recommended:** a follow-up ticket. It needs its own schema rules per family and a live check.

## Implementation Plan

Written for the approved options.

### File order

1. `apps/text/src/text/core/structured_output.py`:
   - `constrainable_schema(schema, *, max_optional=MAX_OPTIONAL_PARAMETERS)`.
   - Add `BEDROCK_MAX_OPTIONAL_PARAMETERS = 12`, and move in `STRUCTURED_TOOL_NAME` and `STRUCTURED_TOOL_INSTRUCTION`.
   - Update the docstring.
2. `apps/text/src/text/providers/anthropic.py`: import the two moved names. No behaviour change.
3. `apps/text/src/text/providers/bedrock.py`:
   - `_is_claude(model_id)`: one compiled pattern, `(?:^|/)(?:[a-z0-9-]+\.)?anthropic\.`.
   - `_build_converse_params(request, *, streaming)`: Claude gets `maxTokens` only plus `record_dropped_sampling`. Non-Claude keeps today's block untouched.
   - `_apply_output_format` and `_apply_structured_output`: Claude only, mirroring the direct adapter. Non-Claude keeps today's `toolConfig` block.
   - `_extract(content_blocks)`: text, reasoning, and the first `toolUse` input as `json.dumps`, used when no text answer exists.
   - Spans: omit `gen_ai.request.temperature` for Claude on both paths.
   - `_bearer_client`: `read_timeout=PROVIDER_TIMEOUT_FLOOR_S`.
   - Update the class comment so the TASK-970 note stays true.
4. Tests as below.

### Test list (each seen RED first)

New file `apps/text/src/text/tests/unit/test_task1158_bedrock_claude.py`.

| AC | Test |
|---|---|
| AC-1 | Parametrised. Claude: `anthropic.claude-opus-5-5`, `us.`, `eu.`, `apac.`, `global.`, `us-gov.` prefixes, a foundation-model ARN, an inference-profile ARN. Not Claude: `meta.llama3-70b-instruct-v1:0`, `amazon.nova-pro-v1:0`, `mistral.mistral-large-2407-v1:0`, `openai.gpt-oss-120b-1:0`, `test-model`, an application-inference-profile ARN, a provisioned-model ARN, an id with `anthropic` elsewhere in it |
| AC-2 | Built params and captured spans on both paths, the warning once |
| AC-3 | A full golden params dict for a `meta.` id with a schema, compared exactly, on both paths |
| AC-4 | Envelope and bare schema. `json.loads` of the sent string is the converted schema. The whole params dict passes botocore's `ParamValidator` against the pinned `Converse` and `ConverseStream` shapes |
| AC-5 | The 44-union turn shape, 13 optional properties, a free-form object and an untyped property. Tool name matches the `ToolName` pattern read from the service model. Boundary: 16 unions and 12 optionals |
| AC-6 | Over the limit on a stream: no `toolConfig`, one warning |
| AC-7 | Text JSON, `toolUse` only, reasoning first, on Claude and on a `meta.` id |
| AC-8 | `guardrailConfig` present on the `outputConfig` and tool routes |
| AC-9 | A real `_bearer_client` has `read_timeout` 300 and `total_max_attempts` 1 |
| AC-10 | `constrainable_schema` with 13 optionals passes at the default and fails at `max_optional=12`. Existing TASK-1156 suite stays green |
| AC-11 | Live, manual, evidence pasted here |

### Test-impact map

| Test | Impact |
|---|---|
| `test_provider_edge_cases.py:261` (`test_generate_passes_inference_config`) | **Must change.** It pins `temperature` and `topP` on `anthropic.claude-3-sonnet-20240229-v1:0`. Change the model to `meta.llama3-70b-instruct-v1:0`, keeping the assertions, so it keeps pinning the non-Claude payload |
| `test_providers_e1.py:173-225` (payload defaults and `toolConfig`) | No change. They use `test-model`, which is non-Claude, and become part of the AC-3 pin |
| `test_provider_contract.py:190` (`_bedrock_captured_schema`) | No change. Its requests use `caller-model`, which is non-Claude, so `toolConfig` is still sent |
| `test_task799_azure_bedrock_conformance.py:64` | Uses `anthropic.claude-x-v1:0`, so it now takes the Claude branch. No `response_format` there, so expected to pass unless it pins sampling. Must run |
| `test_bedrock_provider.py`, `test_provider_guardrails.py:108`, `test_providers_e1.py:251` | Claude ids, assert on response or guardrail. Line 76 of the first reads `converse` kwargs, so must run |
| `test_task970_reasoning_posture.py:491`, `test_task959_vertex_bedrock_bytes.py:114`, `test_task1001_repetition_penalties.py` | Claude ids. Posture and penalty recording is unchanged. A dropped sampling warning is new but separate. Must run |
| `test_task959_wire_contract.py`, `test_task818_bedrock_executor.py`, `test_bedrock_async_stream.py`, `test_task1150_sdk_retries_off.py`, `test_task818_client_cache.py` | Client construction and stream. The new `read_timeout` must not disturb the retry assertion. Must run |
| `test_task1156_anthropic_structured_output.py`, `test_task1155_anthropic_sampling.py` | Read the moved names. Must run |
| `tests/contracts/reasoning-posture.fixture.json` | Unchanged |
| `apps/harness`, `packages/applications` | No code change. A Bedrock structured answer goes from empty to JSON, which is what both parsers expect from other providers. Read, not run |

### Gates

- Stage ① the new file. Stage ② all `apps/text` unit tests, `text:lint`, `black --check`, `text:typecheck`.
- `providers/pool.py:645` is an existing mypy error. Check it on a clean tree first, so it is not attributed to this work.
- Stage ③ `pnpm text:test`.

### Rollout

`apps/text` image only. No migration, no reseed, no contract change. Merge target is confirmed with the
owner before merging. Never pushed by this session.

## Verification limits

No AWS credential is used in this ticket, so every vendor rule here comes from documents. No refusal
has been reproduced. AC-11 needs a Bedrock API key, against this matrix:

| Check | Models |
|---|---|
| Plain call with `maxTokens` only, both paths | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.1, Opus 4.8, Opus 4.6, Haiku 4.5 |
| D-1 reproduced: `temperature` and `topP` refused, and the exact text | Opus 5.5, Opus 4.8, Haiku 4.5 |
| `outputConfig.textFormat` on both paths, on a bare id and a `us.` and `global.` profile | Opus 5.5, Sonnet 5.5, Haiku 5.5 |
| Real document schema: accepted, and how long first compile takes against the new read timeout | Opus 5.5 |
| Whether `outputConfig` works alongside `guardrailConfig` | Opus 5.5 |
| Live turn schema on the tool path: how often the model calls the tool | Opus 5.5, Sonnet 5.5 |
| `toolChoice: auto` accepted on the models with no card note | Fable 5.1, Opus 5 |
| Whether 16 unions and 12 optionals are enforced as documented | Any |
| Whether a `refusal` reaches `stopReason`, and what it maps to | Opus 5.5 |
| A Claude row on an application inference profile: confirm it is unchanged, and whether it matters | Any |
| Non-Claude regression: one call and one schema call | One `meta.` or `amazon.` model |

Claude 3 Haiku's card lists no structured outputs. The route has no model list, so `outputConfig`
should be refused there. Structured output on that model already returned empty (D-5), so nothing
regresses, but it stays broken.

## Implementation Summary

Claude on Bedrock now sends `maxTokens` and no sampling values, on both paths. A schema that fits goes
through `outputConfig.textFormat`. Otherwise `generate` offers one tool with `auto`, and a stream sends
none, and either way `text.structured_output.unconstrained` is logged. Non-Claude payloads are unchanged.
Every family now gets an offered tool's answer back from `generate`, and a 300 second read timeout.

### Files changed

- `apps/text/src/text/core/structured_output.py` — `max_optional` argument, `BEDROCK_MAX_OPTIONAL_PARAMETERS`, the tool name and instruction moved in
- `apps/text/src/text/providers/bedrock.py` — `_is_claude`, `_apply_claude_output`, `_extract`, `_span_attributes`, the `streaming` argument, `read_timeout`
- `apps/text/src/text/providers/anthropic.py` — imports the two moved names. No behaviour change
- `apps/text/src/text/tests/unit/test_task1158_bedrock_claude.py` — new, 70 tests
- `apps/text/src/text/tests/unit/test_provider_edge_cases.py` — the sampling pin moved to a `meta.` id, as the test-impact map said

No migration, API, SDK, fixture, template or prompt-content change.

### What differs from the plan

| Change | Why |
|---|---|
| An offered tool's answer wins over text around it, rather than only filling in when no text exists | Same rule as the direct adapter's `_extract`. A model may write a sentence before calling the tool |
| The instruction is a second `system` block, not appended to the first | Converse's `system` is a list, and this leaves the caller's block untouched |
| Black also reformatted one `anthropic.py` line | The shorter name now fits on one line |

### Gate evidence (2026-11-05, on top of `e417405d9`)

Commands used the `arcaenv` binaries directly.

Baseline, clean tree, before any change:

```text
src/text/tests/unit: 2793 passed, 4 skipped, 28 warnings in 55.00s
mypy: apps/text/src/text/providers/pool.py:645: error: Returning Any from function declared to return "httpx._client.AsyncClient | httpx2._client.AsyncClient"  [no-any-return]
Found 1 error in 1 file (checked 93 source files)
```

RED, before the change. The 7 passes are behaviour that already held. Most failures here are the
missing `streaming` keyword and `_is_claude`, not the behaviour, so the mutation check below is what
proves these tests catch a regression:

```text
63 failed, 7 passed in 8.70s
```

GREEN, final code:

```text
test_task1158_bedrock_claude.py: 70 passed in 4.34s
src/text/tests/unit: 2863 passed, 4 skipped, 28 warnings in 42.43s
src/text/tests (stage 3): 2879 passed, 4 skipped, 16 deselected, 28 warnings in 39.46s
ruff check apps/text/src/: All checks passed!
black --check (the 5 changed Python files): 5 files would be left unchanged.
mypy --config-file apps/text/pyproject.toml apps/text/src/:
  apps/text/src/text/providers/pool.py:645: error: Returning Any from function declared to return "httpx._client.AsyncClient | httpx2._client.AsyncClient"  [no-any-return]
  Found 1 error in 1 file (checked 93 source files)
```

The mypy error is the one in the baseline. `black --check apps/text/src/` still names 7 files, none
changed here. The new tests number 70, and unit went from 2793 to 2863, so nothing was lost.

**Mutation check.** Each behaviour was broken on purpose and the new file run. All 16 were caught:

```text
sampling sent for Claude           4 failed     tool sent on a stream              2 failed
forced toolChoice                  4 failed     every id is Claude                16 failed
direct-API optional limit          2 failed     no id is Claude                   32 failed
schema sent as object              6 failed     span claims temperature            2 failed
tool answer discarded              4 failed     drop not recorded                  1 failed
tool block always wins             1 failed     unconstrained not recorded         5 failed
no read timeout                    1 failed     envelope kept                      3 failed
instruction replaces system        1 failed     stream call not told it streams    1 failed
```

**An existing flaky test.** `test_task818_resumable_streaming.py::TestDurableWritesAreCoalesced::test_xadd_count_is_far_below_the_delta_count`
failed once in a stage 3 run and once in 5 runs alone. It is not from this ticket: it also failed 1 of
12 runs on the `dev-2.3` checkout without this change, and it does not touch Bedrock.

### Gate evidence after the merge (2026-11-05, `ad1feb310` on `dev-2.3`)

The owner named `dev-2.3` as the target. The merge was clean, from the primary checkout, and none of
that checkout's uncommitted files overlap this ticket.

```text
test_task1158_bedrock_claude.py: 70 passed in 5.52s
src/text/tests/unit: 2863 passed, 4 skipped, 28 warnings in 107.05s
src/text/tests (stage 3): 2879 passed, 4 skipped, 16 deselected, 28 warnings in 106.57s
ruff check apps/text/src/: All checks passed!
black --check (the 5 merged Python files): 5 files would be left unchanged.
mypy: the one baseline error at providers/pool.py:645, checked 93 source files
```

The worktree `friendly-knuth-783eac` and its branch are kept.

### Consumers, read and not run

`apps/harness` and `packages/applications` were not changed and their suites were not run. A Bedrock
structured answer goes from empty to JSON, which their parsers already expect from other providers.

### NOT RUN

| Gate | Reason |
|---|---|
| AC-11 live matrix, under Verification limits | No AWS credential. Every vendor rule comes from documents, and no refusal was reproduced |

### Known limits

- **Not verifiable without AWS:** that Bedrock accepts `outputConfig.textFormat` from every model and alongside a guardrail, that `auto` with this tool is accepted on Fable 5.1 and Opus 5, that 16 and 12 are enforced as written, and that Opus 5.5 really refuses the old payload through Converse.
- An application inference profile or provisioned-model ARN for Claude keeps today's payload, so it fails as it did (OD-1).
- The live turn schema has no enforcement on Bedrock. `auto` does not promise a tool call, and non-strict input is not validated.
- Older Claude models that accept sampling lose it too, because no model list exists. They run at the vendor default (TASK-1155 made the same trade).
- Reasoning OFF cannot be honoured here: nothing renders it. Thinking runs at each model's default and shares `maxTokens` with the note.
- Non-Claude families still send invalid tool names and the envelope, and their streams still carry no tool answer (OD-5 follow-up).
- Claude 3 Haiku's card lists no structured outputs, so a schema there should be refused.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Merged into local `dev-2.3` at `ad1feb310` on the owner's instruction, gates re-run on the merged result. Not pushed |
| 2026-11-05 | Built test-first and committed locally. Status moved to Review |
| 2026-11-05 | Plan approved by the owner in session: OD-1 A, OD-2 A, OD-3 accepted, OD-4 and OD-5 as recommended. Status moved to In Progress |
| 2026-11-05 | Ticket opened and plan written. D-1 to D-4 restated from TASK-1156, D-5 to D-7 found. D-3 to D-5 and D-7 confirmed by probe or service model. No application code changed. TASK-1156 confirmed merged into `dev-2.3` at `65670a268`. Number taken from every local and `origin` branch, every worktree's `docs/implementation`, `docs/archive` and the agent hub. TASK-1157 is held by another session's uncommitted ticket, so this is TASK-1158 |
