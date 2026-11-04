import { defineConfig } from 'vitest/config';
import base from './vitest.config';

/**
 * The real-Redis restart suite. See the header of the file it runs.
 * Spread rather than `mergeConfig`, which appends to `include` and would run the whole unit suite.
 */
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['src/services/stt/realtime/__tests__/redisSubscriber.restart.live.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
