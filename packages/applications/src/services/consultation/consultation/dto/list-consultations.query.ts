import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  type ValidationArguments,
} from 'class-validator';
import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { CONSULTATION_VISIT_TYPES_DEFAULT } from '../../visit-type/visit-type.catalogue';
import { PLATFORM_ID_PATTERN } from './open-consultation.request';
import { USER_CONSULTATION_SORTABLE_FIELDS, USER_CONSULTATION_SORT_PATTERN } from './consultation-sort';

/** OD-6: offset pagination, at most 100 rows a page (a protocol bound, like `MAX_CURSOR_LIMIT`). */
export const LIST_CONSULTATIONS_MAX_LIMIT = 100;
export const LIST_CONSULTATIONS_DEFAULT_LIMIT = 10;

/** OD-3 (b): the `q` length window. */
export const LIST_CONSULTATIONS_Q_MIN = 2;
export const LIST_CONSULTATIONS_Q_MAX = 64;

/** Error code of the `from > to` refusal (pipe and service). */
export const DATE_RANGE_INVALID_CODE = 'DATE_RANGE_INVALID';

/** The visit-type filter vocabulary — the catalogue keys, not restated. */
export const LIST_CONSULTATIONS_VISIT_TYPES: readonly string[] = CONSULTATION_VISIT_TYPES_DEFAULT.map((entry) => entry.key);

/** A calendar date, `YYYY-MM-DD`, on `appointmentDate` (a `@db.Date` column; no time, no zone). */
const ISO_DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const toInt = ({ value }: { value: unknown }) => (value === undefined || value === null || value === '' ? value : Number.parseInt(String(value), 10));

/** One query value or a repeated one (`status=A&status=B`), and a comma list for convenience. */
const toStringArray = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
};

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Is `value` a real calendar date (rejects `2026-02-30`), given it already matched the shape? */
function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** `to` must be on or after `from` — refused as `DATE_RANGE_INVALID`. */
function IsOnOrAfterFrom(): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isOnOrAfterFrom',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const from = (args.object as { from?: unknown }).from;
          if (typeof value !== 'string' || typeof from !== 'string') return true;
          return from <= value;
        },
        defaultMessage() {
          return `${DATE_RANGE_INVALID_CODE}: \`from\` must be on or before \`to\``;
        },
      },
    });
  };
}

/** A real `YYYY-MM-DD` calendar date. */
function IsCalendarDate(): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      name: 'isCalendarDate',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate(value: unknown) {
          return typeof value === 'string' && ISO_DATE_PATTERN.test(value) && isRealDate(value);
        },
        defaultMessage(args?: ValidationArguments) {
          return `${args?.property ?? 'date'} must be a calendar date in YYYY-MM-DD form`;
        },
      },
    });
  };
}

/**
 * TASK-1103 — the query of `GET /consultations/patient/:patientId/history`, and the base of the
 * list query. A REAL class (not an intersection type), so the global validation pipe runs on it:
 * every accepted field is declared, and anything else is a 400 (`forbidNonWhitelisted`).
 */
export class PatientHistoryQuery {
  @ApiPropertyOptional({
    description:
      'The clinician this read is FOR. REQUIRED for a service account (400 `CLINICIAN_REQUIRED`); an API key acts for its bound user and may name another only when that user is a tenant or super administrator (400 `CLINICIAN_NOT_ALLOWED`); a human caller never sends it (400 `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`). A clinician outside the tenant is a 404.',
    example: '0192f3a1-7c4b-7d2e-9f01-2b3c4d5e6f70',
  })
  @IsOptional()
  @IsString()
  @Matches(PLATFORM_ID_PATTERN, { message: 'clinicianUserId must be a 36-character hyphenated hex user id' })
  clinicianUserId?: string;

  @ApiPropertyOptional({ description: 'Earliest appointment date, inclusive (YYYY-MM-DD).', example: '2026-01-01' })
  @IsOptional()
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({
    description: 'Latest appointment date, inclusive (YYYY-MM-DD). Must not precede `from` (400 `DATE_RANGE_INVALID`).',
    example: '2026-10-26',
  })
  @IsOptional()
  @IsCalendarDate()
  @IsOnOrAfterFrom()
  to?: string;

  @ApiPropertyOptional({ description: 'Only consultations of this department.', example: '0192f3a1-7c4b-7d2e-9f01-2b3c4d5e6f71' })
  @IsOptional()
  @IsString()
  @Matches(PLATFORM_ID_PATTERN, { message: 'departmentId must be a 36-character hyphenated hex id' })
  departmentId?: string;

  @ApiPropertyOptional({
    description: 'Only these lifecycle statuses. Repeat the parameter (`status=STOPPED&status=APPROVED`) or send a comma list.',
    enum: ConsultationStatus,
    isArray: true,
  })
  @IsOptional()
  @Transform(toStringArray)
  @IsArray()
  @ArrayMaxSize(Object.values(ConsultationStatus).length)
  @IsEnum(ConsultationStatus, { each: true })
  status?: ConsultationStatus[];

  @ApiPropertyOptional({
    description: `Sort, \`field:asc|desc\`. Fields: ${USER_CONSULTATION_SORTABLE_FIELDS.join(', ')}. Default \`appointmentDate:desc\`. Visit type and duration are not server-sortable (derived from the encounters); sort the fetched page.`,
    example: 'appointmentDate:desc',
  })
  @IsOptional()
  @IsString()
  @Matches(USER_CONSULTATION_SORT_PATTERN, {
    message: `sort must be field:asc|desc with field one of: ${USER_CONSULTATION_SORTABLE_FIELDS.join(', ')}`,
  })
  sort?: string;

  @ApiPropertyOptional({ description: 'Page number, 1-based.', example: 1, default: 1 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: `Rows per page, 1..${LIST_CONSULTATIONS_MAX_LIMIT}.`, example: 25, default: LIST_CONSULTATIONS_DEFAULT_LIMIT })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(LIST_CONSULTATIONS_MAX_LIMIT)
  limit?: number = LIST_CONSULTATIONS_DEFAULT_LIMIT;
}

/** TASK-1103 — the query of `GET /consultations` (US-02-AC3..AC5). */
export class ListConsultationsQuery extends PatientHistoryQuery {
  // Back-compat (TASK-1103): `@arcaai/vox` <= 4.x `listConsultations` sends these two, and the old
  // untyped route ignored them. They are accepted and NEVER read: the clinician comes from the caller
  // (or `clinicianUserId` for a machine), never from `doctorId`.
  @ApiPropertyOptional({ deprecated: true, description: 'Ignored. Sent by older SDKs; the clinician is resolved from the caller.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  doctorId?: string;

  @ApiPropertyOptional({ deprecated: true, description: 'Ignored. Sent by older SDKs.' })
  @IsOptional()
  @IsString()
  @MaxLength(5)
  hasSummary?: string;

  @ApiPropertyOptional({ description: 'Only this patient.', example: 'MRN-0001' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  patientId?: string;

  @ApiPropertyOptional({ description: 'Only this processing state.', enum: ConsultationProcessing })
  @IsOptional()
  @IsEnum(ConsultationProcessing)
  processing?: ConsultationProcessing;

  @ApiPropertyOptional({
    description:
      'Only consultations with an encounter of this visit type. APPROXIMATE by owner decision (OD-4 b): a consultation matches if ANY of its encounters has the type, not only the current one.',
    enum: LIST_CONSULTATIONS_VISIT_TYPES,
  })
  @IsOptional()
  @IsIn(LIST_CONSULTATIONS_VISIT_TYPES as string[])
  visitType?: string;

  @ApiPropertyOptional({
    description: `Case-insensitive substring (${LIST_CONSULTATIONS_Q_MIN}-${LIST_CONSULTATIONS_Q_MAX} chars) over the external reference, patient id, department name and doctor name. Never over note content (encrypted).`,
    example: 'card',
  })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @Length(LIST_CONSULTATIONS_Q_MIN, LIST_CONSULTATIONS_Q_MAX)
  q?: string;
}
