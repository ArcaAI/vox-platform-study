import { HttpException } from '@nestjs/common';
import { GUARDRAIL_BLOCKED_PROBLEM_TYPE, isRelayableGuardrailNotice, relayableGuardrailNotices } from '../streaming/text-proxy.guardrail-relay';

/**
 * TASK-1086 — a guardrail BLOCK seen on a streamed generation (`apps/text` ended the stream with an
 * `error` frame after a `guardrail.blocked` notice, or with a `CONTENT_BLOCKED…` code). Thrown by the
 * run executor so the run fails as `GUARDRAIL_BLOCKED` and `run.failed` carries the notices.
 * Carries no free text: the code is TEXT's fixed identifier and the notices are PHI-free.
 */
export class AgentRunGuardrailBlockedError extends Error {
  constructor(
    readonly blockCode: string | null,
    readonly notices: Record<string, unknown>[],
  ) {
    super('A guardrail blocked the generation.');
    this.name = 'AgentRunGuardrailBlockedError';
  }
}

/** TASK-1086 — a streamed generation that ended with a non-guardrail `error` frame. */
export class AgentRunStreamFailedError extends Error {
  constructor(readonly upstreamCode: string | null) {
    super('The generation stream ended with an error.');
    this.name = 'AgentRunStreamFailedError';
  }
}

export interface AgentRunGuardrailBlock {
  /** The block's own fixed code (`CONTENT_BLOCKED_NOT_MEDICAL`, …), `null` when none was sent. */
  code: string | null;
  /** The block's validated, PHI-free notices. */
  notices: Record<string, unknown>[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function blockOfBody(status: number, body: Record<string, unknown>): AgentRunGuardrailBlock | null {
  const code = stringOf(body.code) ?? stringOf(body.error_code);
  const notice = isRelayableGuardrailNotice(body.guardrailNotice) ? [body.guardrailNotice as Record<string, unknown>] : [];
  const notices = [...notice, ...relayableGuardrailNotices(body.guardrailNotices ?? body.guardrail_notices)];
  const isBlock =
    (code !== null && code.startsWith('CONTENT_BLOCKED')) ||
    body.type === GUARDRAIL_BLOCKED_PROBLEM_TYPE ||
    (status === 422 && notices.some((entry) => entry.type === 'guardrail.blocked'));
  if (!isBlock) return null;
  const seen = new Set<string>();
  return { code, notices: notices.filter((entry) => (seen.has(String(entry.noticeId)) ? false : (seen.add(String(entry.noticeId)), true))) };
}

/**
 * The guardrail block behind `error`, or `null` when it is not one. Three shapes reach an agent run:
 *  - {@link AgentRunGuardrailBlockedError} — the stream reader saw the block;
 *  - an `HttpException` — the gateway's own context judge (422 `CONTENT_BLOCKED_NOT_MEDICAL`), or a
 *    relayed problem body (`type` `urn:hope:problem:guardrail-blocked`);
 *  - an axios error carrying TEXT's 422 problem body (the run executor calls TEXT directly).
 */
export function agentRunGuardrailBlock(error: unknown): AgentRunGuardrailBlock | null {
  if (error instanceof AgentRunGuardrailBlockedError) return { code: error.blockCode, notices: error.notices };
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return isRecord(response) ? blockOfBody(error.getStatus(), response) : null;
  }
  const response = isRecord(error) || error instanceof Error ? (error as { response?: unknown }).response : undefined;
  if (isRecord(response) && typeof response.status === 'number' && isRecord(response.data)) return blockOfBody(response.status, response.data);
  return null;
}
