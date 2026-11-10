import { TtsAgentResolverService } from '@arcaai/applications';
import type { ProviderOverrides, ResolvedTtsSpec } from '@arcaai/applications';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';

/**
 * The tenant's resolved SPEECH configuration for one request: which agent speaks, on which model,
 * in which voice, through which engine chain, with which credentials.
 *
 * TASK-879 replaced what this used to resolve. It was `TenantTtsConfig.getEffective` — routing
 * chains, an allowed-provider whitelist, voice bindings and format/speed/sample-rate defaults —
 * folded into every request as `routing_en` / `routing_ml` / `allowed_providers` /
 * `voice_bindings`. A capability is an AGENT now: the tenant → department → SYSTEM
 * `AgentAssignment` cascade selects a published `TEXT_TO_SPEECH` agent, and the resolved spec
 * carries the model (with its mirror, artifacts and voices), the connection row that serves each
 * engine, the parameters, and the ordered fallback chain.
 *
 * Extracted so the harness's internal synthesis route resolves through the SAME cascade the
 * user-facing proxy and the WS-duplex gateway do. Two spellings of "which engine speaks for this
 * tenant, on whose key" is exactly how the three drift apart, and the drift would be invisible:
 * all three would still synthesize, just not necessarily in the same voice or on the same
 * credential — which decides BYOK vs CLOUD funding.
 *
 * The RESOLVE is shared; the MAPPING onto each caller's own request shape is not, because the
 * three requests differ (the proxy honours a caller-supplied format/speed, the harness route
 * takes the workflow node's config, the socket enriches an init frame).
 *
 * Deliberately does NOT catch. Unlike the `TenantTtsConfig` fold it replaces, a resolution
 * failure here is FATAL rather than degrading: there is no service-side default left to fall back
 * to — `apps/tts` reads no selection of its own and refuses a request with no spec — so
 * swallowing the error would turn an attributable 404/409 into an opaque 503 from a downstream
 * service. Each caller surfaces it in its own shape.
 */
export interface ResolvedTtsRequestConfig {
  /** The gateway-resolved TEXT_TO_SPEECH agent, verbatim. Travels in the request body. */
  spec: ResolvedTtsSpec;
  /**
   * Decrypted BYO credentials keyed by ENGINE, each carrying its own `funding`. The map spans two
   * tiers — the tenant's own connection rows over the SYSTEM-tenant platform default — and
   * `classifyTtsProvider` reads `funding` back when the usage row is stamped.
   *
   * They ride BESIDE the spec, never on it: a credential must not travel on a document anything
   * downstream might persist or log.
   */
  overrides: ProviderOverrides;
  /**
   * TASK-1169 (OD-5) — the tenant's "Follow platform defaults" switch left the platform default out
   * of this chain. Forwarded as `platform_defaults_off: true` beside `provider_overrides` (never on
   * the spec) so `apps/tts` can name a run-out `PLATFORM_DEFAULTS_OFF`. OMITTED otherwise.
   */
  platformDefaultsOff?: true;
}

export async function resolveTtsRequestConfig(
  tenantId: string,
  deps: { ttsAgentResolver: TtsAgentResolverService; agentSlug?: string | null; departmentId?: string | null },
): Promise<ResolvedTtsRequestConfig> {
  const { spec, providerOverrides, platformDefaultsOff } = await deps.ttsAgentResolver.resolve({
    tenantId,
    agentSlug: deps.agentSlug ?? null,
    departmentId: deps.departmentId ?? null,
  });
  return { spec, overrides: providerOverrides ?? {}, ...(platformDefaultsOff ? { platformDefaultsOff: true as const } : {}) };
}

/** Upper bound on the error body read below: apps/tts's PDO answer is a few hundred bytes. */
const MAX_UPSTREAM_ERROR_BYTES = 8 * 1024;

async function readBody(data: unknown): Promise<unknown> {
  if (data === undefined || data === null) return undefined;
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  if (typeof (data as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of data as AsyncIterable<unknown>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buf.length;
      if (size > MAX_UPSTREAM_ERROR_BYTES) return undefined;
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  return data;
}

/**
 * TASK-1169 (AC-13, AC-15) — did apps/tts answer a flagged run-out (503, `detail.code ===
 * PLATFORM_DEFAULTS_OFF`)? Reads ONLY that code out of the error body, whatever shape axios handed
 * it in (parsed JSON, string, Buffer/ArrayBuffer, or a stream for `responseType: 'stream'`). The
 * body itself is never returned or logged: a synthesis error may echo the input text (PHI).
 */
export async function upstreamSaysPlatformDefaultsOff(err: unknown): Promise<boolean> {
  const response = (err as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status !== 503) return false;
  try {
    let body = await readBody(response.data);
    if (typeof body === 'string') body = JSON.parse(body);
    const detail = (body as { detail?: unknown } | null)?.detail;
    return typeof detail === 'object' && detail !== null && (detail as { code?: unknown }).code === PLATFORM_DEFAULTS_OFF;
  } catch {
    return false;
  }
}
