// A request that connects only to addresses the egress guard already validated.
//
// Validating a name and then letting the socket layer resolve it again is the DNS-rebinding
// TOCTOU `egress-guard.ts` warns about, so `evaluateEgress` hands back `pinned` and the caller is
// obliged to connect to those. `lookup` is the seam that does it: the hostname stays the
// connection target, so TLS SNI and the certificate check still use it, and the only addresses
// the socket can ever be given are the validated ones.
//
// `node:http(s)` and not `fetch`: `fetch` takes a custom lookup only through an undici dispatcher,
// and `undici` is not a dependency of this package. These never follow a redirect, so a 3xx
// simply comes back as a 3xx.

import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

/** A probe reads a model listing at most. Bounds what a hostile endpoint can make us hold. */
export const PINNED_REQUEST_MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface PinnedRequestInit {
  method?: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  maxBodyBytes?: number;
  /** A request body, for a probe that has to POST (Ollama's `/api/show`). */
  body?: string;
}

export interface PinnedResponse {
  ok: boolean;
  status: number;
  /** The parsed body, or `null` when it is not JSON. */
  json(): Promise<unknown>;
}

export function pinnedRequest(target: URL, init: PinnedRequestInit, addresses: readonly string[]): Promise<PinnedResponse> {
  const answers = addresses.map((address) => ({ address, family: isIP(address) }));
  const lookup = ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options.all) callback(null, answers);
    else callback(null, answers[0]?.address, answers[0]?.family);
  }) as unknown as LookupFunction;
  const maxBodyBytes = init.maxBodyBytes ?? PINNED_REQUEST_MAX_BODY_BYTES;

  return new Promise((resolve, reject) => {
    const options: https.RequestOptions = {
      method: init.method ?? 'GET',
      headers: init.headers,
      lookup,
      // No keep-alive pool: a pooled socket is keyed by name and could outlive this validation.
      agent: false,
      signal: AbortSignal.timeout(init.timeoutMs),
    };
    const onResponse = (response: IncomingMessage): void => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBodyBytes) {
          reject(new Error(`The response was too large (over ${maxBodyBytes} bytes).`));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          json: async () => {
            try {
              return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
            } catch {
              return null;
            }
          },
        });
      });
    };
    const request = target.protocol === 'https:' ? https.request(target, options, onResponse) : http.request(target, options, onResponse);
    request.on('error', reject);
    request.end(init.body);
  });
}
