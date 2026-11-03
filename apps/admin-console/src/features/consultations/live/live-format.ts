import { NOTE_READY_REASON, isGuardrailHoldReason, type ConsultationLiveFrame, type ConsultationStatus } from '@arcaai/types';

const PROCESSING_CHANGE: Partial<Record<ConsultationLiveFrame['processing'], string>> = {
  FINALIZING_TRANSCRIPT: 'Finalizing transcript',
  SUMMARIZING: 'Summarizing started',
  PROCESSING_ATTACHMENT: 'Processing attachment',
  AWAITING_REVIEW: 'Awaiting review',
  FAILED: 'Processing failed',
};

function processingChangeText(frame: ConsultationLiveFrame): string {
  if (isGuardrailHoldReason(frame.processingReason)) return 'Guardrail hold';
  if (frame.processing === 'IDLE' && frame.processingReason === NOTE_READY_REASON) return 'Note ready';
  return PROCESSING_CHANGE[frame.processing] ?? 'Processing finished';
}

/** What one frame says happened, for the change feed and the announcements. State only, like the frame. */
export function changeText(frame: ConsultationLiveFrame, previousStatus: ConsultationStatus | undefined): string {
  switch (frame.type) {
    case 'opened':
      return 'Consultation opened';
    case 'encounter_appended':
      return `Encounter ${frame.encounterSeq} added`;
    case 'started':
      return previousStatus === 'PAUSED' ? 'Recording resumed' : 'Recording started';
    case 'paused':
      return 'Recording paused';
    case 'stopped':
      return 'Recording stopped';
    case 'transcript_final':
      return 'Transcript finalized';
    case 'processing_changed':
      return processingChangeText(frame);
    case 'approved':
      return 'Approved';
    case 'closed':
      return 'Closed';
    case 'reopened':
      return 'Reopened';
    case 'capture_taken_over':
      return 'Capture taken over';
    case 'capture_released':
      return 'Capture released';
    default:
      return 'Updated';
  }
}

/** Time in a state: `18:05`, then `1 h 0 min`. */
export function formatStateDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Time since a signal: `8 s`, `3 min`, `1 h`. */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}

const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** A wall-clock time to the second: `14:29:12`. */
export function formatClock(value: number | string): string {
  return clockFormat.format(new Date(value));
}
