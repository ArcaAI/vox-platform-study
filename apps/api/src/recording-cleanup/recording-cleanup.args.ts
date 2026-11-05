import type { RecordingCleanupOptions } from '@arcaai/applications';

const SHA256 = /^[0-9a-f]{64}$/;
const ACTOR = /^[\w.@-]{1,64}$/;

/** A dry run unless `--apply --expect-hash` are written out. Anything unknown stops the run rather than widening it. */
export function parseRecordingCleanupArgs(argv: readonly string[]): RecordingCleanupOptions {
  let bucket: string | undefined;
  let before: Date | undefined;
  let apply = false;
  let expectHash: string | undefined;
  let actor: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--apply') {
      apply = true;
      continue;
    }
    if (flag !== '--bucket' && flag !== '--before' && flag !== '--expect-hash' && flag !== '--actor') throw new Error(`Unknown argument: ${flag}`);
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    index += 1;
    if (flag === '--bucket') bucket = value;
    if (flag === '--expect-hash') expectHash = value;
    if (flag === '--actor') actor = value;
    if (flag === '--before') {
      before = new Date(value);
      if (!value.endsWith('Z') || Number.isNaN(before.getTime())) throw new Error('--before needs a UTC time, like 2026-10-18T08:10:39Z');
    }
  }
  if (!bucket) throw new Error('--bucket is required: one bucket per run');
  if (!before) throw new Error('--before is required');
  if (apply) {
    if (!expectHash || !SHA256.test(expectHash)) throw new Error('--apply needs --expect-hash with the planHash of an approved dry run');
    if (!actor || !ACTOR.test(actor)) throw new Error('--apply needs --actor with the id of the person running it, for the audit row');
    return { bucket, before, apply: true, expectHash, actor };
  }
  if (expectHash || actor) throw new Error('--expect-hash and --actor only apply with --apply');
  return { bucket, before, apply: false };
}
