# STT concurrency driver (TASK-1098 W0.1)

Drives N concurrent realtime STT sessions through `RealtimeSttSocket` from `@arcaai/vox-node`. Each session replays
16 kHz mono PCM16 WAV files at real time. The sweep runs one N at a time. It reports JSON plus a Markdown table.

## Run

Build the SDK once, then export the credentials. They are read from the environment only and are never printed.

```bash
pnpm exec turbo run build --filter=@arcaai/vox-node

export HOPE_API_URL=https://gateway.example        # gateway origin
export HOPE_API_KEY=...                            # or HOPE_SVC_CLIENT_ID + HOPE_SVC_CLIENT_SECRET, or HOPE_BEARER_TOKEN
export HOPE_STT_AGENT_SLUG=...                     # optional: the published ASR agent under test
export HOPE_STT_LANGUAGE_MODE=ml-en                # optional

pnpm load:stt-concurrency \
  --audio-dir docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/audio \
  --sweep 1,8,16,32,64,100,130 --duration-s 600 --stagger-ms 250
```

`--audio-dir` is required. The TASK-1118 audio is local and may be untracked in a worktree, so pass the primary
checkout's path there if needed. `--help` lists every option and its default. A session starts on a file chosen by its
index and runs on through the next files until `--duration-s` is filled.

Reports go to `results/<timestamp>/report.{json,md}` (gitignored), rewritten after every step, so an interrupted run
keeps what it measured. They hold counts and timings, never transcript text.

## Against the CPU-only lab (synthetic ASR)

The multi-node lab has no GPU in its first phase. Its STT pods run the test-only synthetic engine
(`STT_SYNTHETIC_ASR`, see `apps/stt/README.md` §"Test-only synthetic ASR engine"), selected on the pod, not by
the driver. Run the driver exactly as above against the lab gateway's `HOPE_API_URL`; the sessions are
real (create, WebSocket, Redis audio, relay), only the decode is simulated. Any audio works: the
transcript is a deterministic function of the samples. EOU→final then measures the gateway and Redis path
plus the configured `realtime_factor`, not a model. Do not publish those numbers as ASR latency (AC-11 needs
a real engine, E-1).

## What counts as what

| Term | Meaning |
|---|---|
| Started | The WebSocket handshake completed |
| Not started | The create or the handshake failed. A 429 at the tenant's session cap shows here as `create-http-429` |
| Lost | Started, then did not finish: `closed-before-ready`, `no-ready`, `closed-mid-stream`, `send-failed`, `closed-during-tail`, `no-terminal-status`, or `no-finals` |
| Aborted | Ended by Ctrl-C, the hard limit or a driver failure. Not counted as lost |
| Every frame accepted | All planned frames sent, no send threw, no `BRIDGE_ERROR` frame. The gateway does not acknowledge frames, so this is what a client can see |
| EOU→final | Per final: received, less the send time of the frame holding its `endTime` |
| End of audio→last final | Last final received, less the last frame sent. Negative when no final came after the audio ended |
| Driver lag | How late this driver sent frames. If its p95 exceeds one frame, the row says so and the step is not valid |

Automatic resume is off, so a dropped socket counts as a loss. `maxBufferedBytes` in the JSON is the largest client send
buffer seen, read right after each send, so one frame is the baseline. Growth beyond that means the gateway is not
reading as fast as audio arrives.

## Ending a run

Every exit path closes the socket with `{type:'close'}`, and anything but a clean, completed session is also deleted with
`DELETE …/stream/session/:id`.

- **First Ctrl-C or SIGTERM, or a driver failure:** ends every open session, writes the report, then exits.
- **Second Ctrl-C:** exits at once and says that sessions may be left open.
- **`--max-wall-s`:** a hard limit on the whole run, computed from the plan by default. It stops the run the same way.
- **Teardown:** gets 75 s after a stop. Sessions it could not confirm ended are listed in the report, and the exit code is 4.

Exit codes: 0 finished, 1 driver failure, 2 usage, 3 hard limit, 4 a session could not be confirmed ended, 130 interrupted.
Lost sessions do not change the exit code: they are the measurement.

## Not measured here

GPU, Redis memory, queue wait and gateway event-loop lag come from the cluster's dashboards during the run (W0.2).
WER/CER would need transcript text, which this driver does not keep. The batch submitter is not part of this lane.

## Checks

```bash
pnpm exec vitest run scripts/load/stt-concurrency --project workspace
pnpm load:stt-concurrency:typecheck
pnpm load:stt-concurrency:lint
```
