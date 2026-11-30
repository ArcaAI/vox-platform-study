/**
 * The realtime STT socket WITHOUT an SDK — the raw HTTP + WebSocket contract, stated once.
 *
 * A developer who does not use `@arcaai/vox-node` or `@arcaai/vox` calls the gateway directly:
 * one HTTP POST opens the session and answers a single-use ticket, one WebSocket carries the
 * audio and the transcripts, one more POST refreshes the ticket for a reconnect. Every frame in
 * both directions is spelled out here as a literal example, because a protocol a developer has
 * to reverse-engineer from an SDK is not documented.
 *
 * Source of truth (the docs follow the code, never the other way round):
 *   - `apps/api/src/modules/streaming/transcription-job.controller.ts` — `POST stream/session`
 *     (`CreateStreamSessionRequest` → `StreamSessionResponse`, `wsUrl: '/ws/stt/stream'`,
 *     `ticket`, `ticketExpiresAt`) and `POST stream/session/:sessionId/refresh-ticket`.
 *   - `apps/api/src/modules/streaming/stt-ws.gateway.ts` — handshake `?sessionId=&ticket=`,
 *     client frames `audio` / `metadata` / `stop` / `resume` / `close`, binary frames as raw
 *     PCM16 LE mono at the session's `sampleRate` (default 16000), server frames `ready` /
 *     `transcript` / `status` / `gap` / `error` / `resumed` / `resume_failed` / `audio_ack`
 *     (TASK-1184), close codes `WS_CLOSE_CODES` (1012 drain, 1013 try again later, 4401, 4409).
 *   - `apps/api/src/ws-adapter.ts` — the 64 KiB inbound frame bound (close 1009 above it).
 *   - `packages/vox-node/src/types/stt.ts` — the typed mirror of the same frames.
 */

const FALLBACK_ORIGIN = 'https://your-gateway.example.com';

/** Routes, relative to the `api/v1` prefix (the WebSocket path is served at the origin root). */
export const STT_SOCKET_ROUTES = Object.freeze({
  createSession: '/audio/transcription-jobs/stream/session',
  refreshTicket: '/audio/transcription-jobs/stream/session/{sessionId}/refresh-ticket',
  socketPath: '/ws/stt/stream',
  handshake: '/ws/stt/stream?sessionId={sessionId}&ticket={ticket}',
});

export type SttSocketFrameDirection = 'client → server' | 'server → client';

export interface SttSocketFrame {
  direction: SttSocketFrameDirection;
  /** The `type` discriminator, or `binary` for a raw audio frame. */
  type: string;
  /** A literal example a developer can send or expect, verbatim. */
  example: string;
  /** When it is sent, and what it means. */
  note: string;
}

/**
 * Every frame on the wire, in the order a session meets them. `binary` is the fast path for
 * audio; the JSON `audio` frame is the same bytes base64-encoded for clients that cannot send
 * binary WebSocket messages.
 */
export const STT_SOCKET_FRAMES: readonly SttSocketFrame[] = Object.freeze([
  {
    direction: 'server → client',
    type: 'ready',
    example: '{ "type": "ready", "sessionId": "01a0…", "fromSeq": 1, "sessionEpochMs": 1789636000000, "audioAckSeq": 0, "finalizeTimeoutMs": 70000 }',
    note: 'The first frame after the handshake. Gate your first audio send on it; `fromSeq` is the next result sequence you will receive. `audioAckSeq` is the highest audio seq already durable (0 on a new session): after a reconnect, drop every held frame at or below it before you replay. `finalizeTimeoutMs` is how long a finalize may take: after `stop`, wait up to this long for `status: closed` before you give up on the tail (it follows the platform\'s governed finalize bound, so a shorter fixed wait can return while the last finals are still on their way).',
  },
  {
    direction: 'client → server',
    type: 'binary',
    example: '<raw PCM16 LE mono bytes at the session sampleRate — 3200 bytes = 100 ms at 16 kHz>',
    note: 'The audio itself, as a binary WebSocket message. Send 20–100 ms chunks continuously, at most 64 KiB each (a larger frame closes the socket with 1009). Binary frames carry no seq on the wire but both ends count them: the first frame of a session is numbered 1, the next 2, and so on (frames sent while capture is paused are not counted — do not send them). Keep every frame until an `audio_ack` covers it (60 s of audio is enough), and replay the held ones after a reconnect.',
  },
  {
    direction: 'client → server',
    type: 'audio',
    example: '{ "type": "audio", "seq": 42, "data": "<base64 PCM16 LE mono>", "metadata": { "speaker": "clinician" } }',
    note: 'The JSON alternative to a binary frame for clients that cannot send binary. `seq` is optional and monotonic; `metadata` is optional and sticks until the next metadata frame.',
  },
  {
    direction: 'client → server',
    type: 'metadata',
    example: '{ "type": "metadata", "metadata": { "speaker": "patient" } }',
    note: 'Sets the metadata attached to every following transcript until replaced. Validated against the agent’s context schema; a violation is answered with an `error` frame and the audio keeps flowing.',
  },
  {
    direction: 'server → client',
    type: 'audio_ack',
    example: '{ "type": "audio_ack", "seq": 412 }',
    note: 'Every audio frame numbered at or below `seq` is durable in the platform: forget it. Sent every 100–250 ms while something new became durable, never per frame. An acknowledged frame is never lost; an unacknowledged one is yours to replay after a reconnect (`resume.audioFromSeq`), and the platform drops any it already has.',
  },
  {
    direction: 'server → client',
    type: 'transcript',
    example:
      '{ "type": "transcript", "text": "chest pain since this morning", "isFinal": false, "startTime": 12.4, "endTime": 14.9, "seq": 7, "utteranceIndex": 3, "language": "en", "speakerId": "Speaker 1", "speakerLabel": "Speaker 1", "speakerConfidence": 0.82, "wordTimestamps": [ { "word": "chest", "start": 12.4, "end": 12.7, "confidence": 0.98 } ] }',
    note: 'Partials arrive with `isFinal: false` and are replaced; a final has `isFinal: true` and is the text to keep. Times are seconds from the session start; `seq` is what you replay from on a resume. `seq` increases but is not always contiguous: a resume replays every final you missed, but not a partial that a later result already superseded (a newer partial or the final of the same `utteranceIndex`) or that is older than the replay age bound, so the seqs of those partials are skipped. A skipped seq is not lost text: only a `gap` frame or a `resume_failed` means that. `speakerLabel` is derived ONCE by the gateway from `speakerId` and rides the wire — render it, do not re-derive it: an anonymous diarizer id (`Speaker 1`, `Speaker 2`, …) passes through verbatim, the no-confident-match sentinel becomes `Unknown speaker`, and a real clinician name appears only for an enrolled voice profile matched above the agent’s diarization threshold. Both fields are absent when diarization is off.',
  },
  {
    direction: 'server → client',
    type: 'status',
    example: '{ "type": "status", "status": "finalizing", "message": "Finalizing transcription" }',
    note: 'Session lifecycle — `active` | `finalizing` | `closed` | `rejected`. Your `stop` is answered with `finalizing` FIRST, while the engine flushes what it buffered, and only then with `{ "status": "closed" }` once the last final has been delivered. A client that closes on `finalizing` drops the last utterance. `closed` is the terminal marker: no transcript follows it, so wait for it (up to `ready.finalizeTimeoutMs`) rather than for a fixed time.',
  },
  {
    direction: 'server → client',
    type: 'gap',
    example: '{ "type": "gap", "reason": "egress_overflow", "sessionId": "01a0…", "droppedSeq": 42 }',
    note: 'Results the gateway DISCARDED because it could not deliver them — `egress_partial_dropped` (live previews shed to keep up; the finals are unaffected) or `egress_overflow` (a result lost outright). Not an error and not resumable: the audio was transcribed and the text is gone. Show it, or your user reads a transcript with an invisible hole in it.',
  },
  {
    direction: 'server → client',
    type: 'error',
    example: '{ "type": "error", "code": "STREAM_ERROR", "message": "Result stream encountered an error" }',
    note: 'A refused frame or a broken result stream. After an error on the result stream, reconnect and resume — a refused resume is a real transcript gap, not a hiccup.',
  },
  {
    direction: 'client → server',
    type: 'stop',
    example: '{ "type": "stop" }',
    note: 'End of speech: the engine finalises everything buffered and answers the remaining finals, then `status: closed`.',
  },
  {
    direction: 'client → server',
    type: 'resume',
    example: '{ "type": "resume", "sessionId": "01a0…", "lastSeq": 7, "audioFromSeq": 413 }',
    note: 'Sent first thing on a RECONNECT, after `ready` (a fresh ticket from the refresh route — the first one was consumed). The server replays results after `lastSeq`. `audioFromSeq` is the number of the first audio frame you send next — your oldest unacknowledged frame, or the next new one — and the held frames follow immediately, oldest first, before any new audio. The session may now be served by a different gateway pod; nothing changes for you.',
  },
  {
    direction: 'server → client',
    type: 'resumed',
    example: '{ "type": "resumed", "sessionId": "01a0…", "fromSeq": 8 }',
    note: 'The resume was accepted; results continue from `fromSeq`.',
  },
  {
    direction: 'server → client',
    type: 'resume_failed',
    example: '{ "type": "resume_failed", "sessionId": "01a0…", "reason": "buffer_overflow", "minAvailableSeq": 30 }',
    note: '`unknown_session` (the session is gone) or `buffer_overflow` (you fell further behind than the replay buffer). Treat the gap as lost audio.',
  },
  {
    direction: 'client → server',
    type: 'close',
    example: '{ "type": "close" }',
    note: 'Tear the session down, immediately and deliberately. Send `stop` first and WAIT for `status: closed` so the last utterance is finalised and delivered, then send this. Without it the gateway sees only a transport close, cannot tell it from a client that fell off the network, waits out its grace window and records the session as INTERRUPTED.',
  },
]);

export interface SttSocketCloseCode {
  code: number;
  meaning: string;
  /** Reconnect with a fresh ticket and `resume` (true), or treat the session as over / refused (false). */
  resumable: boolean;
}

/** TASK-1184 (OD-16) — the close codes a client must act on, and what to do with each. */
export const STT_SOCKET_CLOSE_CODES: readonly SttSocketCloseCode[] = Object.freeze([
  {
    code: 1012,
    meaning:
      'Service restart: the gateway pod is draining (a rollout). The reason is `{ "code": "DRAINING", "retryAfterSeconds": 0 }`: wait `retryAfterSeconds` (0 = now) plus random jitter above it, then reconnect and resume — any pod takes the session over.',
    resumable: true,
  },
  {
    code: 1013,
    meaning:
      'Try again later. The reason is JSON `{ "code": "AUDIO_BACKPRESSURE" | "AUDIO_WRITE_FAILED" | "STT_CAPACITY_EXCEEDED", "scope"?: "fleet" | "tenant" | "worker", "retryAfterSeconds": 1 }` — the same body as the HTTP 429 on session create: wait at least `retryAfterSeconds`, plus random jitter above it (never below — every client returning at the same instant is the herd this hint exists to spread), then reconnect and resume, replaying your unacknowledged audio.',
    resumable: true,
  },
  { code: 1009, meaning: 'A frame larger than 64 KiB. Send smaller audio chunks.', resumable: true },
  {
    code: 4409,
    meaning:
      'This socket was superseded: the same session resumed on another socket (yours, elsewhere), or the capture was taken over (reason `CAPTURE_TAKEN_OVER` — do not reconnect, that would take it back).',
    resumable: false,
  },
  {
    code: 4401,
    meaning: 'Handshake refused (bad or spent ticket, wrong owner, unknown session). Do not retry with the same ticket.',
    resumable: false,
  },
  { code: 1000, meaning: 'Normal close after your `close` frame (or a session that already ended).', resumable: false },
]);

function origin(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

/** Shell walkthrough: open the session with curl, connect with websocat (curl cannot speak WebSocket), refresh a ticket. */
export function sttSessionCurlSnippet(agentSlug: string, baseUrl: string = FALLBACK_ORIGIN): string {
  const base = origin(baseUrl);
  const wsBase = base.replace(/^http/, 'ws');
  return [
    `# 1. Open a session on an API key holding the business-plane scopes. The answer carries the`,
    `#    sessionId, the socket path and a SINGLE-USE ticket (consumed by the first WebSocket open).`,
    `curl -sS -X POST "${base}/api/v1${STT_SOCKET_ROUTES.createSession}" \\`,
    `  -H "X-API-Key: $HOPE_API_KEY" -H "content-type: application/json" \\`,
    `  -d '{ "agentSlug": ${JSON.stringify(agentSlug)}, "sampleRate": 16000 }'`,
    `# → { "sessionId": "01a0…", "status": "active", "wsUrl": "${STT_SOCKET_ROUTES.socketPath}",`,
    `#     "ticket": "…", "ticketExpiresAt": 1789636030000, "sessionEpochMs": 1789636000000,`,
    `#     "agentSlug": ${JSON.stringify(agentSlug)}, "agentVersionId": "…",`,
    `#     "maxConcurrent": 5, "currentActive": 1, "voiceProfileSeeded": false }`,
    `#`,
    `# \`voiceProfileSeeded\` says whether any ENROLLED voice profile was pushed to the engine for`,
    `# this session. Profiles are seeded from the session's OWNER, so a machine-driven session that`,
    `# names no clinician seeds nothing and every speaker comes back as a generic "Speaker N". Even`,
    `# when it does seed, a real name is attached only above the agent's diarization matchThreshold;`,
    `# below it the segment stays anonymous rather than being labelled with someone's name on a guess.`,
    ``,
    `# 2. Connect. curl cannot speak WebSocket, so this step needs a separate tool — websocat`,
    `#    (\`brew install websocat\` / \`cargo install websocat\`); it is not installed by default anywhere.`,
    `#    The fetch + WebSocket sample below needs nothing beyond your runtime, and is the path to`,
    `#    reach for first. The ticket travels in the query string, never a credential; the first frame`,
    `#    back is { "type": "ready" }. Send raw PCM16 LE mono as BINARY messages, then { "type": "stop" }.`,
    `websocat --binary "${wsBase}${STT_SOCKET_ROUTES.socketPath}?sessionId=$SESSION_ID&ticket=$TICKET" < audio-16k-mono.pcm`,
    ``,
    `# 3. Reconnecting: the first ticket is spent, so mint another one, reopen, and send`,
    `#    { "type": "resume", "sessionId": "$SESSION_ID", "lastSeq": <last transcript seq you received> }.`,
    `curl -sS -X POST "${base}/api/v1${STT_SOCKET_ROUTES.refreshTicket.replace('{sessionId}', '$SESSION_ID')}" \\`,
    `  -H "X-API-Key: $HOPE_API_KEY"`,
  ].join('\n');
}

/** Plain `fetch` + `WebSocket` — Node 22+, Bun, Deno or a browser — no SDK on the import line. */
export function sttRawWebSocketSnippet(agentSlug: string, baseUrl: string = FALLBACK_ORIGIN): string {
  const base = origin(baseUrl);
  return [
    `// No SDK: fetch + WebSocket only (Node 22+, Bun, Deno, or a browser).`,
    `const API = ${JSON.stringify(`${base}/api/v1`)};`,
    `const headers = { 'X-API-Key': process.env.HOPE_API_KEY, 'content-type': 'application/json' };`,
    ``,
    `// 1. Open the session — it names the published agent; the gateway resolves engine and models.`,
    `const created = await fetch(\`\${API}${STT_SOCKET_ROUTES.createSession}\`, {`,
    `  method: 'POST',`,
    `  headers,`,
    `  body: JSON.stringify({ agentSlug: ${JSON.stringify(agentSlug)}, sampleRate: 16000 }),`,
    `}).then((r) => r.json());`,
    `const { sessionId, wsUrl, ticket } = created; // wsUrl is '${STT_SOCKET_ROUTES.socketPath}'`,
    ``,
    `// 2. Connect with the SINGLE-USE ticket in the query string (never an API key).`,
    `const socket = new WebSocket(\`\${API.replace(/^http/, 'ws').replace('/api/v1', '')}\${wsUrl}?sessionId=\${sessionId}&ticket=\${ticket}\`);`,
    `socket.binaryType = 'arraybuffer';`,
    `let lastSeq = 0;`,
    `// Zero-loss audio: binary frames are numbered 1, 2, … by BOTH ends; keep each until audio_ack covers it.`,
    `let audioSeq = 0;`,
    `const unacked = []; // [{ seq, chunk }], oldest first — 60 s of audio is plenty`,
    ``,
    `socket.onmessage = (event) => {`,
    `  const frame = JSON.parse(String(event.data));`,
    `  switch (frame.type) {`,
    `    case 'ready':          startSendingAudio(); break;          // gate the first send on this`,
    `    case 'transcript':     lastSeq = frame.seq ?? lastSeq;`,
    `                           if (frame.isFinal) append(frame.text); else showPartial(frame.text); break;`,
    `    case 'status':         // 'active' | 'finalizing' | 'closed' | 'rejected'. Your stop() is answered`,
    `                           // with 'finalizing' first — the last finals are still on their way.`,
    `                           if (frame.status === 'closed') { socket.send(JSON.stringify({ type: 'close' })); socket.close(); } break;`,
    `    case 'gap':            // results the gateway DISCARDED — text that is gone for good.`,
    `                           // Not an error, not resumable. Surface it, or the`,
    `                           // transcript has an invisible hole in it.`,
    `                           markTranscriptIncomplete(frame.reason); break;`,
    `    case 'error':          console.error(frame.code, frame.message); break;`,
    `    case 'audio_ack':      while (unacked.length && unacked[0].seq <= frame.seq) unacked.shift(); break;`,
    `    case 'resumed':        /* results continue from frame.fromSeq */ break;`,
    `    case 'resume_failed':  /* frame.reason: 'unknown_session' | 'buffer_overflow' — a real gap */ break;`,
    `  }`,
    `};`,
    ``,
    `// 3. Audio: raw PCM16 LE mono at 16 kHz, 20–100 ms per BINARY frame. (Or JSON: { type: 'audio', data: base64 })`,
    `function startSendingAudio() {`,
    `  for (const chunk of pcm16Chunks()) {                    // ArrayBuffer | Uint8Array, ≤ 64 KiB`,
    `    unacked.push({ seq: ++audioSeq, chunk });`,
    `    socket.send(chunk);`,
    `  }`,
    `  socket.send(JSON.stringify({ type: 'stop' }));           // end of speech → the last finals, then status: closed`,
    `  // DO NOT close here. 'stop' is what makes the server FINALIZE, so the last`,
    `  // finals arrive AFTER it — closing on the same tick loses them from your UI.`,
    `  // Wait for { status: 'closed' } (the handler above does), then send`,
    `  // { type: 'close' } and only then close the socket.`,
    `}`,
    ``,
    `// 4. Reconnect on any close except 1000 / 4401 / a CAPTURE_TAKEN_OVER 4409. On 1012 / 1013 (draining /`,
    `//    try again later) wait JSON.parse(event.reason).retryAfterSeconds plus random jitter above it.`,
    `//    The first ticket is spent — refresh, reopen, and on 'ready' resume from both cursors.`,
    `async function reconnect() {`,
    `  const { ticket: fresh } = await fetch(\`\${API}${STT_SOCKET_ROUTES.refreshTicket.replace('{sessionId}', '${sessionId}')}\`, { method: 'POST', headers }).then((r) => r.json());`,
    `  const again = new WebSocket(\`…\${wsUrl}?sessionId=\${sessionId}&ticket=\${fresh}\`);`,
    `  again.onmessage = (event) => {`,
    `    const frame = JSON.parse(String(event.data));`,
    `    if (frame.type !== 'ready') return;`,
    `    while (unacked.length && unacked[0].seq <= frame.audioAckSeq) unacked.shift();`,
    `    const audioFromSeq = unacked.length ? unacked[0].seq : audioSeq + 1;`,
    `    again.send(JSON.stringify({ type: 'resume', sessionId, lastSeq, audioFromSeq }));`,
    `    for (const { chunk } of unacked) again.send(chunk);         // the replay, before any new audio`,
    `  };`,
    `}`,
  ].join('\n');
}
