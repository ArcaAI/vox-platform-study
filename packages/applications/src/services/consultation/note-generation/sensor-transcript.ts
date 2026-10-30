import type { ContextItemEntity, ContextItemRepository, GuardrailNoticeRepository } from '@arcaai/domains';
import { contextItemDecryptor } from '../context/client-clinical-context';
import { isGuardrailExcludedItem, loadGuardrailExcludedItemIds } from '../../guardrail-notice/guardrail-item-exclusion';
import { NOTE_PLAN_EXCLUDED_ITEM_TYPES } from '../note-composition/note-plan.types';

/** What {@link gatherSensorTranscript} reads through. Each is optional: an unwired reader yields no text. */
export interface SensorTranscriptSources {
  contextItems?: Pick<ContextItemRepository, 'findSegments' | 'findTranscripts' | 'decryptContentFromEntity'>;
  guardrailNotices?: Pick<GuardrailNoticeRepository, 'findAll'>;
  secrets?: Parameters<ContextItemRepository['decryptContentFromEntity']>[1];
}

function meta(item: ContextItemEntity): Record<string, unknown> {
  const value = item.metaData as unknown;
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function byCreated(a: ContextItemEntity, b: ContextItemEntity): number {
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id);
}

/**
 * TASK-1107 F5 — the transcript the harness sensors judge a note against (the groundedness
 * premise), read the way the note composer reads it: the consultation's transcript segments in
 * encounter → segment order when it has any, else its legacy TRANSCRIPT items oldest first
 * (an item with an `origin` — uploaded audio — is not the conversation; the composer's own rule). A WITHHELD item, or a BLOCKED one its hold
 * excluded, never leaves apps/api. `undefined` when there is no text.
 */
export async function gatherSensorTranscript(
  sources: SensorTranscriptSources,
  tenantId: string,
  consultationId: string,
): Promise<string | undefined> {
  const { contextItems } = sources;
  if (!contextItems) return undefined;
  const decrypt = contextItemDecryptor(contextItems as ContextItemRepository, sources.secrets);
  const excluded = await loadGuardrailExcludedItemIds(sources.guardrailNotices, tenantId, consultationId);
  const planExcluded: readonly string[] = NOTE_PLAN_EXCLUDED_ITEM_TYPES;
  const keep = (item: ContextItemEntity): boolean =>
    !isGuardrailExcludedItem(item, excluded) && !planExcluded.includes(String(item.type)) && !planExcluded.includes(String(meta(item).subType ?? ''));
  const texts = async (items: ContextItemEntity[]): Promise<string[]> => {
    const out: string[] = [];
    for (const item of items) {
      const body = ((await decrypt(item)) ?? '').trim();
      if (body) out.push(body);
    }
    return out;
  };

  const segments = (await contextItems.findSegments(consultationId))
    .filter(keep)
    .sort((a, b) => (a.encounterSeq ?? 1) - (b.encounterSeq ?? 1) || (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
  if (segments.length > 0) {
    const lines = await texts(segments);
    return lines.length > 0 ? lines.join('\n') : undefined;
  }

  const legacy = (await contextItems.findTranscripts(consultationId)).filter((item) => keep(item) && meta(item).origin === undefined).sort(byCreated);
  const bodies = await texts(legacy);
  return bodies.length > 0 ? bodies.join('\n\n') : undefined;
}
