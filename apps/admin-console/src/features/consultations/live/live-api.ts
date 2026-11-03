'use client';

import {
  CONSULTATION_LIVE_FORBIDDEN_CODE,
  CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
  CONSULTATION_LIVE_TICKET_NAMESPACE,
  CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE,
  type ConsultationLiveList,
  type ConsultationLiveStreamFrame,
  type ConsultationLiveTranscriptFrame,
} from '@arcaai/types';
import { GatewayError, getJson } from '@/shared/api';
import { consultationKeys } from '../api';

export const LIVE_EVENTS_PATH = 'admin/consultations/live/events';
export const liveEventsScope = (tenantId: string) => `${CONSULTATION_LIVE_TICKET_NAMESPACE}:${tenantId}`;
export const liveTranscriptPath = (consultationId: string) => `admin/consultations/${encodeURIComponent(consultationId)}/transcript/live`;
export const liveTranscriptScope = (consultationId: string) => `${CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE}:${consultationId}`;

export const liveListKey = (tenantId: string | null) => [...consultationKeys.root, 'live', tenantId ?? ''] as const;

/** One audited read, with counts only. */
export function getLiveList(): Promise<ConsultationLiveList> {
  return getJson('admin/consultations/live');
}

export type LiveRefusal = 'forbidden' | 'no-tenant';

/** The gateway's two refusals. A 400 for anything else is an ordinary error. */
export function liveRefusalOf(error: unknown): LiveRefusal | null {
  if (!(error instanceof GatewayError)) return null;
  const code = (error.details as { code?: unknown } | undefined)?.code;
  if (error.status === 403 || code === CONSULTATION_LIVE_FORBIDDEN_CODE) return 'forbidden';
  if (code === CONSULTATION_LIVE_TENANT_REQUIRED_CODE) return 'no-tenant';
  return null;
}

function parseJson(data: string): { type?: unknown; seq?: unknown; consultationId?: unknown } | null {
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/** A frame to act on, or null for anything unreadable. A heartbeat with no `seq` says nothing. */
export function parseLiveFrame(data: string): ConsultationLiveStreamFrame | null {
  const frame = parseJson(data);
  if (typeof frame?.seq !== 'number') return null;
  if (frame.type === 'resync' || frame.type === 'heartbeat' || typeof frame.consultationId === 'string') return frame as ConsultationLiveStreamFrame;
  return null;
}

export function parseLiveTranscriptFrame(data: string): ConsultationLiveTranscriptFrame | null {
  return parseJson(data) as ConsultationLiveTranscriptFrame | null;
}
