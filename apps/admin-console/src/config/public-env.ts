import './runtime-config';

/**
 * Client-safe environment. Only non-secret values belong here (rule 13).
 */
export const publicEnv = {
  /**
   * Gateway origin for DIRECT browser connections — SSE/WS streams
   * authenticate with single-use tickets minted via /api/auth/stream-ticket
   * and connect to the gateway without passing through the BFF proxy.
   *
   * Resolved at runtime: `CONSOLE_GATEWAY_ORIGIN` when set, otherwise the
   * page's own origin (an ingress routing `/ws` and `/api/v1` to the gateway).
   * During server rendering with no value set, this is an empty string.
   */
  get apiHost(): string {
    const origin =
      typeof window === 'undefined'
        ? process.env.CONSOLE_GATEWAY_ORIGIN
        : window.__HOPE_RUNTIME_CONFIG__?.gatewayOrigin || window.location.origin;
    return (origin ?? '').replace(/\/$/, '');
  },
};
