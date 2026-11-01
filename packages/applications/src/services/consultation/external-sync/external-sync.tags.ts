import { ResourceType, type TagRecord, type TagRepository } from '@arcaai/domains';
import { EXTERNAL_SYNC_STATUSES, type ExternalSyncEntryResponse, type ExternalSyncStatus } from './dto';

/**
 * TASK-1103 (OD-5 a) — how an EMR-sync status is laid out as a `Tag`:
 *
 * | Column | Value |
 * |---|---|
 * | `resourceTypeName` | `ContextItemVersion` |
 * | `resourceId` | the version's id |
 * | `tagKey` | `external-sync:<target>` (unique per version and target: `Tag_tenantId_resource_key_unique`) |
 * | `tagValue` | `COMMITTED` / `FAILED` / `ISOLATED` |
 * | `metaData` | `{ syncedAt, externalRef, actor, consultationId, contextItemId, versionNumber }` |
 *
 * Shared by the writer (`ExternalSyncService`) and the readers (`ContextService` version reads and
 * list `noteSync`), so the layout is stated once.
 */
export const EXTERNAL_SYNC_TAG_PREFIX = 'external-sync:';
export const EXTERNAL_SYNC_RESOURCE_TYPE = ResourceType.ContextItemVersion;

export function externalSyncTagKey(target: string): string {
  return `${EXTERNAL_SYNC_TAG_PREFIX}${target}`;
}

/** A stored tag as an entry; `null` for a row that does not have the layout (never thrown). */
export function toExternalSyncEntry(record: Pick<TagRecord, 'tagKey' | 'tagValue' | 'metaData' | 'updatedAt'>): ExternalSyncEntryResponse | null {
  if (!record.tagKey?.startsWith(EXTERNAL_SYNC_TAG_PREFIX)) return null;
  if (!(EXTERNAL_SYNC_STATUSES as readonly string[]).includes(record.tagValue)) return null;
  const meta = record.metaData ?? {};
  const syncedAt = typeof meta.syncedAt === 'string' ? meta.syncedAt : record.updatedAt?.toISOString?.();
  if (!syncedAt) return null;
  return {
    target: record.tagKey.slice(EXTERNAL_SYNC_TAG_PREFIX.length),
    status: record.tagValue as ExternalSyncStatus,
    syncedAt,
    externalRef: typeof meta.externalRef === 'string' ? meta.externalRef : null,
  };
}

/**
 * The entries of many versions in ONE read, keyed by version id, each list ordered by target.
 * An unwired repository answers no entries (the version reads then carry `externalSync: []`).
 */
export async function readExternalSyncByVersion(
  tagRepository: Pick<TagRepository, 'findByResourceIds'> | undefined,
  tenantId: string,
  versionIds: string[],
): Promise<Map<string, ExternalSyncEntryResponse[]>> {
  const byVersion = new Map<string, ExternalSyncEntryResponse[]>();
  if (!tagRepository || versionIds.length === 0) return byVersion;

  const records = await tagRepository.findByResourceIds({
    tenantId,
    resourceTypeName: EXTERNAL_SYNC_RESOURCE_TYPE,
    resourceIds: [...new Set(versionIds)],
    tagKeyPrefix: EXTERNAL_SYNC_TAG_PREFIX,
  });
  for (const record of records) {
    const entry = toExternalSyncEntry(record);
    if (!entry || !record.resourceId) continue;
    const list = byVersion.get(record.resourceId) ?? [];
    list.push(entry);
    byVersion.set(record.resourceId, list);
  }
  for (const list of byVersion.values()) list.sort((a, b) => a.target.localeCompare(b.target));
  return byVersion;
}
