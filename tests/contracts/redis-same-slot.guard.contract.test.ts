import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// Relative source imports: this top-level `tests/` tree has no package.json of its own.
import { runStreamKeys } from '../../packages/async-contract/src/run-protocol';
import { assertSameSlot } from '../../packages/applications/src/services/baseServices/redis/connection/redis-slot';
import { REFRESH_TOKEN_KEYS } from '../../packages/applications/src/services/auth/refresh-token.service';
import {
  liveReplayKey,
  liveSeqKey,
  replayKey,
  seqKey,
} from '../../packages/applications/src/services/consultation/lifecycle/lifecycle-event.publisher';
import { PENDING_NOTE_REQUEST_KEYS } from '../../packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize';
import { rateLimitWindowKey } from '../../packages/applications/src/services/baseServices/rateLimiting/rate-limiting.service';
import { sttSessionRingKey, sttSessionStateKey } from '../../packages/applications/src/services/stt/streaming/session-state/stt-session-state.store';

/**
 * TASK-1184 W5b (OD-6, §5.2, Q-3) — THE guard over every Lua / multi-key call site in the repo.
 *
 * A Redis Cluster runs a script or a multi-key command only when every key it touches is DECLARED
 * (in `KEYS`, so the client can route it) and all of them hash to ONE slot. Standalone and Sentinel
 * never surface a violation, so it is caught here, statically, for TypeScript AND Python:
 *
 * A. Every `redis.call/pcall` on a key inside a Lua script names a declared key: `KEYS[n]` or a
 *    local bound to one. A key built inside the script (the old refresh-token family key) fails.
 * B. Every source file that runs Lua or a pipeline is REGISTERED below — a new site fails until it
 *    is classified — and every multi-key site's real keys (from the real key builders) share a slot.
 *
 * At runtime the `cluster`-mode factory also refuses a cross-slot command client-side
 * (`installSameSlotGuard`), and redis-py's `RedisCluster` does the same for Python.
 */
const ROOT = join(__dirname, '../..');
const SID = '0192f6a1-7c2e-7a1b-9d3e-2f4a5b6c7d8e';
const TENANT = '50000000-0000-0000-0000-0000000000a1';
const CONSULTATION = '01a18ffb-bc2c-788b-b6a6-9576126e5173';
const RUN = 'run_01J9ZQ4V8W3K2N5P7R9T1X3Z5B';

function gitFiles(patterns: string[], pathspecs: string[]): string[] {
  const out = execFileSync('git', ['grep', '-lE', patterns.join('|'), '--', ...pathspecs], { cwd: ROOT })
    .toString()
    .trim();
  return out ? out.split('\n') : [];
}

const TS_SOURCES = [
  'apps/*/src/**/*.ts',
  'packages/*/src/**/*.ts',
  ':!**/__tests__/**',
  ':!**/*.test.ts',
  ':!**/*.spec.ts',
  ':!packages/ui/**',
  ':!apps/admin-console/**',
];
const PY_SOURCES = ['apps/*/src/**/*.py', 'packages/*/src/**/*.py', ':!**/tests/**'];

/** How a call site keeps Cluster-safe. `keys` = the real keys ONE multi-key call touches together. */
type Site = { why: string; keys?: () => string[][] };

const ONE_KEY = 'single-key scripts only (SET NX leader locks, per-entity claims): trivially one slot';

const REGISTRY: Record<string, Site> = {
  // ---- TypeScript -------------------------------------------------------------------------
  'apps/api/src/modules/agent/agent-run.events.ts': {
    why: 'RUN_APPEND_LUA / CLOSE_LUA over a run’s seq+events+dedupe; reads are single-key',
    keys: () => [Object.values(runStreamKeys(RUN))],
  },
  'apps/api/src/modules/workflows/run-event-stream-hub.ts': {
    why: 'RUN_APPEND_LUA over one run; the multiplexed XREAD is split per slot in cluster mode',
    keys: () => [Object.values(runStreamKeys(RUN))],
  },
  'apps/api/src/workers/vault-rotation.worker.module.ts': { why: ONE_KEY },
  'packages/applications/src/services/ai-provider-connection/health/provider-health.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/auth/refresh-token.service.ts': {
    why: 'consume script: active + consumed + family member, all tagged {<sha256>}',
    keys: () => [[REFRESH_TOKEN_KEYS.active('ab12'), REFRESH_TOKEN_KEYS.consumed('ab12'), REFRESH_TOKEN_KEYS.member('fam', 'ab12')]],
  },
  'packages/applications/src/services/baseServices/rateLimiting/rate-limiting.service.ts': {
    why: 'pipeline over the current + previous window of one limit, tagged {<key>}',
    keys: () => [[rateLimitWindowKey('user:1', 100), rateLimitWindowKey('user:1', 99)]],
  },
  'packages/applications/src/services/baseServices/redis/redis-cache.service.ts': {
    why: 'the generic eval passthrough: its callers are registered here; cluster mode refuses cross-slot at runtime',
  },
  'packages/applications/src/services/baseServices/storage/tenant-bucket-storage.gate.ts': { why: ONE_KEY },
  'packages/applications/src/services/composed-prompt/composed-prompt.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/attachment/attachment-reaper.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/capture-lock/consultation-capture-lock.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/feedback/feedback-rollup.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/jobs/consultation-job.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/jobs/job-idempotency.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/lifecycle/consultation-lifecycle.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/lifecycle/lifecycle-event.publisher.ts': {
    why: 'one script per slot: the consultation buffer+seq ({consultationId}), then the tenant buffer+seq ({tenantId})',
    keys: () => [
      [replayKey(CONSULTATION), seqKey(CONSULTATION)],
      [liveReplayKey(TENANT), liveSeqKey(TENANT)],
    ],
  },
  'packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/note-generation/note-generation.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/recording-retention/recording-retention.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/transcript-record/transcript-record.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize.service.ts': {
    why: 'RECORD/TAKE: request + joined jobs + the shared due set, all tagged {pending-request}',
    keys: () => [[PENDING_NOTE_REQUEST_KEYS.request(CONSULTATION), PENDING_NOTE_REQUEST_KEYS.due, PENDING_NOTE_REQUEST_KEYS.jobs(CONSULTATION)]],
  },
  'packages/applications/src/services/governed-prompt/governed-prompt-registry.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/notification/retention/notification-retention.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/provider-capacity/provider-capacity.service.ts': {
    why: 'every script holds ONE key (the provider/tenant set); the session owner index is a separate single-key write',
  },
  'packages/applications/src/services/stt/internal/sttInternal.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/stt/job/batch-engine/stt-batch-admission.store.ts': { why: ONE_KEY },
  'packages/applications/src/services/stt/job/reaper/stt-job-reaper.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/stt/streaming/session-state/stt-session-state.store.ts': {
    why: 'the W3 store scripts: state + ring of one session, tagged {<sid>}',
    keys: () => [[sttSessionStateKey(SID), sttSessionRingKey(SID)]],
  },
  'packages/applications/src/services/tenant-bucket/retention/tenant-storage-purge.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/tenant-checkpoint/bulk/checkpoint-scheduler.ts': { why: ONE_KEY },
  'packages/applications/src/services/tenant-checkpoint/export/sweeper.ts': { why: ONE_KEY },
  'packages/applications/src/services/workflow-exposure/run-audio-transcript.service.ts': { why: ONE_KEY },
  'packages/applications/src/services/workflow-run/workflow-run-result-retention.service.ts': { why: ONE_KEY },

  // ---- Python (key names mirrored from source; the source text is asserted below) --------------
  'apps/harness/src/harness/temporal/interpreter/run_events.py': {
    why: 'RUN_APPEND_LUA over one run (run_protocol.run_stream_keys)',
    keys: () => [Object.values(runStreamKeys(RUN))],
  },
  'apps/stt/src/stt/streaming/fleet_admission.py': {
    why: 'every admission key lives under the {stt:admission} tag (W4)',
    keys: () => [
      ['{stt:admission}:leases', '{stt:admission}:owners', '{stt:admission}:tenants', '{stt:admission}:workers', '{stt:admission}:capacity'],
    ],
  },
  'apps/stt/src/stt/streaming/worker_lease.py': {
    why: 'lease + epoch of one session, tagged {<sid>} (W3)',
    keys: () => [[`stt:wo:{${SID}}:lease`, `stt:wo:{${SID}}:epoch`]],
  },
  'apps/text/src/text/services/task_manager.py': { why: ONE_KEY },
};

/** Python key shapes the registry mirrors, held to the Python source. */
const PY_SOURCE_PINS: Record<string, string[]> = {
  'apps/stt/src/stt/streaming/fleet_admission.py': ['ADMISSION_HASH_TAG = "{stt:admission}"'],
  'apps/stt/src/stt/streaming/worker_lease.py': ['return f"stt:wo:{{{session_id}}}:lease"', 'return f"stt:wo:{{{session_id}}}:epoch"'],
  'apps/harness/src/harness/temporal/interpreter/run_protocol.py': ['return f"{RUN_STREAM_KEY_PREFIX}{{{run_id}}}:seq"'],
};

/** Commands whose first argument is NOT a key. */
const NON_KEY_COMMANDS = new Set(['PUBLISH', 'SPUBLISH', 'TIME', 'ECHO', 'PING']);
/** Commands whose key follows a subcommand. */
const SUBCOMMAND_COMMANDS = new Set(['XINFO', 'OBJECT', 'MEMORY', 'XGROUP']);

/** Locals bound to a declared key, e.g. `local LEASES, OWNERS = KEYS[1], KEYS[2]` or `local key = KEYS[1]`. */
function keyLocals(src: string): Set<string> {
  const out = new Set<string>();
  for (const [, names, values] of src.matchAll(/local\s+([A-Za-z_][\w\s,]*?)\s*=\s*(KEYS\[\d+\](?:\s*,\s*KEYS\[\d+\])*)/g)) {
    const n = names.split(',').map((s) => s.trim());
    const v = values.split(',').map((s) => s.trim());
    n.forEach((name, i) => v[i] && out.add(name));
  }
  return out;
}

describe('A. Lua scripts touch only DECLARED keys (TypeScript and Python)', () => {
  const files = gitFiles(['redis\\.p?call\\('], [...TS_SOURCES, ...PY_SOURCES]);

  it('finds the scripts it audits', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files)('%s', (file) => {
    const src = readFileSync(join(ROOT, file), 'utf8');
    const locals = keyLocals(src);
    const problems: string[] = [];
    for (const m of src.matchAll(/redis\.p?call\(\s*['"]([A-Za-z]+)['"]\s*,\s*([^,)]+)(?:,\s*([^,)]+))?/g)) {
      const command = m[1].toUpperCase();
      if (NON_KEY_COMMANDS.has(command)) continue;
      const arg = (SUBCOMMAND_COMMANDS.has(command) ? m[3] : m[2])?.trim() ?? '';
      // `${slots.x}`: a TS template slot filled by the caller with `KEYS[n]` (lifecycle `appendLiveFrameLua`).
      // `KEYS[i]`: a loop over the declared keys.
      if (/^KEYS\[(\d+|[a-z])\]$/.test(arg) || locals.has(arg) || /^\$\{slots\.\w+\}$/.test(arg)) continue;
      problems.push(`${command} on \`${arg}\``);
    }
    expect(problems, `${file}: a script reaches a key it did not declare in KEYS`).toEqual([]);
  });
});

describe('B. every Lua / pipeline call site is registered, and its keys share one slot', () => {
  const ts = gitFiles(['\\.(eval|evalsha)\\(', 'defineCommand\\(', '\\.pipeline\\(\\)', '\\.multi\\(\\)'], TS_SOURCES).filter((file) =>
    /redis|cache|Redis|markers|client\(\)/.test(readFileSync(join(ROOT, file), 'utf8')),
  );
  const py = gitFiles(['redis\\.eval\\(', 'register_script\\(', 'redis\\.pipeline\\(', 'redis\\.transaction\\('], PY_SOURCES);

  it('no unregistered site', () => {
    expect([...ts, ...py].filter((file) => !(file in REGISTRY))).toEqual([]);
  });

  it('no stale registry entry', () => {
    const found = new Set([...ts, ...py]);
    expect(Object.keys(REGISTRY).filter((file) => !found.has(file))).toEqual([]);
  });

  it.each(Object.entries(REGISTRY).filter(([, site]) => site.keys))('%s', (_file, site) => {
    for (const group of site.keys!()) {
      expect(group.length).toBeGreaterThan(1);
      expect(() => assertSameSlot(group, _file)).not.toThrow();
    }
  });

  it.each(Object.entries(PY_SOURCE_PINS))('%s still builds the keys the registry mirrors', (file, pins) => {
    const src = readFileSync(join(ROOT, file), 'utf8');
    for (const pin of pins) expect(src).toContain(pin);
  });
});
