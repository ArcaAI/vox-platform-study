import type { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import {
  NOTE_CLINICAL_GUARDS_KEY,
  clinicalGuardsProblem,
  type NoteClinicalGuards,
} from '../../settings-registry/descriptors/consultation-note-composition.descriptors';

/**
 * The tenant's clinical-guard words, tenant → SYSTEM → the descriptor's default. `null` when the registry
 * is absent or cannot be read, or the stored value is unusable: the guards then have nothing to read, and a
 * note keeps its text.
 */
export async function resolveClinicalGuards(
  settings: Pick<EffectiveSettingsService, 'resolveEffective'> | undefined,
  tenantId: string | null | undefined,
  logger?: { warn(message: unknown): void },
): Promise<NoteClinicalGuards | null> {
  if (!settings) return null;
  try {
    const { value } = await settings.resolveEffective(NOTE_CLINICAL_GUARDS_KEY, { tenantId: tenantId ?? null });
    return value && clinicalGuardsProblem(value) === undefined ? (value as NoteClinicalGuards) : null;
  } catch (error) {
    logger?.warn({
      message: 'Clinical guard words unresolved: the guards will remove nothing',
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
