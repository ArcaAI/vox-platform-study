'use client';

/**
 * TASK-1143 — the admin read plane behind the session detail: recording, transcript, attachments,
 * recaps and note provenance. All reads go through the BFF proxy, and every one writes an audit row,
 * so nothing here refetches on its own and nothing is read before a screen shows it.
 */

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  AdminConsultationAttachment,
  AdminConsultationAttachmentDetail,
  AdminNoteProvenance,
  ConsultationRecording,
  ConsultationTranscriptPage,
  ConsultationTranscriptSegment,
  EncounterRecap,
} from '@arcaai/types';
import { GatewayError, getJson } from '@/shared/api';
import { consultationKeys } from './keys';

const base = (id: string) => `admin/consultations/${encodeURIComponent(id)}`;

/** The route's page and `seqs` ceiling. */
export const TRANSCRIPT_PAGE_MAX = 50;

export interface TranscriptQuery {
  cursor?: string;
  limit?: number;
  encounterSeq?: number;
  seqs?: readonly number[];
}

export function getConsultationRecording(id: string, options: { resign?: boolean } = {}): Promise<ConsultationRecording> {
  return getJson(`${base(id)}/recording`, { resign: options.resign ? true : undefined });
}

export function getConsultationTranscript(id: string, query: TranscriptQuery = {}): Promise<ConsultationTranscriptPage> {
  const { seqs, ...rest } = query;
  return getJson(`${base(id)}/transcript`, { ...rest, seqs: seqs && seqs.length > 0 ? seqs.join(',') : undefined });
}

export function listAttachments(id: string): Promise<AdminConsultationAttachment[]> {
  return getJson(`${base(id)}/attachments`);
}

export function getAttachment(id: string, attachmentId: string): Promise<AdminConsultationAttachmentDetail> {
  return getJson(`${base(id)}/attachments/${encodeURIComponent(attachmentId)}`);
}

export function getEncounterRecap(id: string, seq: number): Promise<EncounterRecap> {
  return getJson(`${base(id)}/encounters/${seq}/recap`);
}

export function getNoteProvenance(id: string, noteId: string): Promise<AdminNoteProvenance> {
  return getJson(`${base(id)}/notes/${encodeURIComponent(noteId)}/provenance`);
}

/** Distinct segment numbers, ascending, in reads the route accepts. */
export function chunkSegmentSeqs(seqs: readonly number[]): number[][] {
  const distinct = [...new Set(seqs)].sort((a, b) => a - b);
  const chunks: number[][] = [];
  for (let start = 0; start < distinct.length; start += TRANSCRIPT_PAGE_MAX) chunks.push(distinct.slice(start, start + TRANSCRIPT_PAGE_MAX));
  return chunks;
}

export async function getTranscriptSegmentsBySeq(id: string, seqs: readonly number[]): Promise<ConsultationTranscriptSegment[]> {
  const pages = await Promise.all(chunkSegmentSeqs(seqs).map((chunk) => getConsultationTranscript(id, { seqs: chunk, limit: TRANSCRIPT_PAGE_MAX })));
  return pages.flatMap((page) => page.items);
}

/** On this route a 404 is the "no audio was stored" answer: the consultation itself has already loaded. */
export function isRecordingNotReady(error: unknown): boolean {
  return error instanceof GatewayError && error.status === 404;
}

/** The audio existed, and retention has removed it. */
export function isRecordingExpired(error: unknown): boolean {
  return error instanceof GatewayError && error.status === 410;
}

/** One read per consultation view: a new link comes from re-signing, never from a background refetch. */
export function useConsultationRecording(id: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: consultationKeys.recording(id),
    queryFn: () => getConsultationRecording(id),
    enabled: !!id && options.enabled !== false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnReconnect: false,
  });
}

/** A page at a time, in capture order. The text is encrypted at rest, so search runs over these pages. */
export function useConsultationTranscript(id: string, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: consultationKeys.transcript(id),
    queryFn: ({ pageParam }) => getConsultationTranscript(id, { cursor: pageParam, limit: TRANSCRIPT_PAGE_MAX }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore && page.nextCursor ? page.nextCursor : undefined),
    enabled: !!id && options.enabled !== false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnReconnect: false,
  });
}

/** Resolves a note's `[S7 E1]` labels to their segments. */
export function useTranscriptSegmentsBySeq(id: string, seqs: readonly number[]) {
  const distinct = chunkSegmentSeqs(seqs).flat();
  return useQuery({
    queryKey: consultationKeys.transcriptSeqs(id, distinct),
    queryFn: () => getTranscriptSegmentsBySeq(id, distinct),
    enabled: !!id && distinct.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useConsultationAttachments(id: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: consultationKeys.attachments(id),
    queryFn: () => listAttachments(id),
    enabled: !!id && options.enabled !== false,
  });
}

/**
 * Opening a file is audited and hands out a link, so this reads only for the file a person selected,
 * and reads again every time it is opened: an open served from a cache would leave no audit row.
 */
export function useConsultationAttachment(id: string, attachmentId: string | null) {
  return useQuery({
    queryKey: consultationKeys.attachment(id, attachmentId ?? ''),
    queryFn: () => getAttachment(id, attachmentId ?? ''),
    enabled: !!id && attachmentId !== null,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function useEncounterRecap(id: string, seq: number | null) {
  return useQuery({
    queryKey: consultationKeys.encounterRecap(id, seq ?? 0),
    queryFn: () => getEncounterRecap(id, seq ?? 0),
    enabled: !!id && seq !== null,
  });
}

export function useNoteProvenance(id: string, noteId: string | null) {
  return useQuery({
    queryKey: consultationKeys.noteProvenance(id, noteId ?? ''),
    queryFn: () => getNoteProvenance(id, noteId ?? ''),
    enabled: !!id && noteId !== null,
  });
}
