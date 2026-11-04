import type { ConsultationLiveFrame, ConsultationLiveList, ConsultationLiveSession } from '@arcaai/types';

export function liveSession(overrides: Partial<ConsultationLiveSession> = {}): ConsultationLiveSession {
  return {
    id: 'c-1',
    patientId: 'pt_44s1x9abc',
    doctorId: 'd-1',
    doctor: { id: 'd-1', username: 'dr.varma', firstName: 'Anjali', lastName: 'Varma' },
    departmentId: 'dep-1',
    department: { id: 'dep-1', name: 'Cardiology' },
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    encounterCount: 1,
    currentEncounterSeq: 1,
    version: 5,
    stateSince: new Date(Date.now() - 60_000).toISOString(),
    lastSegmentAt: new Date(Date.now() - 2_000).toISOString(),
    governingRunStatus: null,
    autoCloseAt: null,
    ...overrides,
  };
}

export function liveFrame(overrides: Partial<ConsultationLiveFrame> = {}): ConsultationLiveFrame {
  return {
    type: 'paused',
    consultationId: 'c-1',
    status: 'PAUSED',
    processing: 'IDLE',
    processingReason: null,
    closedReason: null,
    encounterSeq: 1,
    version: 6,
    at: new Date().toISOString(),
    seq: 11,
    ...overrides,
  };
}

export const liveList = (sessions: ConsultationLiveSession[], overrides: Partial<ConsultationLiveList> = {}): ConsultationLiveList => ({
  sessions,
  total: sessions.length,
  truncated: false,
  seq: 10,
  silentAfterMs: 180_000,
  ...overrides,
});
