import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AgentFindingResponse } from './agent.response';

/** What the bench resolved to run on, and how it got there. */
export class AgentTestTargetResponse {
  @ApiProperty({ description: 'The provider as apps/text registers it (`azure` → `azure-openai`).' }) provider!: string;
  @ApiProperty({ description: 'The provider-native model id that goes on the wire (`AiModel.sourceUri`).' }) model!: string;
  @ApiProperty({
    enum: ['platform', 'tenant'],
    description:
      'DERIVED, never stamped: `platform` when the credential that would serve this call comes from the SYSTEM tier, `tenant` when it is the caller’s own. This is the tier the run is billed against.',
  })
  fundingTier!: 'platform' | 'tenant';
  @ApiProperty({
    enum: ['row', 'override'],
    description: '`row` — the agent’s own bound model. `override` — a `{provider, model}` pair the caller supplied on this request.',
  })
  source!: 'row' | 'override';
}

/**
 * TASK-947 (OD-5, OD-11) — ONE fragment the composition left out, and why.
 *
 * `condition_false` is the ordinary case: the encounter simply is not a revisit.
 * `condition_error` is the guard case — the condition read a field this call does not carry, so
 * the fragment was EXCLUDED rather than the call failing. `detail` is the evaluator's own
 * message, which is what tells an author to write `has(context.field) && …`.
 */
export class AgentTestCompositionExclusionResponse {
  @ApiProperty({ description: 'The fragment key, as authored in `instruction.fragments[].key`.' }) key!: string;
  @ApiProperty({
    enum: ['condition_false', 'condition_error'],
    description: '`condition_false` — the condition evaluated to false. `condition_error` — it could not be evaluated, so the fragment was dropped.',
  })
  reason!: 'condition_false' | 'condition_error';
  @ApiPropertyOptional({ description: 'The evaluator’s message, for `condition_error` only. Diagnostic; never part of the prompt.' })
  detail?: string;
}

/**
 * TASK-947 (OD-11) — which prompt fragments this assembly ran, for a COMPOSITE instruction.
 *
 * KEYS AND REASONS ONLY. A fragment body and a `when` string are authored clinical text: a
 * SELECTED fragment's body is already visible in `assembledSystemPrompt`, and an EXCLUDED one has
 * no business putting its text — or the condition that dropped it — into a response that also
 * travels into telemetry.
 */
export class AgentTestCompositionResponse {
  @ApiProperty({ type: [String], description: 'The fragment keys that were rendered, in authored order.' }) selected!: string[];
  @ApiProperty({ type: [AgentTestCompositionExclusionResponse], description: 'The fragments that were not rendered, and why.' })
  excluded!: AgentTestCompositionExclusionResponse[];
}

/**
 * TASK-890 §3.8 — the answer to `POST /admin/agents/{id}/test`.
 *
 * ONE shape for both modes, discriminated by `mode`. A dry run carries everything except
 * `taskId` / `streamUrl`, because those only exist once something is actually generating: the
 * whole value of a dry run is that it answers "what would you have sent, and where?" without
 * spending a token.
 *
 * `findings` is the SAME `AgentFinding[]` the console already renders on validate and publish —
 * the bench compiles the draft through the identical `collectFindings` path, so a WARNING seen
 * here is the warning publish will report. A BLOCKING finding never reaches this response: it is
 * a 400 carrying the same list.
 */
/**
 * TASK-1114 OD-9 — the task-shaped result of a NON-TEXT draft test (frozen W1 shape), one of:
 *  - `{ kind: 'ner', entities, vitals, assertionComputed, rejectedEntities?, metrics }`
 *  - `{ kind: 'tts', mediaId, url, expiresAt, format, sampleRate, durationMs, metrics }`
 *  - `{ kind: 'stt', jobId }` — the client polls the job, then reads its admin detail.
 */
export class AgentTestTaskResultResponse {
  @ApiProperty({ enum: ['ner', 'tts', 'stt'] }) kind!: 'ner' | 'tts' | 'stt';
  @ApiPropertyOptional({ type: [Object], description: 'NER — the extracted entities, in the agent’s output vocabulary.' })
  entities?: unknown[];
  @ApiPropertyOptional({ type: [Object], nullable: true, description: 'NER — extracted vitals `{ name, value, unit? }`.' })
  vitals?: Array<{ name: string; value: number; unit?: string }> | null;

  @ApiPropertyOptional({ description: 'NER — whether the assertion pass ran. `false` means no entity carries `assertion`.' })
  assertionComputed?: boolean;

  @ApiPropertyOptional({ type: [Object], description: "NER — spans the model row's label validators removed from `entities`." })
  rejectedEntities?: unknown[];
  @ApiPropertyOptional({ type: Object, description: 'NER — run metrics; TTS — the synthesis telemetry.' })
  metrics?: Record<string, unknown>;
  @ApiPropertyOptional({ description: 'TTS — the stored synthesis' }) mediaId?: string;
  @ApiPropertyOptional({ description: 'TTS — a short-lived signed GET URL' }) url?: string;
  @ApiPropertyOptional() expiresAt?: string;
  @ApiPropertyOptional() format?: string;
  @ApiPropertyOptional({ type: Number, nullable: true }) sampleRate?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) durationMs?: number | null;
  @ApiPropertyOptional({ description: 'STT — the transcription job to poll' }) jobId?: string;
}

export class AgentTestAckResponse {
  @ApiProperty({
    enum: ['dry-run', 'stream', 'run'],
    description: '`run` (TASK-1114) — a non-text draft test that ran; its answer is `result`.',
  })
  mode!: 'dry-run' | 'stream' | 'run';
  @ApiProperty({ type: [AgentFindingResponse], description: 'Non-blocking findings from compiling the draft in memory.' })
  findings!: AgentFindingResponse[];
  @ApiPropertyOptional({
    nullable: true,
    description:
      'The rendered system prompt, or null when the agent has none. For a COMPOSITE instruction this is the SELECTED fragments rendered and joined — the bytes that would go to TEXT — not the static projection.',
  })
  assembledSystemPrompt!: string | null;
  @ApiPropertyOptional({
    type: AgentTestCompositionResponse,
    description:
      'COMPOSITE instructions only — which prompt fragments ran and which were excluded. Absent for a single template or an inline prompt.',
  })
  composition?: AgentTestCompositionResponse;
  @ApiProperty({ description: 'The rendered user prompt — exactly the bytes that would go to TEXT.' }) assembledUserPrompt!: string;
  @ApiProperty({ type: AgentTestTargetResponse }) resolved!: AgentTestTargetResponse;
  @ApiPropertyOptional({ description: 'Stream mode only — the TEXT generation id, and the handle `POST :id/test/finalize` takes.' })
  taskId?: string;
  @ApiPropertyOptional({ description: 'Stream mode only — the GATEWAY-relative SSE path (never a service-relative one).' })
  streamUrl?: string;
  @ApiPropertyOptional({ type: AgentTestTaskResultResponse, description: 'TASK-1114 — `run` mode only: the non-text task’s result.' })
  result?: AgentTestTaskResultResponse;
}
