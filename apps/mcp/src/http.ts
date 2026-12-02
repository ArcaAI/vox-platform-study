import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import type { Config } from './config.js';
import { createHopeServer } from './server.js';
import type { Runtime } from './runtime.js';

/** Largest accepted request body (AC-10). */
export const MAX_BODY_BYTES = 1024 * 1024;

export interface HttpOptions {
  /** Where operational errors go. Default: stderr. */
  log?: (line: string) => void;
}

class BodyTooLarge extends Error {}
class BodyNotJson extends Error {}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time bearer check (OD-1a). Hashing first makes both sides the same length. */
function hasValidBearer(req: IncomingMessage, expected: Buffer): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) return false;
  return timingSafeEqual(digest(match[1]), expected);
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new BodyNotJson());
      }
    });
    req.on('error', (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

/**
 * Stateless Streamable HTTP. Each request gets its own server and transport:
 * the SDK forbids reusing a stateless transport across requests.
 *
 * Order per request: route, bearer (before any body is read), body cap, then
 * the SDK transport with DNS-rebinding protection on (Host / Origin lists).
 */
export function listenHttp(config: Config, runtime: Runtime, options: HttpOptions = {}): Promise<Server> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (!config.httpToken) {
    return Promise.reject(new Error('MCP_HTTP_TOKEN is required when MCP_TRANSPORT is http'));
  }
  const expected = digest(config.httpToken);

  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://mcp.invalid');
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (url.pathname !== '/mcp') {
      sendJson(res, 404, { message: 'Not found' });
      return;
    }
    if (!hasValidBearer(req, expected)) {
      req.resume();
      sendJson(res, 401, { message: 'Unauthorized' }, { 'www-authenticate': 'Bearer realm="hope-mcp"' });
      return;
    }

    let body: unknown;
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      try {
        body = await readJson(req);
      } catch (error) {
        if (error instanceof BodyTooLarge) {
          sendJson(res, 413, { message: `Request body exceeds ${MAX_BODY_BYTES} bytes` }, { connection: 'close' });
          req.resume();
          return;
        }
        if (error instanceof BodyNotJson) {
          sendJson(res, 400, { message: 'Request body is not JSON' });
          return;
        }
        log(`hope-platform MCP request body read failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!res.headersSent) sendJson(res, 400, { message: 'Request body could not be read' });
        return;
      }
    }

    try {
      const server = createHopeServer(runtime, { log });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        enableDnsRebindingProtection: true,
        allowedHosts: config.allowedHosts,
        allowedOrigins: config.allowedOrigins,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      log(`hope-platform MCP request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { message: 'MCP request failed' });
    }
  });

  return new Promise((resolve, reject) => {
    http.once('error', reject);
    http.listen(config.port, config.host, () => {
      http.off('error', reject);
      log(`hope-platform MCP listening on http://${config.host}:${config.port}/mcp`);
      resolve(http);
    });
  });
}
