import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CONSULTATION_LIVE_STATUSES,
  CONSULTATION_PROCESSING,
  type ConsultationLiveList,
  type ConsultationLiveSession,
  type ConsultationLiveStatus,
  type ConsultationProcessing,
} from '@arcaai/types';
import { DepartmentInfo, DoctorInfo } from '../../consultation/dto/consultation.response';

export class ConsultationLiveSessionResponse implements ConsultationLiveSession {
  @ApiProperty({ description: 'Consultation ID' })
  id!: string;

  @ApiProperty({ description: 'The external patient identifier. The platform stores no patient name on a consultation.' })
  patientId!: string;

  @ApiProperty({ description: 'Doctor user ID' })
  doctorId!: string;

  @ApiPropertyOptional({ description: 'Doctor names, as `GET admin/consultations` returns them', type: DoctorInfo, nullable: true })
  doctor!: DoctorInfo | null;

  @ApiPropertyOptional({ description: 'Department ID', type: String, nullable: true })
  departmentId!: string | null;

  @ApiPropertyOptional({ description: 'Department, as `GET admin/consultations` returns it', type: DepartmentInfo, nullable: true })
  department!: DepartmentInfo | null;

  @ApiProperty({ description: 'Lifecycle status. Only the non-terminal values are listed.', enum: CONSULTATION_LIVE_STATUSES })
  status!: ConsultationLiveStatus;

  @ApiProperty({ description: 'What the platform is doing for the consultation', enum: CONSULTATION_PROCESSING })
  processing!: ConsultationProcessing;

  @ApiPropertyOptional({ description: 'Machine code for why processing is in this state', type: String, nullable: true })
  processingReason!: string | null;

  @ApiProperty({ description: 'How many encounters the consultation has' })
  encounterCount!: number;

  @ApiProperty({ description: 'The current encounter`s number' })
  currentEncounterSeq!: number;

  @ApiProperty({ description: 'The row version, as frames report it' })
  version!: number;

  @ApiProperty({ description: 'When the session entered `status` (ISO-8601)' })
  stateSince!: string;

  @ApiPropertyOptional({
    description: 'When the newest finalized transcript segment was stored (ISO-8601); null before the first',
    type: String,
    nullable: true,
  })
  lastSegmentAt!: string | null;

  @ApiPropertyOptional({
    description:
      'Its governing workflow run`s status: `RUNNING`, `COMPLETED`, `FAILED`, `CANCELED` or `TIMED_OUT`; null when no tenant workflow governs it',
    type: String,
    nullable: true,
  })
  governingRunStatus!: string | null;

  @ApiPropertyOptional({
    description:
      'When the tenant`s auto-close policy will close the session if nothing else happens (ISO-8601), as `GET admin/consultations` reports it; null when no policy resolves. Stream frames do not carry it.',
    type: String,
    nullable: true,
  })
  autoCloseAt!: string | null;
}

export class ConsultationLiveListResponse implements ConsultationLiveList {
  @ApiProperty({ description: 'Active sessions, newest activity first', type: ConsultationLiveSessionResponse, isArray: true })
  sessions!: ConsultationLiveSessionResponse[];

  @ApiProperty({ description: 'How many active sessions the tenant has' })
  total!: number;

  @ApiProperty({ description: 'True when the server cap cut the list: `total` exceeds `sessions.length`' })
  truncated!: boolean;

  @ApiProperty({
    description:
      'The stream head when this list was read. Pass it as `since` to `GET admin/consultations/live/events`; 0 before anything was published.',
  })
  seq!: number;

  @ApiProperty({
    description:
      'The working tenant`s silence threshold in ms (setting `consultation.live.silentAfterSeconds`). A RECORDING session is silent when `now - (lastSegmentAt ?? stateSince)` exceeds it.',
  })
  silentAfterMs!: number;
}
