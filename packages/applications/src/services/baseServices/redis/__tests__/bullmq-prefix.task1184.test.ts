import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bullmqQueuePrefix } from '../connection/bullmq-prefix';
import { hashTagOf } from '../connection/redis-slot';

/**
 * TASK-1184 W5b (OD-6, Q-3) — BullMQ on a Redis Cluster. BullMQ's Lua touches several keys of ONE
 * queue (`<prefix>:<queue>:wait|active|…`), so each queue's keys need one hash tag. One shared tag
 * (`{hope}`) would put every queue on one slot (Q-3), so each queue gets its OWN braced prefix:
 * `bull:{<queue>}`. A Queue, its Worker and its QueueEvents must agree on the prefix, or the worker
 * listens on keys nobody writes — hence the source sweep below.
 */
describe('bullmqQueuePrefix', () => {
  it('is `bull:{<queue>}`: one hash tag per queue, still under `bull:`', () => {
    expect(bullmqQueuePrefix('AuditLog')).toBe('bull:{AuditLog}');
    expect(hashTagOf(`${bullmqQueuePrefix('AuditLog')}:AuditLog:wait`)).toBe('AuditLog');
    expect(hashTagOf(`${bullmqQueuePrefix('SysEvent')}:SysEvent:wait`)).not.toBe(hashTagOf(`${bullmqQueuePrefix('AuditLog')}:AuditLog:wait`));
  });

  it('refuses a queue name that would break the tag', () => {
    expect(() => bullmqQueuePrefix('')).toThrow();
    expect(() => bullmqQueuePrefix('a}b')).toThrow();
    expect(() => bullmqQueuePrefix('a{b')).toThrow();
  });
});

describe('every BullMQ site passes the per-queue prefix (source sweep)', () => {
  const root = join(__dirname, '../../../../../../..');
  const files = execFileSync('git', ['grep', '-lE', 'registerQueue\\(|@Processor\\(|new QueueEvents\\(', '--', 'apps/api/src', 'packages/applications/src', ':!*.md'], { cwd: root })
    .toString()
    .trim()
    .split('\n')
    .filter((file) => !/__tests__|\.test\.ts$/.test(file));

  it.each(files)('%s', (file) => {
    const src = readFileSync(join(root, file), 'utf8');
    const calls = [...src.matchAll(/(registerQueue\(|@Processor\(|new QueueEvents\()/g)];
    for (const call of calls) {
      const lineStart = src.lastIndexOf('\n', call.index) + 1;
      if (/^\s*(\*|\/\/|\/\*)/.test(src.slice(lineStart, call.index))) continue; // a comment, not a call
      const window = src.slice(call.index, call.index + 400);
      const end = window.indexOf(')\n') > 0 ? window.indexOf(')\n') : window.length;
      expect(window.slice(0, end), `${file}: ${window.slice(0, 80)}`).toMatch(/bullmqQueuePrefix\(|queueRegistration\(/);
    }
  });
});
