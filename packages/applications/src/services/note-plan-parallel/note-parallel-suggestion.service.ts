import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { isSuperAdmin } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import {
  IEffectiveConfigService,
  type EffectiveLmStudioPreload,
  type EffectiveLmStudioServingConcurrency,
  type EffectiveLmStudioServingPlan,
} from '../effective-config/IEffectiveConfigService';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import {
  NOTE_COMPOSITION_DEFAULTS,
  NOTE_PARALLEL_ENABLED_KEY,
  NOTE_PARALLEL_MAX_CONCURRENT_NOTES_KEY,
  NOTE_PARALLEL_MAX_GROUPS_KEY,
} from '../settings-registry/descriptors/consultation-note-composition.descriptors';
import {
  LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT,
  LM_STUDIO_FINALIZE_KV_FRACTION_KEY,
  LM_STUDIO_LIVE_LANE_SLOTS_DEFAULT,
} from '../settings-registry/descriptors/lmstudio-serving.descriptors';
import { recommendAcross, suggestForNode, type NodeSuggestion } from './note-parallel-suggestion';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

export interface NoteParallelSettingsValues {
  enabled: boolean;
  maxGroups: number;
  maxConcurrentNotes: number;
}

export interface NoteParallelSuggestion {
  /** The platform values in force now (the SYSTEM tier; these keys have no tenant tier). */
  current: NoteParallelSettingsValues;
  /** The most conservative node's suggestion; `null` when no LM Studio node is served. */
  recommended: NoteParallelSettingsValues | null;
  nodes: NodeSuggestion[];
}

/**
 * TASK-1069 P-11 — the "Suggested" values for the platform's note-parallelism settings, per serving
 * node, from the LM Studio serving plan the gateway already resolves for the pod
 * (`EffectiveConfigService.resolveForService('lmstudio')`: every preloaded and every enabled SYSTEM
 * model, its served window and slots) and text's live-lane share. The arithmetic is
 * `note-parallel-suggestion.ts`.
 */
@Injectable()
export class NoteParallelSuggestionService {
  constructor(
    @Inject(IEffectiveConfigService) private readonly effectiveConfig: IEffectiveConfigService,
    private readonly effectiveSettings: EffectiveSettingsService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  async suggest(measured?: { perStreamTokS: number; aggregateTokS: number } | null): Promise<NoteParallelSuggestion> {
    // Row-independent privilege gate (platform configuration across every node): runs first, 403.
    if (!isSuperAdmin(this.cls.get('user'))) {
      throw new ForbiddenException('Note-parallelism suggestions are available to platform administrators only.');
    }
    const [lmstudio, text] = await Promise.all([this.effectiveConfig.resolveForService('lmstudio'), this.effectiveConfig.resolveForService('text')]);
    const plan = lmstudio.lmStudioServing as EffectiveLmStudioServingPlan | undefined;
    const lanes = text.lmStudioServing as EffectiveLmStudioServingConcurrency | undefined;
    const fractionValue = await this.platformValue(LM_STUDIO_FINALIZE_KV_FRACTION_KEY);
    const finalizeKvFraction =
      typeof fractionValue === 'number' && fractionValue >= 0.1 && fractionValue <= 0.9 ? fractionValue : LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT;
    const liveLaneSlots = lanes?.liveLaneSlots ?? LM_STUDIO_LIVE_LANE_SLOTS_DEFAULT;

    const seen = new Set<string>();
    const entries: EffectiveLmStudioPreload[] = [];
    for (const entry of [...(plan?.preload ?? []), ...(plan?.profiles ?? [])]) {
      if (seen.has(entry.slug)) continue;
      seen.add(entry.slug);
      entries.push(entry);
    }
    const nodes = entries.map((entry) =>
      suggestForNode({
        slug: entry.slug,
        gpu: entry.gpu,
        slots: entry.parallel,
        liveLaneSlots,
        kvPoolTokens: entry.contextLength,
        finalizeKvFraction,
        measured: measured ?? null,
      }),
    );
    return { current: await this.current(), recommended: recommendAcross(nodes), nodes };
  }

  private async current(): Promise<NoteParallelSettingsValues> {
    const d = NOTE_COMPOSITION_DEFAULTS;
    const enabled = await this.platformValue(NOTE_PARALLEL_ENABLED_KEY);
    const groups = await this.platformValue(NOTE_PARALLEL_MAX_GROUPS_KEY);
    const notes = await this.platformValue(NOTE_PARALLEL_MAX_CONCURRENT_NOTES_KEY);
    return {
      enabled: typeof enabled === 'boolean' ? enabled : d.parallelEnabled,
      maxGroups: typeof groups === 'number' ? groups : d.parallelMaxGroups,
      maxConcurrentNotes: typeof notes === 'number' ? notes : d.parallelMaxConcurrentNotes,
    };
  }

  private async platformValue(key: string): Promise<unknown> {
    try {
      return (await this.effectiveSettings.resolveEffective(key, { tenantId: SYSTEM_TENANT_ID })).value;
    } catch {
      return undefined;
    }
  }
}
