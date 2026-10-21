import { StringDecoder } from 'node:string_decoder';
import { isRelayableGuardrailNotice } from '../streaming/text-proxy.guardrail-relay';

/** Beyond this without a frame boundary the carry-over is a malformed frame, not a pending one. */
const MAX_PENDING_CHARS = 1024 * 1024;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A frame's member: TEXT relays `{ type, content, data }`; a value may sit at the top level or under `data`. */
function member(payload: Json | null, key: string): unknown {
  if (!payload) return undefined;
  if (payload[key] !== undefined) return payload[key];
  return isRecord(payload.data) ? payload.data[key] : undefined;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** What a terminal `error` frame said, without its free text (which may echo the prompt). */
export interface AgentTextStreamFailure {
  /** TEXT's fixed error code when it sent one (`CONTENT_BLOCKED…`, `RATE_LIMITED`, …). */
  code: string | null;
  /** A guardrail block: a `CONTENT_BLOCKED…` code, or a `guardrail.blocked` notice on the stream. */
  guardrailBlocked: boolean;
}

/**
 * TASK-1086 — the SIDE-COPY reader of an `apps/text` `/generate` SSE stream.
 *
 * Two consumers: an agent RUN, which re-emits every `chunk` piece as an `output.text.delta` the moment
 * it arrives (token frames, not one frame at the end), and the run ledger, which records the text,
 * the guardrail notices and the outcome of a streamed invocation. It never touches the bytes a
 * client receives — the relay writes the chunk first and hands the same buffer here.
 *
 * Only complete blank-line-delimited frames are parsed (`\r\n` normalised, as `LlmStreamUsageCollector`
 * does). A notice is kept only when it passes the frozen run-protocol notice schema
 * ({@link isRelayableGuardrailNotice}) — PHI-free by construction, so it may be persisted and shown.
 * The `error` frame's free text is never kept.
 */
export class AgentTextStreamReader {
  text = '';
  readonly notices: Json[] = [];
  failure: AgentTextStreamFailure | null = null;
  usage: { promptTokens: number | null; completionTokens: number | null } | null = null;
  private pending = '';
  private readonly decoder = new StringDecoder('utf8');
  private readonly noticeIds = new Set<string>();

  /** Feed one chunk of the stream; answers the text pieces that completed in it, in order. */
  observe(chunk: Buffer | string): string[] {
    this.pending += (typeof chunk === 'string' ? chunk : this.decoder.write(chunk)).replace(/\r\n/g, '\n');
    const pieces: string[] = [];
    let boundary = this.pending.indexOf('\n\n');
    while (boundary !== -1) {
      const raw = this.pending.slice(0, boundary);
      this.pending = this.pending.slice(boundary + 2);
      const piece = this.frame(raw);
      if (piece !== null) pieces.push(piece);
      boundary = this.pending.indexOf('\n\n');
    }
    if (this.pending.length > MAX_PENDING_CHARS) this.pending = '';
    return pieces;
  }

  /** The stream ended: parse a final frame that arrived without its blank line. */
  finish(): string[] {
    const rest = (this.pending + this.decoder.end()).trim();
    this.pending = '';
    if (!rest) return [];
    const piece = this.frame(rest);
    return piece === null ? [] : [piece];
  }

  private frame(raw: string): string | null {
    let event = 'message';
    const data: string[] = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) return null;
    let payload: Json | null = null;
    try {
      const parsed: unknown = JSON.parse(data.join('\n'));
      payload = isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
    switch (event) {
      case 'chunk': {
        const content = member(payload, 'content');
        if (typeof content !== 'string' || content.length === 0) return null;
        this.text += content;
        return content;
      }
      case 'guardrail.notice':
        this.keepNotice(payload && payload.type === 'guardrail.notice' && isRecord(payload.data) ? payload.data : payload);
        return null;
      case 'usage':
        this.usage = {
          promptTokens: numberOrNull(member(payload, 'prompt_tokens') ?? member(payload, 'promptTokens')),
          completionTokens: numberOrNull(member(payload, 'completion_tokens') ?? member(payload, 'completionTokens')),
        };
        return null;
      case 'done':
        this.keepNotices(member(payload, 'guardrail_notices'));
        return null;
      case 'error': {
        this.keepNotices(member(payload, 'guardrail_notices'));
        const code = member(payload, 'code') ?? member(payload, 'error_code');
        const codeText = typeof code === 'string' && code.length > 0 ? code : null;
        const blockedNotice = this.notices.some((notice) => notice.type === 'guardrail.blocked');
        this.failure = { code: codeText, guardrailBlocked: (codeText?.startsWith('CONTENT_BLOCKED') ?? false) || blockedNotice };
        return null;
      }
      default:
        return null;
    }
  }

  private keepNotices(value: unknown): void {
    if (Array.isArray(value)) for (const notice of value) this.keepNotice(notice);
  }

  private keepNotice(value: unknown): void {
    if (!isRecord(value) || !isRelayableGuardrailNotice(value)) return;
    const id = String(value.noticeId);
    if (this.noticeIds.has(id)) return;
    this.noticeIds.add(id);
    this.notices.push(value);
  }
}
