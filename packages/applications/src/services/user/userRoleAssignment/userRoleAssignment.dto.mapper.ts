import { AutoClassMapper, UserRoleAssignmentEntity } from '@arcaai/domains';
import { UserRoleAssignmentResponse, PaginatedUserRoleAssignmentResponse } from './dto';
import { FetchResponse } from '../../../common';

export class UserRoleAssignmentDtoMapper {
  static ToResponse(entity: UserRoleAssignmentEntity): UserRoleAssignmentResponse {
    const response = AutoClassMapper(entity, UserRoleAssignmentResponse);
    if (!response.roleName && entity.Roles?.length) {
      response.roleName = entity.Roles[0].name;
    }
    // TASK-1102: explicit, so a getter-only entity field is never lost by the auto-mapper.
    const overrides = entity.scopeOverrides;
    response.scopeOverrides = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? (overrides as Record<string, unknown>) : null;
    return response;
  }

  static ToPaginatedResponse({ page, limit, count, data }: FetchResponse<UserRoleAssignmentEntity>): PaginatedUserRoleAssignmentResponse {
    return new PaginatedUserRoleAssignmentResponse({
      page,
      limit,
      count,
      data: data.map((userRoleAssignment) => this.ToResponse(userRoleAssignment)),
    });
  }
}
