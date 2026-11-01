import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ContextItemRepository, ContextItemType, ContextItemVersionRepository, ResourceType } from '@arcaai/domains';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { ITagService } from '../../tag/ITagService';
import type { ClinicalCaller } from '../summary/clinician-attribution';
import type { ExternalSyncResponse, SetExternalSyncRequest } from './dto';
import { IExternalSyncService } from './IExternalSyncService';
import { EXTERNAL_SYNC_RESOURCE_TYPE, externalSyncTagKey } from './external-sync.tags';

/** The item types a note version can belong to (the summary routes' items). */
const NOTE_ITEM_TYPES: ReadonlySet<string> = new Set([ContextItemType.MODIFIED_SUMMARY, ContextItemType.RAW_SUMMARY]);

/**
 * TASK-1103 (AC-6, OD-5 a) — records "this note version was saved to (or refused by) the EMR".
 *
 * `ContextItemVersion` rows are immutable (trigger `context_item_version_immutability_guard`), so
 * the status is a `Tag` on the version (layout: `external-sync.tags.ts`), written through
 * `TagService` so the write is a sys-event like every other tag write. ALaaS writes the EMR first
 * and then calls this; HOPE never writes the EMR itself.
 */
@Injectable()
export class ExternalSyncService extends BaseService implements IExternalSyncService {
  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly contextItemVersionRepository: ContextItemVersionRepository,
    @Inject(ITagService) private readonly tagService: ITagService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.Tag);
  }

  async setExternalSync(
    consultationId: string,
    contextItemId: string,
    versionNumber: number,
    request: SetExternalSyncRequest,
    options: { caller?: ClinicalCaller } = {},
  ): Promise<ExternalSyncResponse> {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');
    if (!Number.isInteger(versionNumber) || versionNumber < 1) {
      throw new BadRequestException('versionNumber must be a positive integer');
    }

    // 404-over-403: an item of another consultation or tenant, or one that is not a note, is "not found".
    const item = await this.contextItemRepository.findByIdOrNull(contextItemId);
    if (!item || item.tenantId !== tenantId || item.consultationId !== consultationId || !NOTE_ITEM_TYPES.has(item.type)) {
      throw new NotFoundException('Resource not found');
    }
    const version = await this.contextItemVersionRepository.getVersion(contextItemId, versionNumber, tenantId);
    if (!version) throw new NotFoundException(`Version ${versionNumber} not found`);

    const syncedAt = new Date(request.syncedAt).toISOString();
    const externalRef = request.externalRef ?? null;
    await this.tagService.upsertByKey(
      { tenantId, resourceTypeName: EXTERNAL_SYNC_RESOURCE_TYPE, resourceId: version.id, tagKey: externalSyncTagKey(request.target) },
      {
        tagValue: request.status,
        metaData: { syncedAt, externalRef, actor: this.actorOf(options.caller), consultationId, contextItemId, versionNumber },
      },
    );

    return { target: request.target, status: request.status, syncedAt, externalRef, versionNumber };
  }

  /** WHICH credential wrote the status — a machine is recorded as itself, never as a clinician. */
  private actorOf(caller: ClinicalCaller | undefined): Record<string, unknown> {
    if (!caller) return { credentialClass: 'jwt', principalId: this.requestUserId ?? null };
    return {
      credentialClass: caller.credentialClass,
      principalId: caller.principalId,
      ...(caller.credentialClass === 'api-key' ? { boundUserId: caller.boundUserId ?? null } : {}),
    };
  }
}
