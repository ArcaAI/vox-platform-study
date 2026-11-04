import { publicEnv } from '@/config/public-env';

export type StreamConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'lost';

export interface StreamConnection {
  status: StreamConnectionStatus;
  /** Reconnects tried since the connection last held. */
  attempt: number;
}

export interface TicketedStreamOptions {
  /** Gateway path under /api/v1, no leading slash. */
  path: string;
  /** Ticket scope, `<namespace>:<id>`. */
  scope: string;
  /** Read at every connection, so a reconnect asks for where the caller is by then. */
  query?: () => Record<string, number | undefined>;
  onMessage: (data: string) => void;
  onConnection: (connection: StreamConnection) => void;
}

const MAX_RECONNECTS = 5;
const MAX_BACKOFF_MS = 5_000;
/** An open connection earns its budget back only by holding this long: one that opens, delivers and ends is still failing. */
const STABLE_AFTER_MS = 15_000;
/** The gateway's answer will not change on a retry. */
const REFUSED_STATUSES = new Set([401, 403, 404]);

/**
 * A ticket-authenticated EventSource for a stream that must resume from a position. `useEventStream`
 * fixes its path when it starts and appends the ticket to it, so its retries cannot carry a position
 * that moved; here each connection mints its own single-use ticket and reads `query` afresh.
 * A JWT never appears in the URL. The browser's own retry is always cut off: it would replay a spent ticket.
 *
 * A stream that spent its retries stays lost until Try again, or until the browser says the network is
 * back: that event earns one more connection, and no timer. A refused ticket is not a network problem.
 */
export function openTicketedStream({ path, scope, query, onMessage, onConnection }: TicketedStreamOptions): { close: () => void } {
  const abort = new AbortController();
  let attempt = 0;
  let source: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  function retry(): void {
    if (attempt >= MAX_RECONNECTS) {
      onConnection({ status: 'lost', attempt });
      window.addEventListener('online', reconnectOnce, { once: true });
      return;
    }
    attempt += 1;
    onConnection({ status: 'reconnecting', attempt });
    retryTimer = setTimeout(() => void connect(), Math.min(attempt * 1_000, MAX_BACKOFF_MS));
  }

  /** `attempt` stays spent, so this try failing is lost again rather than another round of retries. */
  function reconnectOnce(): void {
    onConnection({ status: 'reconnecting', attempt: 1 });
    void connect();
  }

  async function mintTicket(): Promise<string | 'refused' | null> {
    try {
      const response = await fetch('/api/auth/stream-ticket', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope }),
        signal: abort.signal,
      });
      if (REFUSED_STATUSES.has(response.status)) return 'refused';
      if (!response.ok) return null;
      return ((await response.json()) as { ticket: string }).ticket;
    } catch {
      return null;
    }
  }

  async function connect(): Promise<void> {
    const ticket = await mintTicket();
    if (abort.signal.aborted) return;
    if (ticket === 'refused') {
      onConnection({ status: 'lost', attempt });
      return;
    }
    if (ticket === null) {
      retry();
      return;
    }

    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query?.() ?? {})) if (value !== undefined) params.set(name, String(value));
    params.set('ticket', ticket);
    const current = new EventSource(`${publicEnv.apiHost}/api/v1/${path}?${params.toString()}`);
    source = current;
    let openedAt: number | null = null;

    current.onopen = () => {
      openedAt = Date.now();
      onConnection({ status: 'open', attempt });
    };
    current.onmessage = (event: MessageEvent) => onMessage(String(event.data));
    current.onerror = () => {
      current.close();
      source = null;
      if (abort.signal.aborted) return;
      if (openedAt !== null && Date.now() - openedAt >= STABLE_AFTER_MS) attempt = 0;
      retry();
    };
  }

  onConnection({ status: 'connecting', attempt });
  void connect();

  return {
    close: () => {
      abort.abort();
      window.removeEventListener('online', reconnectOnce);
      if (retryTimer) clearTimeout(retryTimer);
      source?.close();
      source = null;
    },
  };
}
