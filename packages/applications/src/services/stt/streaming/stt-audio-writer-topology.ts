/**
 * TASK-1184 W2c (OD-9, E-2) — which audio-writer topology the bridge builds, and which pool
 * connection a session writes on.
 *
 * Read ONCE, when the bridge connects (the writers are long-lived connections, not per-call
 * clients), from the SYSTEM-tier settings cache. A missing, unknown or out-of-range value is the
 * code default: `single`, today's one connection.
 */
import type { IAppSettingsService } from '../../baseServices/_meta/appSettings/IAppSettingsService';
import {
  STT_AUDIO_WRITER_DEFAULTS,
  STT_AUDIO_WRITER_MODE_KEY,
  STT_AUDIO_WRITER_MODES,
  STT_AUDIO_WRITER_POOL_SIZE_KEY,
  audioWriterPoolSizeProblem,
  type SttAudioWriterMode,
} from '../../settings-registry/descriptors/stt-gateway.descriptors';

export interface AudioWriterTopology {
  mode: SttAudioWriterMode;
  /** Writer connections to open: 1 for `single` / `autopipeline`, the pool size for `pool`. */
  connections: number;
}

type SettingsReader = Pick<IAppSettingsService, 'hasSetting' | 'getValueWithDefault'>;

function read(settings: SettingsReader | undefined, key: string, fallback: unknown): unknown {
  if (!settings?.hasSetting(key)) return fallback;
  return settings.getValueWithDefault<unknown>(key, fallback);
}

export function resolveAudioWriterTopology(settings: SettingsReader | undefined): AudioWriterTopology {
  const storedMode = read(settings, STT_AUDIO_WRITER_MODE_KEY, STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_MODE_KEY]);
  const mode: SttAudioWriterMode =
    typeof storedMode === 'string' && (STT_AUDIO_WRITER_MODES as readonly string[]).includes(storedMode)
      ? (storedMode as SttAudioWriterMode)
      : STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_MODE_KEY];
  if (mode !== 'pool') return { mode, connections: 1 };
  const fallback = STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_POOL_SIZE_KEY];
  const storedSize = read(settings, STT_AUDIO_WRITER_POOL_SIZE_KEY, fallback);
  return { mode, connections: audioWriterPoolSizeProblem(storedSize) ? fallback : (storedSize as number) };
}

/**
 * The pool connection a session writes on: FNV-1a (32-bit) of its id, modulo the pool. Stable for
 * the life of the process and the same on every pod, so all of a session's XADDs (and its control
 * commands) go out FIFO on one socket — the per-session order the ack tracker relies on.
 */
export function audioWriterIndexFor(sessionId: string, writerCount: number): number {
  if (writerCount <= 1) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < sessionId.length; i++) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % writerCount;
}
