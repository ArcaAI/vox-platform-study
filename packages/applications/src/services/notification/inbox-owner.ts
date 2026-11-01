// TASK-1104 OD-1 / AC-10 — WHOSE inbox a request reads or writes.
//
// The inbox is self-service: a human reads only their own, an API key acts only for the human it is
// bound to, and a service account (bound to a WORKING TENANT, not a person — TASK-933) must name the
// clinician, who must be a member of that tenant (404 otherwise, never 403).
//
// Deliberately NOT `resolveAttributedClinician`: that rule forces every API key to name a clinician
// and lets administrators act for a colleague — right for attributing a note, wrong for reading
// someone's inbox. Administrators keep `admin/notifications`.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  CLINICIAN_NOT_ALLOWED_CODE,
  CLINICIAN_REQUIRED_CODE,
  assertAttributedClinicianInTenant,
  type ClinicalCaller,
  type MembershipRepositories,
} from '../consultation/summary/clinician-attribution';

/** The `:userId` alias a bearer may use for itself on `GET notifications/stream/:userId`. */
export const INBOX_SELF_ALIAS = 'me';

export interface ResolveInboxOwnerInput {
  /** `clinicianUserId` as the caller sent it. */
  named?: string | null;
  /** The controller-resolved credential (CLS alone cannot tell an API key from a human). */
  caller: ClinicalCaller;
  /** The working tenant of the request. */
  tenantId: string;
  repositories: MembershipRepositories;
}

function notAllowed(message: string): BadRequestException {
  return new BadRequestException({ code: CLINICIAN_NOT_ALLOWED_CODE, message });
}

/** The user id whose inbox this request addresses, or the 400/404 that names the rule it broke. */
export async function resolveInboxOwner(input: ResolveInboxOwnerInput): Promise<string> {
  const { caller, tenantId, repositories } = input;
  const named = input.named || null;

  if (caller.credentialClass === 'service-account') {
    if (!named) {
      throw new BadRequestException({
        code: CLINICIAN_REQUIRED_CODE,
        message: 'A service account must name the clinician whose notifications it reads (`clinicianUserId`).',
      });
    }
    await assertAttributedClinicianInTenant(repositories, named, tenantId);
    return named;
  }

  if (caller.credentialClass === 'api-key') {
    const bound = caller.boundUserId ?? null;
    if (!bound) throw notAllowed('This API key is bound to no user, so it has no notification inbox.');
    if (named && named !== bound) throw notAllowed('This API key may read only the notifications of the user it is bound to.');
    return bound;
  }

  const self = caller.principalId;
  if (!self) throw new BadRequestException('User ID is required');
  if (named && named !== self) throw notAllowed('You may read only your own notifications. Omit `clinicianUserId`.');
  return self;
}

/**
 * The owner of the per-user stream `GET notifications/stream/:userId`, or 404.
 *
 * A bearer (a JWT, or a stream ticket — which restores a user session) may say `me` or its own id; an
 * API key may name only its bound user; a service account streams the TENANT channel instead. Every
 * other id is a 404 — the stream must not confirm that a colleague exists.
 */
export function resolveStreamOwner(caller: ClinicalCaller, userIdParam: string): string {
  const notFound = () => new NotFoundException('Resource not found');
  if (caller.credentialClass === 'service-account') throw notFound();
  if (caller.credentialClass === 'api-key') {
    const bound = caller.boundUserId ?? null;
    if (!bound || userIdParam !== bound) throw notFound();
    return bound;
  }
  const self = caller.principalId;
  if (!self) throw notFound();
  if (userIdParam === INBOX_SELF_ALIAS || userIdParam === self) return self;
  throw notFound();
}
