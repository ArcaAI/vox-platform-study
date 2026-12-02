// TASK-1118 shared helpers: authenticated, timed calls to the dev cluster gateway.
// Credentials come from env (never committed): HOPE_USER / HOPE_PASS, or a cached JWT in .session/<name>.json.
import fs from 'node:fs';
import path from 'node:path';

export const API = process.env.HOPE_API ?? 'https://api-dev.taphuynh.dev/api/v1';
export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SESSION_DIR = path.join(ROOT, 'scripts', '.session');

export function words(s) {
  return (String(s ?? '').trim().match(/\S+/g) ?? []).length;
}

export function textStats(s) {
  const t = String(s ?? '');
  return { chars: t.length, words: words(t), estTokens: Math.ceil(t.length / 4) };
}

/** fetch with timing; returns { status, ms, headers, body } — body parsed as JSON when possible. */
export async function call(method, url, { token, tenant, body, headers = {}, timeoutMs = 600_000 } = {}) {
  const h = { Accept: 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (tenant) h['X-Tenant-Id'] = tenant;
  if (body !== undefined && !(body instanceof FormData)) h['Content-Type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  let parsed = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, ms, headers: Object.fromEntries(res.headers), body: parsed };
}

export function saveSession(name, data) {
  fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(SESSION_DIR, `${name}.json`), JSON.stringify(data, null, 2), { mode: 0o600 });
}

export function loadSession(name) {
  const f = path.join(SESSION_DIR, `${name}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
}

export async function login(name, username, password) {
  const r = await call('POST', '/auth/login', { body: { username, password } });
  if (r.status >= 300) throw new Error(`login ${username} → ${r.status} ${JSON.stringify(r.body)}`);
  const b = r.body?.data ?? r.body;
  const token = b.accessToken ?? b.access_token ?? b.token;
  saveSession(name, { token, user: b.user ?? null, at: new Date().toISOString() });
  return { token, raw: b };
}

export function saveResult(rel, data) {
  const f = path.join(ROOT, 'results', rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data, null, 2));
  return f;
}

export function unwrap(r) {
  return r.body?.data ?? r.body;
}

export function must(r, what) {
  if (r.status >= 300) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body).slice(0, 800)}`);
  return unwrap(r);
}

/** Read an SSE stream; returns { events:[{event,data,atMs}], ttfbMs, totalMs }. */
export async function sse(url, { token, tenant, timeoutMs = 900_000, until, headers = {} } = {}) {
  const h = { Accept: 'text/event-stream', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (tenant) h['X-Tenant-Id'] = tenant;
  const t0 = performance.now();
  const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, { headers: h, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) return { status: res.status, error: await res.text(), events: [] };
  const events = [];
  let ttfbMs = null;
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    if (ttfbMs === null) ttfbMs = Math.round(performance.now() - t0);
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = { event: 'message', data: '', atMs: Math.round(performance.now() - t0) };
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) ev.event = line.slice(6).trim();
        else if (line.startsWith('data:')) ev.data += line.slice(5).trim();
      }
      if (!ev.data && ev.event === 'message') continue;
      try {
        ev.data = JSON.parse(ev.data);
      } catch {}
      events.push(ev);
      if (until?.(ev)) {
        res.body.cancel?.().catch(() => {});
        return { status: res.status, ttfbMs, totalMs: Math.round(performance.now() - t0), events };
      }
    }
  }
  return { status: res.status, ttfbMs, totalMs: Math.round(performance.now() - t0), events };
}
