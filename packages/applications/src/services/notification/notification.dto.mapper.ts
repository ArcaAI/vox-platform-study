import { AutoClassMapper, NotificationEntity } from '@arcaai/domains';
import { NotificationResponse, PaginatedNotificationResponse } from './dto';
import { FetchResponse } from '../../common';

export class NotificationDtoMapper {
  /**
   * TASK-1104 AC-14 — the auto-mapper copies entity fields by name, and the entity has no `message` or
   * `data`: the body is `messageText` (transient plaintext, populated on write and by decrypt-on-read)
   * and the structured payload is `metaData.data`. Both were always `undefined` before.
   */
  static ToResponse(entity: NotificationEntity): NotificationResponse {
    const response = AutoClassMapper(entity, NotificationResponse);
    response.message = entity.messageText || undefined;
    const meta = entity.metaData;
    const data = typeof meta === 'object' && meta !== null && !Array.isArray(meta) ? (meta as Record<string, unknown>).data : undefined;
    response.data = (data ?? undefined) as NotificationResponse['data'];
    return response;
  }

  static ToPaginatedResponse({ page, limit, count, data }: FetchResponse<NotificationEntity>): PaginatedNotificationResponse {
    return new PaginatedNotificationResponse({
      page,
      limit,
      count,
      data: data.map((notification) => this.ToResponse(notification)),
    });
  }
}
