import { NoteParallelSuggestionService } from '@arcaai/applications';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { NoteParallelSuggestionQuery, NoteParallelSuggestionResponse } from './dto/note-parallel-suggestion.dto';

/**
 * TASK-1069 P-11 — the capacity-based suggestion beside the platform's note-parallelism settings
 * (`notePlan.parallel.*`). Read-only: the values themselves are written through the ordinary
 * registry lane (`PUT admin/settings/registry/:key`, If-Match), which the console's Apply uses.
 *
 * Mounted at `admin/settings` inside `SettingsCatalogModule`, registered before
 * `GlobalSettingModule`, so the static segments win over `admin/settings/:id`.
 */
@ApiTags('admin-settings-registry')
@ApiBearerAuth()
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:settings:manage')
@Controller('admin/settings')
export class SettingsNoteParallelController {
  constructor(private readonly suggestions: NoteParallelSuggestionService) {}

  /**
   * AUTH-NOTE: SUPER_ADMIN-only, enforced imperatively in `NoteParallelSuggestionService.suggest`
   * (403). `@CanRead('GlobalSetting')` cannot express it: there is no super-admin CASL subject, and a
   * tenant admin holds `read:GlobalSetting` for its own rows. The answer describes every serving node
   * of the platform, so the gate is row-INDEPENDENT and runs first (rule 05).
   */
  @Get('note-plan/parallel/suggestion')
  @CanRead('GlobalSetting')
  @ApiOperation({
    summary: 'Suggested note-parallelism settings, per serving node, with the arithmetic.',
    description:
      'SUPER_ADMIN only (403 otherwise). For every LM Studio model the platform serves: its decode slots, the KV pool it shares across them (kv_unified), the note lane’s share of it, and the parallel decode gain (measured when `perStreamTokS` + `aggregateTokS` are given, else the L0 measurement) → suggested `maxGroups` and `maxConcurrentNotes`. ' +
      '`recommended` is the most conservative node, because the settings apply to every node. `current` is the platform values in force.',
  })
  @ApiResponse({ status: 200, type: NoteParallelSuggestionResponse })
  @ApiResponse({ status: 400, description: 'A measured speed is not a positive number.' })
  @ApiResponse({ status: 403, description: 'The caller is not a platform administrator.' })
  async getSuggestion(@Query() query: NoteParallelSuggestionQuery): Promise<NoteParallelSuggestionResponse> {
    const measured =
      typeof query.perStreamTokS === 'number' && typeof query.aggregateTokS === 'number'
        ? { perStreamTokS: query.perStreamTokS, aggregateTokS: query.aggregateTokS }
        : null;
    return this.suggestions.suggest(measured);
  }
}
