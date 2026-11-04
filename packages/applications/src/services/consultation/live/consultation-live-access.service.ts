import { BadRequestException, ForbiddenException, Injectable, Logger, Optional } from '@nestjs/common';
import { UserRoleAssignmentRepository } from '@arcaai/domains';
import { CONSULTATION_LIVE_FORBIDDEN_CODE, CONSULTATION_LIVE_TENANT_REQUIRED_CODE } from '@arcaai/types';
import { isSuperAdmin } from '../../../common/tenant-guards';
import { assertPromptInspectorAccess, type PromptInspectorCaller } from '../../composed-prompt/prompt-inspector-access';

const REFUSAL = {
  code: CONSULTATION_LIVE_FORBIDDEN_CODE,
  message: 'The live monitor is available only to a super administrator or a tenant administrator of this tenant.',
};

export interface ConsultationLiveCaller {
  user: PromptInspectorCaller['user'];
  /** The authenticated service account, when the caller is one (CLS `serviceAccount`). */
  serviceAccount?: unknown;
  /** The WORKING tenant. Empty for a super admin who has not chosen one. */
  tenantId: string | null | undefined;
}

/**
 * Who may watch a tenant's consultations (OD-4): a super admin or a tenant admin of the working
 * tenant. People only: the routes also carry `@ForbidServiceAccount()`, and a service account never
 * passes here, so the ticket mint and any later caller cannot admit one either.
 *
 * One addition: a ticket restores a user with NO roles, so a super admin is also recognised from an
 * enabled SUPER_ADMIN assignment (the TASK-1114 OD-14 read, unscoped because that assignment lives in
 * the SYSTEM tenant). Without it a super admin's browser could never open the stream.
 *
 * Row-independent and fails closed. A super admin with no working tenant is refused with a 400: the
 * tenant-scope extension lets such a caller read across tenants, and the monitor must never do that.
 */
@Injectable()
export class ConsultationLiveAccessService {
  private readonly logger = new Logger(ConsultationLiveAccessService.name);

  constructor(@Optional() private readonly roleAssignments?: UserRoleAssignmentRepository) {}

  /** Answers the working tenant the caller may monitor; 403 or 400 otherwise. */
  async assertCanMonitor(caller: ConsultationLiveCaller): Promise<string> {
    const tenantId = caller.tenantId ?? '';
    if (caller.serviceAccount) throw new ForbiddenException(REFUSAL);
    if (!(await this.isRestoredSuperAdmin(caller))) {
      await assertPromptInspectorAccess({ user: caller.user, tenantId, roleAssignments: this.roleAssignments, logger: this.logger }, REFUSAL);
    }
    if (!tenantId) {
      throw new BadRequestException({
        code: CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
        message: 'Choose a working tenant to monitor its consultations.',
      });
    }
    return tenantId;
  }

  private async isRestoredSuperAdmin(caller: ConsultationLiveCaller): Promise<boolean> {
    const userId = caller.user?.id;
    if (!userId || isSuperAdmin(caller.user) || !this.roleAssignments) return false;
    try {
      return await this.roleAssignments.hasEnabledSuperAdminAssignmentUnscoped(userId);
    } catch (error) {
      this.logger.warn(`Could not read the super-admin assignment of ${userId}: ${error}`);
      return false;
    }
  }
}
