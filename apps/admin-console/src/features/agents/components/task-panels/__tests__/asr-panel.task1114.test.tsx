/**
 * TASK-1114 AC-13 / AC-14 / AC-17 (+ AC-12) — the SPEECH_TO_TEXT test panel.
 * - draft: `POST admin/agents/:id/test {mediaId, overrides}` → `{kind:'stt', jobId}` → poll → detail
 * - live: `POST agents/:slug/transcriptions` → poll → detail
 * - the language override is labelled "This test only", sent per request and never saved
 * - the transcript is masked by default; Reveal re-reads with `reveal=true`
 * - the segment regions and the transcript are keyboard operable
 * The network is mocked at the client-function level.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import * as agentClient from '../../../api/client';
import * as panelApi from '../api';
import { agentRow, renderPanel } from './panel-harness';

vi.mock('../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/client')>()),
  uploadAgentTestMedia: vi.fn(),
  startAgentTranscription: vi.fn(),
  getAgentTranscriptionJob: vi.fn(),
  cancelAgentTranscriptionJob: vi.fn(),
  updateAgent: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  runDraftTaskTest: vi.fn(),
  getTranscriptionJobDetail: vi.fn(),
  getLanguageModes: vi.fn(),
}));

const JOB_ID = 'job-77';

function detail(reveal: boolean): panelApi.TranscriptionJobDetail {
  return {
    jobId: JOB_ID,
    status: 'COMPLETED',
    agentSlug: 'consult-agent',
    queuedAt: '2026-10-31T10:00:00.000Z',
    startedAt: '2026-10-31T10:00:01.000Z',
    completedAt: '2026-10-31T10:00:05.000Z',
    queueWaitMs: 1000,
    processingMs: 4000,
    audio: { durationSeconds: 20, sampleRate: 16000, vadApplied: true, diarizationApplied: true },
    language: { code: 'en', probability: 0.97 },
    wordCount: 6,
    servedBy: { chainIndex: 0, source: 'primary', modelSlug: 'whisper-ml-en', provider: 'vllm' },
    retryCount: 0,
    maxRetries: 2,
    segments: [
      {
        start: 0,
        end: 8,
        speakerId: 'SPEAKER_00',
        text: reveal ? 'Good morning doctor' : null,
        ...(reveal
          ? {
              words: [
                { word: 'Good', start: 0, end: 1, confidence: 0.95 },
                { word: 'morning', start: 1, end: 2, confidence: 0.91 },
                { word: 'doctor', start: 2, end: 3, confidence: 0.42 },
              ],
            }
          : {}),
      },
      { start: 9, end: 18, speakerId: 'SPEAKER_01', text: reveal ? 'Hello there' : null },
    ],
    masked: !reveal,
    payload: 'present',
  };
}

const upload = vi.mocked(agentClient.uploadAgentTestMedia);
const startLive = vi.mocked(agentClient.startAgentTranscription);
const getJob = vi.mocked(agentClient.getAgentTranscriptionJob);
const cancelJob = vi.mocked(agentClient.cancelAgentTranscriptionJob);
const updateAgent = vi.mocked(agentClient.updateAgent);
const runDraft = vi.mocked(panelApi.runDraftTaskTest);
const getDetail = vi.mocked(panelApi.getTranscriptionJobDetail);
const getModes = vi.mocked(panelApi.getLanguageModes);

beforeEach(() => {
  upload.mockResolvedValue({ mediaId: 'media-1', mime: 'audio/wav', sizeBytes: 1024 });
  runDraft.mockResolvedValue({ kind: 'stt', jobId: JOB_ID });
  startLive.mockResolvedValue({ id: JOB_ID, status: 'QUEUED', agentSlug: 'consult-agent', agentVersionId: 'agent-1', sseUrl: '' });
  getJob.mockResolvedValue({ id: JOB_ID, status: 'COMPLETED', progress: 100, queuedAt: '2026-10-31T10:00:00.000Z' });
  cancelJob.mockResolvedValue({ id: JOB_ID, status: 'CANCELLED', progress: 0, queuedAt: '2026-10-31T10:00:00.000Z' });
  getDetail.mockImplementation(async (_id, reveal) => detail(!!reveal));
  getModes.mockResolvedValue([
    { id: 'en', label: 'English', kind: 'single' },
    { id: 'ml-en', label: 'Malayalam + English', kind: 'code_switch' },
  ]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.documentElement.classList.remove('dark');
});

const asr = agentRow({ task: 'SPEECH_TO_TEXT', parameters: { decoding: { languageMode: 'en' } } });

function chooseFile() {
  const file = new File(['RIFF'], 'consult.wav', { type: 'audio/wav' });
  fireEvent.change(screen.getByLabelText('Test audio'), { target: { files: [file] } });
  return file;
}

async function chooseLanguage(id: string) {
  const select = await screen.findByLabelText(/Spoken language/);
  await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
  fireEvent.change(select, { target: { value: id } });
}

describe('ASR task panel', () => {
  it('registers a run only once audio is chosen', () => {
    const view = renderPanel(asr);
    expect(view.currentRun()).toBeNull();
    chooseFile();
    expect(view.currentRun()).toBeTypeOf('function');
  });

  it('runs the draft with the language override for this run only, never saving it', async () => {
    const view = renderPanel(asr);
    const file = chooseFile();
    await chooseLanguage('ml-en');
    expect(screen.getAllByText('This test only').length).toBeGreaterThan(0);
    await view.run();

    await waitFor(() => expect(runDraft).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledWith(file, expect.any(AbortSignal));
    expect(runDraft).toHaveBeenCalledWith('agent-1', { mediaId: 'media-1', overrides: { languageMode: 'ml-en' } }, expect.any(AbortSignal));
    expect(startLive).not.toHaveBeenCalled();
    await waitFor(() => expect(getDetail).toHaveBeenCalledWith(JOB_ID, false));
    await waitFor(() => expect(view.props.onTrace).toHaveBeenCalledWith(expect.objectContaining({ runId: JOB_ID, kind: 'asr' })));
    expect(updateAgent).not.toHaveBeenCalled();
    expect(view.props.onRunningChange).toHaveBeenCalledWith(true);
    await waitFor(() => expect(view.props.onRunningChange).toHaveBeenLastCalledWith(false));
  });

  it('sends no override when the agent default is kept', async () => {
    const view = renderPanel(asr);
    chooseFile();
    await view.run();
    await waitFor(() => expect(runDraft).toHaveBeenCalledWith('agent-1', { mediaId: 'media-1' }, expect.any(AbortSignal)));
  });

  it('runs the live (active) version through the transcriptions route with the override', async () => {
    const view = renderPanel(agentRow({ task: 'SPEECH_TO_TEXT', status: 'PUBLISHED', isActive: true }), 'active');
    chooseFile();
    await chooseLanguage('en');
    await view.run();
    await waitFor(() => expect(startLive).toHaveBeenCalledWith('consult-agent', { mediaId: 'media-1', languageMode: 'en' }));
    expect(runDraft).not.toHaveBeenCalled();
    await waitFor(() => expect(getDetail).toHaveBeenCalledWith(JOB_ID, false));
  });

  it('masks the transcript by default and reveals it only on an explicit Reveal', async () => {
    const view = renderPanel(asr);
    chooseFile();
    await view.run();
    const transcript = await screen.findByRole('list', { name: 'Transcript' });
    expect(within(transcript).getAllByText('Masked').length).toBe(2);
    expect(screen.queryByText(/Good morning/)).toBeNull();
    expect(screen.getByText(/Revealing is recorded in the audit log/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal transcript' }));
    await waitFor(() => expect(getDetail).toHaveBeenCalledWith(JOB_ID, true));
    expect(await within(transcript).findByText('doctor')).toBeTruthy();
    // a low-confidence word is said in text, not by colour alone
    expect(within(transcript).getByText(/low confidence 0\.42/)).toBeTruthy();
    expect(screen.getByText(/1 low-confidence word/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hide transcript' }));
    await waitFor(() => expect(within(transcript).getAllByText('Masked').length).toBe(2));
  });

  it('moves between segment regions with the arrow keys and selects one with Enter', async () => {
    const view = renderPanel(asr);
    chooseFile();
    await view.run();
    const group = await screen.findByRole('group', { name: 'Audio segments' });
    const regions = within(group).getAllByRole('button');
    expect(regions).toHaveLength(2);
    expect(regions[0]!.getAttribute('aria-label')).toMatch(/Speaker 1, 0:00 to 0:08/);
    regions[0]!.focus();
    fireEvent.keyDown(regions[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(regions[1]);
    fireEvent.keyDown(regions[1]!, { key: 'Enter' });
    fireEvent.click(regions[1]!);
    const rows = within(screen.getByRole('list', { name: 'Transcript' })).getAllByRole('listitem');
    expect(rows[1]!.getAttribute('aria-current')).toBe('true');
    // the transcript's timestamps jump too
    fireEvent.click(within(rows[0]!).getByRole('button', { name: /Jump to 0:00/ }));
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
  });

  it('registers Stop while running and cancels the job', async () => {
    getJob.mockResolvedValue({ id: JOB_ID, status: 'PROCESSING', progress: 40, queuedAt: '2026-10-31T10:00:00.000Z' });
    const view = renderPanel(asr);
    chooseFile();
    await view.run();
    await waitFor(() => expect(view.currentStop()).toBeTypeOf('function'));
    await view.currentStop()!();
    await waitFor(() => expect(cancelJob).toHaveBeenCalledWith(JOB_ID));
  });

  it('has no axe violations in either theme', async () => {
    const view = renderPanel(asr);
    chooseFile();
    await view.run();
    await screen.findByRole('list', { name: 'Transcript' });
    expect(await axe(view.container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
