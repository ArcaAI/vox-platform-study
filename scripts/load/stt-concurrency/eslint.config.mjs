// Flat config for this harness. `scripts/` is not a workspace package, so `pnpm lint` does not reach it and it carries
// its own `pnpm load:stt-concurrency:lint`. Same preset and relaxations as tests/load/eslint.config.mjs.
import library from '@arcaai/config-eslint/flat/library.js';

export default [
  ...library,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: { project: null },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'turbo/no-undeclared-env-vars': 'off',
    },
  },
];
