# TASK-1159 — Structured output on non-Claude Bedrock families

| Field | Value |
|---|---|
| Status | In Progress (plan approved by the owner, building test-first) |
| Type | bugfix |
| Tier | Standard under the recommended options. Major under OD-1 B |
| Risk flags | Clinical: structured output feeds note generation. Compliance: OD-4 |
| Source | TASK-1158 OD-5 follow-up |
| Branch | Target `dev-2.3`, built on `agent/sharp-golick-9cf26d` from `ad1feb310`, which contains TASK-1158 |

## Requirement Analysis

TASK-1158 fixed Claude on Bedrock and left every other family's request as it was. A non-Claude
`json_schema` request still sends the schema `title` as the tool name, the OpenAI envelope as the tool
schema and a forced tool, and a forced-tool stream carries no answer.

Reading all of AWS's model cards changed the shape of this ticket. It is not only those three defects:
**most non-Claude families cannot take a tool on `bedrock-runtime` at all, and the families that can
mostly cannot be forced to use it.** So the fix is a route per family, not a repaired tool.

Nothing here has been run against real AWS (see Verification limits).

### Acceptance criteria

Given / When / Then, one test each.

- **AC-1** Given a model id, when the adapter reads it, then a bare id, a geo or global profile id and an ARN in a listed namespace take that namespace's route, `deepseek.v3.2` included, and any other id takes the default route.
- **AC-2** Given a text-format family and a schema within the limits, when either path builds its call, then it carries `outputConfig.textFormat` with the bare converted schema as a JSON string, and no `toolConfig`. Non-GPT calls carry no `additionalModelRequestFields`.
- **AC-3** Given a GPT id (`openai.gpt-`, not `gpt-oss`), when `generate` builds a call for a schema with every field required, then it also carries `additionalModelRequestFields: {"text": {"format": {"strict": true}}}`.
- **AC-4** Given a GPT id and a schema with an optional field, when `generate` builds its call, then it carries no constraint and one `text.structured_output.unconstrained` WARNING.
- **AC-5** Given a GPT id on `generate_stream`, when the call is built, then it carries no constraint and the same warning.
- **AC-6** Given a text-format family and a schema over a limit or not convertible, when either path builds its call, then it carries no `outputConfig` and no `toolConfig`, and the same warning. Exactly 16 unions and 12 optionals stay on `outputConfig`.
- **AC-7** Given a Nova id, when `generate` or `generate_stream` builds its call, then it carries one tool named `structured_output`, `toolChoice: {"tool": {"name": "structured_output"}}`, and an input schema whose root holds only `type`, `properties` and `required`.
- **AC-8** Given a Nova schema whose root needs another keyword (`$defs`, `definitions`, `$ref`, `anyOf`), when the call is built, then it carries no tool and the same warning.
- **AC-9** Given a Nova stream with `toolUse` deltas, when it is read, then their joined input arrives as `chunk` content and sets the time to first token.
- **AC-10** Given a Meta id, an opaque ARN or an unlisted id, when `generate` builds its call, then it carries one tool named `structured_output`, the bare schema, `toolChoice: {"auto": {}}` and the instruction in `system`, and `generate_stream` carries no tool. Both record the warning.
- **AC-11** Given any id and a seeded title or the OpenAI envelope, when a tool is built, then its name matches `ToolName` and its schema has `type: object`.
- **AC-12** Given a non-Claude id, when either path builds its call, then `inferenceConfig` still carries `temperature`, `maxTokens` and `topP`, and a connection's `guardrailConfig` is still sent on every route.
- **AC-13** Given a Claude id, when either path builds its call, then the call is identical to TASK-1158's.
- **AC-14** Given a real Bedrock key, when the matrix under Verification limits is run, then no request is refused except those it lists as expected.

### Out of scope

- Any change to document templates, prompts, agent content or schema producers. Templates are frozen.
- Sampling, reasoning and effort on any family. No card outside Claude states a sampling restriction.
- A model-row capability, or any gateway, console or wire field, under the recommended options.
- Claude, except where an opaque Claude id takes the default route (OD-5).

### Assumptions

- `/generate` callers read `content` as a JSON string, as TASK-1156 and TASK-1158 assumed.
- The schema subset and the 16 and 12 limits in AWS's structured-output guide apply to every family. The guide states them with no family qualifier, and no card contradicts them.

## Current State Evaluation

### Defects in `apps/text/src/text/providers/bedrock.py` (line numbers at `ad1feb310`)

| # | Defect | Where | Fails on | How confirmed |
|---|---|---|---|---|
| D-1 | Schema `title` is the tool name. `Consultation Note — New / Referral Visit` breaks `[a-zA-Z0-9_-]+`, 64 characters at most | `_build_converse_params`, the `elif` block | Every non-Claude family, for such a title | Pinned `ToolName`, TASK-1158 probe. Refusal not reproduced |
| D-2 | The `{name, strict, schema}` envelope is sent as the tool schema, with no `type: object` | Same | Every non-Claude family | TASK-1158 probe. Refusal not reproduced |
| D-3 | A stream reads text deltas only, so a tool answer is lost | `generate_stream` | Any family that streams a tool | Code read |
| D-4 | **New.** Forced `toolChoice.tool` is documented only for "Anthropic Claude 3 and Amazon Nova models" | Same `elif` block | Every other family | `ToolChoice` API reference. Not reproduced |
| D-5 | **New.** A tool is sent to models that have none on `bedrock-runtime`. Most text-format families list client tools on `bedrock-mantle` only | Same | See the matrix | Model cards. Not reproduced |
| D-6 | **New.** `ConverseStream` with `toolConfig` fails on five Llama cards and Writer X4 and X5: `This model doesn't support tool use in streaming mode.` | Same, `streaming` is ignored | Those cards | Model cards. Not reproduced |
| D-7 | **New.** Nova allows only `type`, `properties` and `required` at the schema root, so `title` and `additionalProperties` are outside the rule | Same | Nova | Nova tool-definition guide. Not reproduced |

No seeded `AiModel` serves a non-Claude Bedrock model, so any such row is tenant-declared. Whether one
exists could not be checked: the `postgres` MCP server did not connect in this session.

### What AWS says per family

Read 2026-11-05: all 138 cards linked from `model-cards`, parsed by script for the `bedrock-runtime`
feature table, then the notes read by hand. "Silent" means the card lists it on neither side. All
families below list Converse unless noted.

| Namespace | Structured outputs on `bedrock-runtime` | Client tools on `bedrock-runtime` |
|---|---|---|
| `amazon` (Nova) | **No**, all four text cards | Yes on 3, silent on Pro. Forced `tool` documented |
| `meta` | **No** on 10, silent on Llama 3 8B and 70B | Yes on 5, no on 3.2 1B and 3B, silent on the rest. Five cards refuse a tool on a stream |
| `cohere` | Silent | Yes |
| `ai21` | No on Jamba Large | Yes on Large |
| `writer` | Yes on Vision 7B, silent on X4 and X5 | Yes on X4 and X5, which refuse it on a stream |
| `mistral` | Yes on 8 current models. **No** on 7B, Small, Mixtral, Pixtral. Silent on Large 2402 | Only Large 2402, Small, Pixtral |
| `deepseek` | Yes on V3.1, V3.2. Silent on R1 | Only V3.1 |
| `qwen` | Yes on 6. **No** on VL 235B | 2 of 7 |
| `google` | Yes on Gemma 3 12B and 27B. Silent on 4B. Gemma 4 is not on this endpoint | Silent |
| `minimax`, `nvidia` | Yes on all | Silent |
| `moonshot`, `moonshotai` | Yes on all | Only Kimi K3 |
| `zai` | Yes on all | Only GLM 5.3 |
| `xai` | Yes on Grok 4.7. **No** on 4.6. 4.3 is not on this endpoint | Only 4.7 |
| `openai` GPT | Yes, JSON Schema. GPT 5.4 and 5.5 are Responses only, with no Converse | Silent |
| `openai` gpt-oss | Yes on 20B and both safeguard models. Silent on 120B | Silent |

### The GPT cards

| Rule | Source |
|---|---|
| Converse needs `additionalModelRequestFields.text.format.strict: true` beside `outputConfig`. It is "must" on the card | GPT 5.6, 6, 6.1 cards |
| "Put all fields in `required`", object schema, `additionalProperties: false` | Same |
| **Only GPT-6.1 Sol names `ConverseStream`.** GPT-6 Sol, Luna, Astra, 6.1 Terra and 5.6 Sol and Terra say non-streaming | Those cards |
| Ids are geo or global profiles, for example `global.openai.gpt-6.1-sol` | Same |
| `gpt-oss` on Converse takes `outputConfig` with no strict field, and often wraps the JSON in a Markdown fence | `aws-samples/sample-per-model-bedrock#634`, a community report, not a vendor statement |

The cards do not say what error a missing strict field gives, or whether another family refuses it.

### What `core/structured_output.py` gives this ticket

| Piece | Reuse |
|---|---|
| `bare_schema` | As it is. Closes D-2 |
| `constrainable_schema` | As it is, with `max_optional=12`. The guide's rules for every family match what `transform_schema` produces: closed objects, no numeric or length keywords. GPT passes `max_optional=0`, which is the card's "all fields in `required`" with no new code |
| `BEDROCK_MAX_OPTIONAL_PARAMETERS`, `MAX_UNION_PARAMETERS` | As they are |
| `STRUCTURED_TOOL_NAME`, `STRUCTURED_TOOL_INSTRUCTION` | As they are. Closes D-1 |
| `record_unconstrained` | As it is |
| Docstring | Now says Claude only, and needs to say every Bedrock family |

Probe at `ad1feb310`: 11 nullable sections pass at both limits, 17 fail on unions, and one optional
field passes at 12 and fails at 0. So template schemas within the union limit reach GPT unchanged.

`BedrockProvider._extract` already returns an offered tool's input on every family (TASK-1158).

### Other findings, not fixed here

| Finding | Where |
|---|---|
| `maxTokens` defaults to 16,384, and DeepSeek V3.2, Qwen3 32B and MiniMax M2.5 cards state 8K output. A default call may be refused | `defaults` and those cards |
| Nova recommends temperature 0 for tool calls. Untouched, because sampling is out of scope | Nova tool-definition guide |
| GPT cards say to check for refusals and incomplete responses before parsing. `stopReason` handling is unchanged | TASK-1158 already notes `refusal` degrades to `other` |

## Owner Decisions

All five approved as recommended by the owner in session, 2026-11-05: OD-1 A, OD-2 A, OD-3 as recommended, OD-4 confirmed for every family, OD-5 as recommended.

### OD-1 — Which route a request takes

Answers "should these families use `outputConfig.textFormat` or stay on a tool": neither for all of
them. Most have no tool on this endpoint, and Nova and Llama have no text format.

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** Route by id namespace, extending TASK-1158 OD-1 A | One set of text-format namespaces in the adapter: `openai`, `mistral`, `deepseek`, `qwen`, `google`, `minimax`, `moonshot`, `moonshotai`, `nvidia`, `zai`, `xai`. `amazon` gets a forced tool. Everything else gets an `auto` tool. No model names | Support varies inside a namespace, so older models are routed wrongly: Mistral 7B, Small, Mixtral, Pixtral and Large 2402, Qwen VL, Grok 4.6, DeepSeek R1, Gemma 3 4B. They should be refused with an error. Today those calls are refused or come back empty, so nothing that works breaks |
| B Declare the route on the model row | New `_metadata.capabilities` key, gateway stamp, wire field, console field. Exact for every model and for opaque ARNs | Major. Every row needs a value, and an undeclared row still needs A as its default |
| C Try text format, fall back to a tool when refused | No table | Up to about 90 seconds before a schema refusal, the refusal wording is undocumented, and it doubles failed calls |

Under A, B stays available if a tenant needs one of the older models.

### OD-2 — A schema a text-format family cannot be held to

The seeded live turn schema has 40 to 44 unions, so it never fits. Claude falls back to a tool here, but
most of these families have no tool on this endpoint.

| Option | Change | Cost |
|---|---|---|
| **A (recommended)** No constraint, one `text.structured_output.unconstrained` WARNING | Same as a Claude stream in TASK-1158. The call runs | The answer has no enforced shape, so a parser downstream may fail. Live turns on these families are effectively unsupported |
| B An `auto` tool, as on Claude | Works on the few with tools | A refused call on most of them |
| C Refuse with `InputValidationError` | The failure is immediate and named | Contradicts `record_unconstrained`, which promises the call still runs. Also blocks an answer the caller might have used |

### OD-3 — GPT

**Recommended:**

- Send the strict field on `openai.gpt-` ids only, not `gpt-oss`, whose only evidence shows it working without.
- Hold GPT to `max_optional=0`, because strict requires every field in `required`.
- Send no constraint on a GPT stream, because six of the cards read say non-streaming. GPT-6.1 Sol loses a constraint it supports, because the alternative needs a model name.

### OD-4 — PHI in cached grammars

TASK-1158 OD-3 accepted AWS's 24-hour grammar cache for Claude. AWS's guide states the cache with no
family qualifier. **Recommended:** confirm the acceptance covers every family. The alternative is that
these families have no route at all.

### OD-5 — Opaque and unlisted ids

Today an application inference profile or provisioned-model ARN gets a forced tool. **Recommended:** it
takes the default route, an `auto` tool, because `auto` is the one choice every tool-capable family
takes. A Claude row on an opaque ARN gets a working tool as a result, though it still sends sampling.
This reverses TASK-1158's "keeps the payload it always had" for the tool only.

## Implementation Plan

Written for the recommended options.

### File order

1. `apps/text/src/text/core/structured_output.py`: docstring only.
2. `apps/text/src/text/providers/bedrock.py`:
   - `_TEXT_FORMAT_NAMESPACE`, `_NOVA_NAMESPACE`, `_GPT_NAMESPACE`: patterns in the shape of `_CLAUDE_NAMESPACE`, wire facts with no model names. `_GPT_NAMESPACE` excludes `gpt-oss`.
   - Replace the `elif` block with `_apply_output(params, request, streaming=...)`, dispatching on the three routes. `_apply_claude_output` stays, and shares a new `_text_format(constrained)` and `_structured_tool(schema, tool_choice)` with them.
   - Text-format route: AC-2 to AC-6. Nova route: AC-7, AC-8. Default route: AC-10.
   - `generate_stream`: when `toolConfig` is in `params`, read `delta["toolUse"]["input"]` as a `chunk`, and count it for time to first token.
3. Tests as below.

### Test list (each seen RED first)

New file `apps/text/src/text/tests/unit/test_task1159_bedrock_families.py`. Whole calls pass botocore's
`ParamValidator` against the pinned `Converse` and `ConverseStream` shapes.

| AC | Test |
|---|---|
| AC-1 | Parametrised over one id per namespace, `us.` and `global.` prefixes, ARNs, `deepseek.v3.2`, `moonshotai.kimi-k3`, `test-model`, an application profile ARN, `cohere.command-r-v1:0` |
| AC-2 | Envelope and bare schema on both paths. `json.loads` of the sent string is the converted schema |
| AC-3 to AC-5 | `global.openai.gpt-6.1-sol`, and `openai.gpt-oss-120b-1:0` proving no strict field and a kept stream constraint |
| AC-6 | The 44-union turn shape, 13 optionals, a free-form object. Boundary at 16 and 12 |
| AC-7, AC-8 | Root keys compared exactly, nested keys left alone, `$defs` refused |
| AC-9 | A stream of `contentBlockStart`, two `toolUse` deltas, `contentBlockStop`, `messageStop`, `metadata`. Interleaved text and reasoning stay as they were |
| AC-10 | Meta, opaque ARN, `cohere.`, both paths |
| AC-11 | Seeded title and envelope on the Nova and default routes, name checked against the `ToolName` pattern read from the service model |
| AC-12 | `guardrailConfig` on each route, sampling on each route |
| AC-13 | Existing `test_task1158_bedrock_claude.py` Claude classes unchanged |
| AC-14 | Live, manual, evidence pasted here |

### Test-impact map

| Test | Impact |
|---|---|
| `test_providers_e1.py:194` (`TestBedrockResponseFormat`), asserted at `:224` | **Must change.** `test-model` takes the default route, so the tool name is `structured_output`, not `ClinicalNote`. `inputSchema.json == schema` still holds |
| `test_task1158_bedrock_claude.py::TestOtherFamiliesKeepTheirPayload::test_the_whole_call_is_unchanged` | **Must change.** It pins the forced tool on a `meta.` id. Becomes the AC-10 golden call on `generate` and a no-tool call on a stream. Class renamed, since the payload is no longer kept |
| Same class, `test_an_opaque_arn_keeps_todays_payload`, span and warning tests | No change. They are about sampling and stay true |
| `test_task1158_bedrock_claude.py::TestReadingTheAnswer` | Must run. It uses a `meta.` id and a tool response, which stays valid on `generate` |
| `test_provider_contract.py:188` (`_bedrock_captured_schema`) | Expected no change: `caller-model` takes the default route and the bare schema stays at the same path. Must run, because an enveloped schema there would now be unwrapped |
| `test_provider_edge_cases.py`, `test_task799_azure_bedrock_conformance.py`, `test_bedrock_provider.py`, `test_provider_guardrails.py`, `test_task970_reasoning_posture.py`, `test_task1001_repetition_penalties.py`, `test_bedrock_async_stream.py`, `test_task818_bedrock_executor.py` | Must run. The stream change touches the delta loop |
| `tests/contracts/reasoning-posture.fixture.json` | Unchanged |
| `apps/harness`, `packages/applications` | No code change. Read, not run |

### Gates

- Stage ① the new file. Stage ② all `apps/text` unit tests, `ruff`, `black --check`, `mypy`. Stage ③ `pnpm text:test`.
- Existing, not from this ticket: `providers/pool.py:645` in mypy, and `test_task818_resumable_streaming.py::TestDurableWritesAreCoalesced::test_xadd_count_is_far_below_the_delta_count`. The flaky test failed in this ticket's baseline run: 1 failed, 2482 passed, 4 skipped with `-x`.
- A mutation check as in TASK-1158, one per route rule.

### Rollout

`apps/text` image only. No migration, no reseed, no contract change. Merge target is confirmed with the
owner before merging. Never pushed by this session.

## Verification limits

No AWS credential is used in this ticket, so every vendor rule comes from documents and no refusal has
been reproduced. AC-14 needs a Bedrock API key, against this matrix:

| Check | Models |
|---|---|
| `outputConfig.textFormat` accepted on `generate` and a stream, and the answer is JSON | Mistral Large 3, DeepSeek V3.2, Qwen3 32B, Gemma 3 27B, MiniMax M2.5, Kimi K3, Nemotron Super, GLM 5, Grok 4.7, gpt-oss-120b |
| The cards list "structured outputs" but never name the API. Does Converse's `outputConfig` serve them, or only `response_format`? | Same. **If this fails, OD-1 needs revisiting** |
| The strict field accepted, and what a call without it returns | GPT-6.1 Sol, GPT-5.6 Terra |
| Whether a GPT stream with a constraint is refused on non-streaming cards, and accepted on Sol | GPT-6 Sol, GPT-6.1 Sol |
| Whether gpt-oss accepts or refuses the strict field, and how often it fences its JSON | gpt-oss-120b |
| Forced tool, stripped root, tool deltas on a stream | Nova 2 Lite, Nova Pro |
| `auto` tool and how often it is called | Llama 4 Maverick, Command R+ |
| Tool on a stream refused as the card says | Llama 3.3 70B, to confirm the rule, by hand |
| What a wrongly routed model returns, and that it fails with a named error | Mistral 7B, Qwen VL, Grok 4.6 |
| Real document schema: first compile time on a non-Claude family | Mistral Large 3 |
| `outputConfig` alongside `guardrailConfig` | Mistral Large 3, GPT-6.1 Sol |
| 16 unions and 12 optionals enforced on non-Claude families | One text-format family |
| Default `maxTokens` of 16,384 on an 8K card | DeepSeek V3.2 |

## Implementation Summary

Not started. Awaiting approval.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Plan approved by the owner in session: "Approve all five", so OD-1 to OD-5 as recommended. Status moved to In Progress |
| 2026-11-05 | Ticket opened and plan written. D-1 to D-3 carried from TASK-1158 OD-5, D-4 to D-7 found in AWS's cards and API reference. Number checked against `docs/implementation`, `docs/archive`, every local branch, all 16 worktrees including uncommitted files, the agent hub and session notes. TASK-1158 confirmed merged into `dev-2.3` at `ad1feb310`. No application code changed |
