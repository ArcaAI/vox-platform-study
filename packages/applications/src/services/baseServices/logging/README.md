# Logging Service — one contract line per entry, to stdout

`ILoggingService` / `LoggingService` (`@arcaai/applications`), the shared logger every NestJS
process in the gateway image injects (the API, the checkpoint and model-publisher workers, the
recording jobs). It writes ONE JSON object per entry to **stdout and nothing else**, in the shape
the frozen log-line contract defines: `docs/operations/observability/log-line-contract.md`, machine
half `tests/contracts/log-line.fixture.json` (TASK-1180). Shipping, enrichment, PHI scrubbing and
the backend belong to the node agent and the OTel Collector, never to this process.

## Layout

| Path | What it holds |
|---|---|
| `ILoggingService.ts` | The injectable interface (`Symbol('ILoggingService')`) — `fatal/error/warn/info/debug/verbose/http`, `logWithLevel`, `setContext`, `child`, `withMeta`, `flush`, `getLevel`/`setLevel`, `setLoggerLevels` |
| `logging.service.ts` | `LoggingService` — parses the call, gates by level, redacts, dispatches |
| `transports/` | `types.ts` (levels, `LogEntry`), `render.ts` (the contract line: record, safe stringify, size cap), `base.transport.ts`, `console.transport.ts` (the only transport) |
| `redactor.ts` | PHI redaction applied before any transport sees an entry — keys, credential suffixes, value patterns, the `error.cause` chain |
| `redact-id.ts` | `redactId` — stable 12-hex token for an identifier; identical to Python `hope_obs.phi.redact_id` |
| `ambient-context.ts` | `traceId`/`spanId` from the active span; `requestId`/`tenantId`/`userId`/`credentialClass` from CLS; `agentSlug` from `withLogContext` |
| `prisma-log-sink.ts` | Routes Prisma's own `warn`/`error` events into this logger (`Symbol.for('hope.prismaLogSink')`) |
| `env.utils.ts` | `getEnvString`/`getEnvBoolean`/`getEnvNumber`, `isHumanReadableStdout` |

## The line

`timestamp`, `level`, `message`, `service`, `version`, `env`, `logger` always; `traceId`, `spanId`,
`requestId`, `tenantId`, `userId`, `agentSlug`, `credentialClass` when known; `error` as
`{ type, message, stack?, code?, status?, cause? }`; every other field flat.

- `service` = `SERVICE_NAME` → `OTEL_SERVICE_NAME`; `version` = `SERVICE_VERSION` → the image's
  `/app/build-info.json` → `unknown`; `env` = `DEPLOYMENT_ENVIRONMENT` → `NODE_ENV`; `logger` = the
  Nest context (class name), `app` when none.
- A payload key that collides with a line key, or a legacy key (`context`, `event`, `msg`, …), is
  kept as `payload_<key>`. A content key (`text`, `body`, `prompt`, `transcript`, …) is dropped.
- `error` renders whatever the call site passed: an `Error` (with its cause chain), a plain object,
  or a bare string (`error: err.message`, still ~700 call sites) — always an object with a `type`.
- At most 16 384 bytes: long strings and the stack are cut first, then `truncated: true` is set.
  Circular references, BigInt and throwing getters render as placeholders; no line is lost.
- `LOG_FORMAT=json|pretty`; unset ⇒ `pretty` on a terminal, `json` otherwise. Every level goes to
  stdout.

## The call shapes

Nest's `(message, ...optionalParams)` contract and this service's `(message, meta?, context?)`:
the LAST string param is the context (`new Logger('X').error('m')` arrives as
`('m', undefined, 'X')`); a stack-shaped string is the error's stack; an `Error` is the error; an
object is meta. A `{ message, ...fields }` first argument is split into message and fields; an
object with no `message` is meta, never stringified into the message (`(no message)` is written).

## Levels

`LOG_LEVEL` sets the boot level. The `logLevel` platform setting changes it live and `logLevels`
(logger-name prefix → level, longest prefix wins) raises or lowers one area; `PlatformKnobsBinder`
applies both. Only the six contract levels are accepted: an invalid value keeps the previous
level and writes one `warn`. The same two settings reach every Python service through
`GET /internal/effective-config` under `observability`.

## PHI redaction runs before every transport

`redactor.ts` runs at the single `dispatch()` chokepoint. `LOG_REDACT_FIELDS` extends its key list.

- **Keys** (case/`_`/`-` insensitive) are blanked to `[REDACTED]`; every `phone*` key too; and any
  key ENDING in `token`, `secret` or `signature` whose value is not a number or boolean
  (`promptToken: 512` stays readable).
- **Clinical ids** — `patientId`, `externalPatientId`, `consultationId` — are HASHED with `redactId`.
- **Value patterns** in every string: emails, JWTs, `Bearer <token>`, `data:`/`blob:`/`file:` URLs.
  Strings over 16 KiB are cut before the patterns run, so redaction cost stays bounded.

## Contextual loggers

`child(context)` and `withMeta(meta)` return lightweight views (`Object.create`) sharing the
root's transports and levels. `withLogContext({ agentSlug }, fn)` binds fields onto every line
`fn` writes, without touching the request's CLS store (`AgentInvocationService` uses it).

`flush()` is bounded (2 s) and never rejects, so the crash path cannot hang.

## Gotchas

- The redactor **returns the original object reference when nothing needed redacting**;
  `render.ts#formatError` branches on `instanceof Error`, so a redacted `Error` is rebuilt as a
  real `Error` of the same class.
- Guards, interceptors and job processors do not log a failure they throw: they attach context
  (`Symbol.for('hope.failureLogContext')`) and the terminal filter or job wrapper writes the line.

## Related

- [`@arcaai/applications` README](../../../../README.md) — where `LoggingServiceModule` is wired in
- [`log-line-contract.md`](../../../../../../docs/operations/observability/log-line-contract.md) — the contract
