/**
 * TASK-1103 (OD-1 a / OD-2 a) — WHOSE consultations a list or patient-history read shows.
 *
 * A read of PHI is always FOR a person, so a machine credential names one:
 *
 * | Caller | `clinicianUserId` |
 * |---|---|
 * | human JWT | NEVER (400 `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`, even naming itself — same rule as `open`) |
 * | service account | REQUIRED (400 `CLINICIAN_REQUIRED`) — any clinician of its working tenant |
 * | API key | omit ⇒ its bound user; another clinician only when the bound human is SUPER_ADMIN / TENANT_ADMIN IN THIS TENANT (else 400 `CLINICIAN_NOT_ALLOWED`); an unbound key must name one and cannot (it has no human) |
 * | any named third party | must belong to the tenant, else 404 (404-over-403) |
 *
 * Deliberately NOT `resolveAttributedClinician` (TASK-972): that rule lets a human administrator
 * act for another clinician on a WRITE; OD-1 (a) refuses every human-named clinician on these
 * READS, so a tenant-admin JWT cannot turn the clinician list into a browse-anyone index. The
 * tenant-scoped role read, its admin role set and the membership assert ARE reused, so "who is an
 * administrator here" and "who is a member here" are each answered in one place.
 *
 * Option (c), a tenant-wide list for a service account, was rejected by the owner: one integration
 * credential would become a patient index. Keep the rule in THIS function so changing it is one edit.
 */
import { BadRequestException } from '@nestjs/common';
import type { ConsultationListFilter } from '@arcaai/domains';
import {
  DATE_RANGE_INVALID_CODE,
  LIST_CONSULTATIONS_DEFAULT_LIMIT,
  LIST_CONSULTATIONS_MAX_LIMIT,
  type PatientHistoryQuery,
} from './dto/list-consultations.query';
import {
  CLINICIAN_ATTRIBUTION_ADMIN_ROLES,
  CLINICIAN_NOT_ALLOWED_CODE,
  CLINICIAN_REQUIRED_CODE,
  assertAttributedClinicianInTenant,
  type ClinicalCaller,
  type MembershipRepositories,
  type TenantRoleReader,
} from '../summary/clinician-attribution';

export const CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER_CODE = 'CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER';

export interface ResolveListClinicianInput {
  /** `clinicianUserId` as the caller sent it. */
  named: string | undefined | null;
  /** Absent ⇒ a human JWT (the in-process / fixture default). */
  caller: ClinicalCaller | undefined;
  tenantId: string;
  /** The authenticated human's id from CLS (JWT callers only). */
  requestUserId: string | undefined | null;
  readTenantRoles: TenantRoleReader;
  membership: MembershipRepositories;
}

export async function resolveListClinician(input: ResolveListClinicianInput): Promise<string> {
  const { named, tenantId, requestUserId, readTenantRoles, membership } = input;
  const caller: ClinicalCaller = input.caller ?? { credentialClass: 'jwt', principalId: requestUserId ?? '' };

  if (caller.credentialClass === 'jwt') {
    if (named) {
      throw new BadRequestException({
        code: CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER_CODE,
        message: '`clinicianUserId` is honoured only for a machine caller. Your list is the authenticated user`s; remove the field.',
      });
    }
    if (!requestUserId) throw new BadRequestException('User ID is required');
    return requestUserId;
  }

  if (caller.credentialClass === 'service-account') {
    if (!named) throw clinicianRequired();
    await assertAttributedClinicianInTenant(membership, named, tenantId);
    return named;
  }

  // API key: a credential never exceeds the human it is bound to.
  const bound = caller.boundUserId ?? null;
  if (!named || named === bound) {
    if (!bound) throw clinicianRequired();
    return bound;
  }
  if (bound && (await isTenantAdministrator(bound, tenantId, readTenantRoles))) {
    await assertAttributedClinicianInTenant(membership, named, tenantId);
    return named;
  }
  throw new BadRequestException({
    code: CLINICIAN_NOT_ALLOWED_CODE,
    message:
      'This API key may read only for the clinician it is bound to. A key bound to a tenant or super administrator may name any clinician of its tenant.',
  });
}

function clinicianRequired(): BadRequestException {
  return new BadRequestException({
    code: CLINICIAN_REQUIRED_CODE,
    message: 'A machine credential must name the clinician this read is for (`clinicianUserId`); it has no clinician of its own.',
  });
}

/** Fails closed: an unreadable role list is not an administrative one. */
async function isTenantAdministrator(userId: string, tenantId: string, readTenantRoles: TenantRoleReader): Promise<boolean> {
  try {
    const names = await readTenantRoles(userId, tenantId);
    return names.some((name) => CLINICIAN_ATTRIBUTION_ADMIN_ROLES.includes(name));
  } catch {
    return false;
  }
}

/**
 * `page` / `limit` as the read applies them: 1-based, `limit` clamped to 1..100 (OD-6). The pipe
 * already refuses out-of-range values on the wire; this bounds in-process callers too.
 */
export function boundedPage(query: Pick<PatientHistoryQuery, 'page' | 'limit'>): { page: number; limit: number } {
  const page = Number.isInteger(query.page) && (query.page as number) > 0 ? (query.page as number) : 1;
  const rawLimit = Number.isInteger(query.limit) ? (query.limit as number) : LIST_CONSULTATIONS_DEFAULT_LIMIT;
  return { page, limit: Math.min(LIST_CONSULTATIONS_MAX_LIMIT, Math.max(1, rawLimit)) };
}

/**
 * The filter fields history and list share, as the repository takes them. Dates are calendar days
 * on a `@db.Date` column, so they are read as UTC midnight. `from > to` is 400 `DATE_RANGE_INVALID`
 * here too (the pipe refuses it on the wire; this refuses it for in-process callers).
 */
export function historyFilterOf(query: Pick<PatientHistoryQuery, 'from' | 'to' | 'departmentId' | 'status'>): ConsultationListFilter {
  const from = query.from ? calendarDay(query.from) : undefined;
  const to = query.to ? calendarDay(query.to) : undefined;
  if (from && to && from.getTime() > to.getTime()) {
    throw new BadRequestException({ code: DATE_RANGE_INVALID_CODE, message: '`from` must be on or before `to`.' });
  }
  return {
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(query.departmentId ? { departmentId: query.departmentId } : {}),
    ...(query.status && query.status.length > 0 ? { status: query.status } : {}),
  };
}

function calendarDay(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`Invalid date "${value}". Expected YYYY-MM-DD.`);
  return date;
}
