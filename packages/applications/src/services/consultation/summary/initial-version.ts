import type { Logger } from '@nestjs/common';
import { ContextItemVersionFactory, type ContextItemVersionRepository } from '@arcaai/domains';
import type { SecretsService } from '../../baseServices/_meta/secrets';

/**
 * TASK-1079 (owner OD-3) — the version-1 row of an AI-generated item, written when the item is
 * created, so its history has a recorded v1 instead of none (the history read synthesizes one for
 * items written before this). Same row shape as every other first version (`initial_creation`),
 * marked `ai_model` like the harness's AI-draft snapshot.
 *
 * Best-effort, after the item is persisted: a failed version write is logged and swallowed — it
 * never rolls back, or fails, the item it describes. Unwired repository ⇒ nothing.
 */
export async function recordInitialAiVersion(
  deps: {
    versions?: ContextItemVersionRepository;
    secretsService?: SecretsService;
    /** The caller's env-gated PHI encrypt (`encryptPhiFields`). */
    encrypt: (label: string, run: () => Promise<void>) => Promise<void>;
    logger: Pick<Logger, 'warn'>;
  },
  item: { contextItemId: string; tenantId: string; content: string | null | undefined; changedBy: string },
): Promise<void> {
  const versions = deps.versions;
  if (!versions) return;
  try {
    const version = ContextItemVersionFactory.CreateVersion({
      contextItemId: item.contextItemId,
      versionNumber: 1,
      tenantId: item.tenantId,
      content: item.content ?? null,
      changeReason: 'initial_creation',
      changeSummary: 'Initial version',
      changedBy: item.changedBy,
      changeSource: 'ai_model',
    });
    await deps.encrypt('ContextItemVersion', () => versions.encryptFieldsIntoEntity(version, deps.secretsService!));
    await versions.create(version);
  } catch (error) {
    deps.logger.warn({
      message: 'Initial version row not written (best-effort; the item is stored)',
      contextItemId: item.contextItemId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
