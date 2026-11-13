/**
 * TASK-1181 (README §5.2, OD-1/OD-2/OD-3) — the gateway half of the note output-language guard.
 *
 * The guard itself runs in `apps/text`, on any `/api/v1/generate` call whose body carries
 * `output_language: {tag, enforce: true}`: it counts Indic-script characters in the output, runs ONE
 * translate-only repair above the platform threshold, and answers `stats.output_language.status`.
 * The gateway's part is the two ends of that wire:
 *  - SEND the field on every NOTE-writing generation (a live note turn, a pre-summary, a final note),
 *    and never on anything else (fact ledger, entity chips, grammar / findings passes, the agent
 *    playground). The tag is the resolved platform output language
 *    (`consultation.summary.outputLanguage`, TASK-1001), sent whether or not a tenant policy fragment
 *    owns the prompt's own language statement.
 *  - READ the answer. `unresolved` means the note is still mixed-language: it is PERSISTED as
 *    generated and its item is marked `guardrailStatus = WARNED` — never dropped, never blocking the
 *    clinician (OD-3), and never downgrading a stronger marker already on the item.
 */
import { GuardrailItemStatus, type ContextItemRepository } from '@arcaai/domains';
import { itemStatusRank } from '../../guardrail-notice/guardrail-wire';

/** The statuses `apps/text` answers in `stats.output_language.status` (frozen contract, §5.2). */
export const OUTPUT_LANGUAGE_GUARD_STATUSES = ['clean', 'repaired', 'unresolved', 'skipped'] as const;
export type OutputLanguageGuardStatus = (typeof OUTPUT_LANGUAGE_GUARD_STATUSES)[number];

/** The `/api/v1/generate` body field (frozen contract, §5.2). */
export interface OutputLanguageRequestField {
  tag: string;
  enforce: boolean;
}

/** The `output_language` body field for a NOTE-writing generation in `tag`. */
export function noteOutputLanguageField(tag: string): OutputLanguageRequestField {
  return { tag, enforce: true };
}

function isOutputLanguageGuardStatus(value: unknown): value is OutputLanguageGuardStatus {
  return typeof value === 'string' && (OUTPUT_LANGUAGE_GUARD_STATUSES as readonly string[]).includes(value);
}

/**
 * `stats.output_language.status` off a TEXT `/generate` 200 body, or `null` when TEXT did not answer
 * one (an older TEXT, a call that sent no `output_language`, an idempotency-cache hit with no stats).
 */
export function textOutputLanguageStatus(data: unknown): OutputLanguageGuardStatus | null {
  if (typeof data !== 'object' || data === null) return null;
  const stats = (data as { stats?: unknown }).stats;
  if (typeof stats !== 'object' || stats === null) return null;
  const block = (stats as { output_language?: unknown }).output_language;
  if (typeof block !== 'object' || block === null) return null;
  const status = (block as { status?: unknown }).status;
  return isOutputLanguageGuardStatus(status) ? status : null;
}

/**
 * Mark `item` WARNED when its generation's output-language guard answered `unresolved`. Never
 * downgrades a stronger marker (WITHHELD / BLOCKED), and writes only the status column. Returns
 * whether it wrote.
 */
export async function markGeneratedItemFromOutputLanguage(
  deps: { contextItems: Pick<ContextItemRepository, 'setGuardrailStatus'> },
  item: { id: string; guardrailStatus?: string | null },
  status: OutputLanguageGuardStatus | null | undefined,
  tx?: unknown,
): Promise<boolean> {
  if (status !== 'unresolved') return false;
  if (itemStatusRank(item.guardrailStatus) >= itemStatusRank(GuardrailItemStatus.WARNED)) return false;
  await deps.contextItems.setGuardrailStatus(item.id, GuardrailItemStatus.WARNED, tx as never);
  item.guardrailStatus = GuardrailItemStatus.WARNED;
  return true;
}
