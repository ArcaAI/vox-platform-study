'use client';

/** TASK-1114 W2 — queries the task panels own (keys are local: nothing else reads them). */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getAgentTranscriptionJob, TERMINAL_TRANSCRIPTION_STATUSES } from '../../api';
import { getLanguageModes, getTranscriptionJobDetail } from './api';

export const taskPanelKeys = {
  languageModes: (agentSlug: string | null) => ['agents', 'task-panels', 'language-modes', agentSlug ?? ''] as const,
  job: (jobId: string) => ['agents', 'task-panels', 'transcription-job', jobId] as const,
  detail: (jobId: string, reveal: boolean) => ['agents', 'task-panels', 'transcription-detail', jobId, reveal] as const,
};

/** The backend catalogue; judged against the agent's chain only for a published slug (a draft's is not resolvable). */
export function useLanguageModes(agentSlug: string | null) {
  return useQuery({
    queryKey: taskPanelKeys.languageModes(agentSlug),
    queryFn: () => getLanguageModes(agentSlug ?? undefined),
    staleTime: 5 * 60_000,
  });
}

/** The transcription job, polled every 1.5 s until it is terminal. */
export function useTranscriptionJobPoll(jobId: string | null) {
  return useQuery({
    queryKey: taskPanelKeys.job(jobId ?? ''),
    queryFn: () => getAgentTranscriptionJob(jobId as string),
    enabled: !!jobId,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && TERMINAL_TRANSCRIPTION_STATUSES.includes(query.state.data.status) ? false : 1500),
  });
}

/** The admin detail of a SETTLED job. `reveal` is only ever set after an explicit Reveal (it is audited). */
export function useTranscriptionJobDetail(jobId: string | null, settled: boolean, reveal: boolean) {
  return useQuery({
    queryKey: taskPanelKeys.detail(jobId ?? '', reveal),
    queryFn: () => getTranscriptionJobDetail(jobId as string, reveal),
    enabled: !!jobId && settled,
    staleTime: Number.POSITIVE_INFINITY,
    // Reveal / Hide swaps the key: keep the transcript on screen while the other view loads.
    placeholderData: keepPreviousData,
  });
}
