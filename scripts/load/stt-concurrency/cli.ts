/** Arguments and environment. Credentials come from the environment only: argv is visible in `ps`. */
import { parseArgs } from 'node:util';

export class UsageError extends Error {}

export const USAGE = `Usage: pnpm load:stt-concurrency --audio-dir <dir> [options]

  --audio-dir <dir>         Directory of 16 kHz mono PCM16 WAV files (required)
  --sweep <list>            Comma list of N, run one at a time (default 1,8,16,32,64,100,130)
  --n <N>                   One step. Not with --sweep
  --duration-s <s>          Audio per session per step (default 600)
  --stagger-ms <ms>         Gap between session starts (default 250)
  --frame-ms <ms>           Audio per frame (default 80)
  --cooldown-s <s>          Pause between steps (default 30)
  --max-wall-s <s>          Hard limit on the whole run (default: computed from the plan)
  --connect-timeout-s <s>   Handshake limit per session (default 30)
  --ready-timeout-s <s>     Wait for the ready frame (default 30)
  --finalize-timeout-s <s>  Wait for the tail after end of audio (default 120)
  --close-timeout-s <s>     Wait for the socket to report its close (default 5)
  --out <dir>               Report directory (default scripts/load/stt-concurrency/results/<timestamp>)

Environment:
  HOPE_API_URL              Gateway origin (required)
  One credential, exactly:
    HOPE_API_KEY            (optional HOPE_TENANT_ID, super-admin keys only)
    HOPE_SVC_CLIENT_ID + HOPE_SVC_CLIENT_SECRET (optional HOPE_SVC_WORKING_TENANT_ID)
    HOPE_BEARER_TOKEN       A user JWT. It must outlive the run
  HOPE_STT_AGENT_SLUG       Published speech-to-text agent. Unset: the tenant's assignment decides
  HOPE_STT_LANGUAGE_MODE    Language mode, e.g. ml-en. Unset: the server resolves it`;

export interface CliOptions {
  audioDir: string;
  steps: number[];
  durationSec: number;
  staggerMs: number;
  frameMs: number;
  cooldownSec: number;
  maxWallSec: number;
  connectTimeoutSec: number;
  readyTimeoutSec: number;
  finalizeTimeoutSec: number;
  closeTimeoutSec: number;
  outDir: string | null;
  help: boolean;
}

const DEFAULT_LADDER = [1, 8, 16, 32, 64, 100, 130];
/** Slack on the computed limit, for session creates and steps starting. */
const WALL_SLACK_SEC = 60;

function positive(name: string, raw: string | undefined, fallback: number, { allowZero = false } = {}): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || (value === 0 && !allowZero)) throw new UsageError(`--${name} must be a positive number`);
  return value;
}

function parseSteps(raw: string): number[] {
  const steps = raw.split(',').map((part) => Number(part.trim()));
  if (steps.length === 0 || steps.some((n) => !Number.isInteger(n) || n < 1))
    throw new UsageError('--sweep and --n take whole numbers of at least 1');
  return steps;
}

/** Long enough for every step to run its audio and finish its tail, with nothing to spare beyond the slack. */
export function defaultMaxWallSec(
  options: Pick<
    CliOptions,
    'steps' | 'durationSec' | 'staggerMs' | 'cooldownSec' | 'connectTimeoutSec' | 'readyTimeoutSec' | 'finalizeTimeoutSec' | 'closeTimeoutSec'
  >,
): number {
  const perSession = options.durationSec + options.connectTimeoutSec + options.readyTimeoutSec + options.finalizeTimeoutSec + options.closeTimeoutSec;
  const steps = options.steps.reduce((sum, n) => sum + perSession + (n * options.staggerMs) / 1000, 0);
  return Math.ceil(steps + options.cooldownSec * (options.steps.length - 1) + WALL_SLACK_SEC);
}

export function parseCli(argv: readonly string[]): CliOptions {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : [...argv],
      options: {
        'audio-dir': { type: 'string' },
        sweep: { type: 'string' },
        n: { type: 'string' },
        'duration-s': { type: 'string' },
        'stagger-ms': { type: 'string' },
        'frame-ms': { type: 'string' },
        'cooldown-s': { type: 'string' },
        'max-wall-s': { type: 'string' },
        'connect-timeout-s': { type: 'string' },
        'ready-timeout-s': { type: 'string' },
        'finalize-timeout-s': { type: 'string' },
        'close-timeout-s': { type: 'string' },
        out: { type: 'string' },
        help: { type: 'boolean' },
      },
    }));
  } catch (error) {
    throw new UsageError((error as Error).message);
  }

  const help = values.help ?? false;
  const audioDir = values['audio-dir'];
  if (!audioDir && !help) throw new UsageError('--audio-dir is required');
  if (values.n !== undefined && values.sweep !== undefined) throw new UsageError('--n and --sweep are alternatives');

  const frameMs = positive('frame-ms', values['frame-ms'], 80);
  if (!Number.isInteger(frameMs) || frameMs < 10 || frameMs > 1000) throw new UsageError('--frame-ms must be a whole number from 10 to 1000');

  const base = {
    steps: values.n !== undefined ? parseSteps(values.n) : values.sweep !== undefined ? parseSteps(values.sweep) : DEFAULT_LADDER,
    durationSec: positive('duration-s', values['duration-s'], 600),
    staggerMs: positive('stagger-ms', values['stagger-ms'], 250, { allowZero: true }),
    cooldownSec: positive('cooldown-s', values['cooldown-s'], 30, { allowZero: true }),
    connectTimeoutSec: positive('connect-timeout-s', values['connect-timeout-s'], 30),
    readyTimeoutSec: positive('ready-timeout-s', values['ready-timeout-s'], 30),
    finalizeTimeoutSec: positive('finalize-timeout-s', values['finalize-timeout-s'], 120),
    closeTimeoutSec: positive('close-timeout-s', values['close-timeout-s'], 5),
  };
  return {
    ...base,
    audioDir: audioDir ?? '',
    frameMs,
    maxWallSec: positive('max-wall-s', values['max-wall-s'], defaultMaxWallSec(base)),
    outDir: values.out ?? null,
    help,
  };
}

export interface Credentials {
  baseUrl: string;
  apiKey?: string;
  serviceAccount?: { clientId: string; clientSecret: string; workingTenantId?: string };
  bearerToken?: string;
  tenantId?: string;
  agentSlug?: string;
  languageMode?: string;
}

/** Names variables in its errors, and never a value. */
export function readCredentials(env: Readonly<Record<string, string | undefined>>): Credentials {
  const baseUrl = env.HOPE_API_URL;
  if (!baseUrl) throw new UsageError('HOPE_API_URL is required');

  const { HOPE_API_KEY: apiKey, HOPE_BEARER_TOKEN: bearerToken, HOPE_SVC_CLIENT_ID: clientId, HOPE_SVC_CLIENT_SECRET: clientSecret } = env;
  if (Boolean(clientId) !== Boolean(clientSecret)) throw new UsageError('HOPE_SVC_CLIENT_ID and HOPE_SVC_CLIENT_SECRET go together');
  const classes = [apiKey, bearerToken, clientId].filter(Boolean).length;
  if (classes !== 1) {
    throw new UsageError('Set exactly one credential: HOPE_API_KEY, or HOPE_SVC_CLIENT_ID with HOPE_SVC_CLIENT_SECRET, or HOPE_BEARER_TOKEN');
  }

  const credentials: Credentials = { baseUrl };
  if (apiKey) credentials.apiKey = apiKey;
  if (bearerToken) credentials.bearerToken = bearerToken;
  if (clientId && clientSecret) {
    credentials.serviceAccount = { clientId, clientSecret };
    if (env.HOPE_SVC_WORKING_TENANT_ID) credentials.serviceAccount.workingTenantId = env.HOPE_SVC_WORKING_TENANT_ID;
  } else if (env.HOPE_TENANT_ID) {
    credentials.tenantId = env.HOPE_TENANT_ID;
  }
  if (env.HOPE_STT_AGENT_SLUG) credentials.agentSlug = env.HOPE_STT_AGENT_SLUG;
  if (env.HOPE_STT_LANGUAGE_MODE) credentials.languageMode = env.HOPE_STT_LANGUAGE_MODE;
  return credentials;
}
