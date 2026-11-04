/**
 * TASK-1098 W0.1 — N concurrent realtime STT sessions through `RealtimeSttSocket`, each replaying WAVs at real time.
 * See README.md for the command. Exit codes: 0 finished, 1 driver failure, 2 usage, 3 hard limit, 4 a session could
 * not be confirmed ended, 130 interrupted.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCli, readCredentials, USAGE, UsageError, type CliOptions, type Credentials } from './cli';
import { installWebSocketProbe } from './probe';
import { renderMarkdown, type StepReport } from './report';
import { registerSecrets, scrub } from './scrub';
import type { SessionApi } from './session';
import { runSweep } from './sweep';
import { parseWav, SAMPLE_RATE_HZ, sliceFrames } from './wav';

type VoxNode = typeof import('../../../packages/vox-node/dist/index.mjs');
type CreateRequest = Parameters<InstanceType<VoxNode['HopeClient']>['stt']['createStreamSession']>[0];

/** A create and a delete at the request timeout, plus the socket close. */
const REQUEST_TIMEOUT_MS = 30_000;
const TEARDOWN_BUDGET_MS = 2 * REQUEST_TIMEOUT_MS + 15_000;
const SIGNAL_REPEAT_WINDOW_MS = 2_000;

const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

function loadLibraries(audioDir: string, frameMs: number) {
  const names = readdirSync(audioDir)
    .filter((name) => name.toLowerCase().endsWith('.wav'))
    .sort();
  if (names.length === 0) throw new UsageError(`No .wav files in ${audioDir}`);
  const files = names.map((name) => {
    try {
      const wav = parseWav(readFileSync(join(audioDir, name)));
      return { name, durationSec: wav.durationSec, frames: sliceFrames(wav.pcm, frameMs) };
    } catch (error) {
      throw new UsageError(`${name}: ${(error as Error).message}`);
    }
  });
  return { files: files.map(({ name, durationSec }) => ({ name, durationSec })), libraries: files.map((file) => file.frames) };
}

async function loadVoxNode(): Promise<VoxNode> {
  try {
    return await import('../../../packages/vox-node/dist/index.mjs');
  } catch (error) {
    throw new UsageError(`@arcaai/vox-node is not built. Run: pnpm exec turbo run build --filter=@arcaai/vox-node (${(error as Error).message})`);
  }
}

function buildApi(vox: VoxNode, credentials: Credentials): SessionApi {
  const { bearerToken } = credentials;
  const hope = new vox.HopeClient({
    baseUrl: credentials.baseUrl,
    timeout: REQUEST_TIMEOUT_MS,
    // A retry would hide the failure this tool exists to count.
    maxRetries: 0,
    ...(credentials.apiKey ? { apiKey: credentials.apiKey } : {}),
    ...(credentials.serviceAccount ? { serviceAccount: credentials.serviceAccount } : {}),
    ...(credentials.tenantId ? { tenantId: credentials.tenantId } : {}),
    ...(bearerToken
      ? {
          fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('Authorization', `Bearer ${bearerToken}`);
            return fetch(input, { ...init, headers });
          },
        }
      : {}),
  });
  const probes = installWebSocketProbe();
  const request = {
    sampleRate: SAMPLE_RATE_HZ,
    ...(credentials.agentSlug ? { agentSlug: credentials.agentSlug } : {}),
    ...(credentials.languageMode ? { languageMode: credentials.languageMode } : {}),
  } as CreateRequest;

  return {
    async open() {
      const session = await hope.stt.createStreamSession(request);
      return {
        sessionId: session.sessionId,
        // A drop must count as a loss, so the SDK's automatic resume stays off.
        socket: hope.stt.socket(session, { autoResume: false }),
        probe: probes.forSession(session.sessionId),
        ...(session.agentSlug ? { agentSlug: session.agentSlug } : {}),
        ...(session.activeEngine ? { activeEngine: session.activeEngine } : {}),
        maxConcurrent: session.maxConcurrent,
      };
    },
    remove: (sessionId) => hope.stt.closeStreamSession(sessionId),
  };
}

function writeReports(outDir: string, meta: Record<string, unknown>, steps: readonly StepReport[], stoppedBy: string | null): void {
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify({ ...meta, stoppedBy, steps }, null, 2)}\n`);
  writeFileSync(join(outDir, 'report.md'), `${renderMarkdown(steps)}\n`);
}

function exitCodeFor(stoppedBy: string | null, steps: readonly StepReport[]): number {
  if (stoppedBy === 'driver-failure') return 1;
  if (steps.some((step) => step.teardownFailures.length > 0)) return 4;
  if (stoppedBy === 'hard-limit') return 3;
  if (stoppedBy === 'interrupted') return 130;
  return 0;
}

async function main(options: CliOptions): Promise<number> {
  const credentials = readCredentials(process.env);
  registerSecrets([credentials.apiKey, credentials.bearerToken, credentials.serviceAccount?.clientSecret]);
  const { files, libraries } = loadLibraries(options.audioDir, options.frameMs);
  const vox = await loadVoxNode();
  const api = buildApi(vox, credentials);

  const startedAt = new Date().toISOString();
  const outDir = resolve(options.outDir ?? join('scripts/load/stt-concurrency/results', startedAt.replaceAll(/[:.]/g, '-')));
  mkdirSync(outDir, { recursive: true });
  const meta = {
    startedAt,
    apiOrigin: new URL(credentials.baseUrl).origin,
    agentSlugRequested: credentials.agentSlug ?? null,
    languageModeRequested: credentials.languageMode ?? null,
    options: { ...options, help: undefined },
    audioFiles: files,
  };

  const controller = new AbortController();
  let firstSignalAt: number | null = null;
  const onSignal = (name: string) => {
    if (firstSignalAt !== null) {
      // One Ctrl-C reaches the whole process group, so pnpm and tsx can relay it here again. Only a later press counts.
      if (performance.now() - firstSignalAt < SIGNAL_REPEAT_WINDOW_MS) return;
      console.error(`${name} again: exiting now. Sessions not yet ended stay open until the gateway times them out.`);
      process.exit(130);
    }
    firstSignalAt = performance.now();
    log(`${name}: ending every open session. Press again to exit at once.`);
    controller.abort('interrupted');
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  const onFailure = (error: unknown) => {
    console.error(`Driver failure: ${scrub(String(error))}`);
    controller.abort('driver-failure');
  };
  process.on('uncaughtException', onFailure);
  process.on('unhandledRejection', onFailure);

  log(
    `Sweep ${options.steps.join(',')} against ${meta.apiOrigin}: ${options.durationSec} s per session, ${files.length} audio files, hard limit ${options.maxWallSec} s`,
  );
  log(`Reports: ${outDir}`);

  const result = await runSweep(
    {
      steps: options.steps,
      durationSec: options.durationSec,
      frameMs: options.frameMs,
      staggerMs: options.staggerMs,
      cooldownMs: options.cooldownSec * 1000,
      maxWallMs: options.maxWallSec * 1000,
      connectTimeoutMs: options.connectTimeoutSec * 1000,
      readyTimeoutMs: options.readyTimeoutSec * 1000,
      finalizeTimeoutMs: options.finalizeTimeoutSec * 1000,
      closeTimeoutMs: options.closeTimeoutSec * 1000,
      teardownBudgetMs: TEARDOWN_BUDGET_MS,
      libraries,
    },
    api,
    controller,
    async (steps) => {
      writeReports(outDir, meta, steps, null);
      const step = steps.at(-1);
      if (step)
        log(
          `N=${step.n}: started ${step.sessionsStarted}, not started ${step.sessionsNotStarted}, lost ${step.sessionsLost}, aborted ${step.sessionsAborted}`,
        );
    },
  );

  writeReports(outDir, meta, result.steps, result.stoppedBy);
  console.log(`\n${renderMarkdown(result.steps)}\n`);
  if (result.stoppedBy) log(`Stopped early: ${result.stoppedBy}`);
  return exitCodeFor(result.stoppedBy, result.steps);
}

let options: CliOptions;
try {
  options = parseCli(process.argv.slice(2));
} catch (error) {
  console.error(`${scrub((error as Error).message)}\n\n${USAGE}`);
  process.exit(2);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

main(options).then(
  // Explicit: a timer the SDK left running must not hold the process open past the report.
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(scrub(error instanceof Error ? error.message : String(error)));
    if (error instanceof UsageError) console.error(`\n${USAGE}`);
    process.exit(error instanceof UsageError ? 2 : 1);
  },
);
