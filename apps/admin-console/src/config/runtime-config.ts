/**
 * Non-secret values the server hands to the browser at request time, so one
 * image can run in any environment. `NEXT_PUBLIC_*` cannot do this: Next.js
 * fixes those at build time (BUG-101).
 */
export interface RuntimeConfig {
  gatewayOrigin?: string;
}

declare global {
  interface Window {
    __HOPE_RUNTIME_CONFIG__?: RuntimeConfig;
  }
}

/** Inline-script body for the root layout; `<` is escaped so the value cannot close the tag. */
export function serializeRuntimeConfig(gatewayOrigin: string | undefined): string {
  const json = JSON.stringify({ gatewayOrigin } satisfies RuntimeConfig).replace(/</g, '\\u003c');
  return `window.__HOPE_RUNTIME_CONFIG__=${json};`;
}
