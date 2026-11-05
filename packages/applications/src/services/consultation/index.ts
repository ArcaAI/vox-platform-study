export * from './consultation';
export * from './context';
// Manual doctor highlighting.
export * from './highlight';
export * from './summary';
export * from './jobs';
export * from './events';
// Single seam every note-generation entry point routes through.
export * from './note-generation';
export * from './timeline';
// TASK-999 Lane B — the read-only per-consultation AI telemetry projection
// behind `GET admin/consultations/:id/telemetry`.
export * from './telemetry';
export * from './prompt';
// The Prompt Inspector — a dry run of the prompt a consultation would send (`admin/consultations/:id/prompt-preview`).
export * from './prompt-preview';
// the VISIT-TYPE vocabulary — the platform's two visit types, one shared
// definition instead of a derived literal in nine places (TASK-882: no longer a
// tenant-configurable catalogue).
export * from './visit-type';
// TASK-1152 — the one-off recording backfill, run by `recording-backfill.main.ts`.
export * from './recording-backfill';
// TASK-1153 — the retention sweep, and the one-off cleanup run by `recording-cleanup.main.ts`.
export * from './recording-retention';
// apps/api <-> apps/harness gate adapter.
export * from './harness';
// Session-timeout sweep worker
export * from './timeout-sweep';
// Per-consultation realtime live-summary watcher.
export * from './live-documentation';
// Lane D — the REST half of the DocumentSection state machine (the CLINICIAN writer,
// counterpart to the flush writer inside `live-documentation`).
export * from './document-section';
// the ENDPOINT STAGE: the three operations that run before a consultation session
// closes (stamp the disposition, lock EVERY document, capture feedback + promote corrections).
export * from './endpoint';
// Loop event plane — publishes ConsultationLoopWorkflow output for
// the `consultation:loop:{id}` SSE relay.
export * from './loop';

// the SUBSTRATE EXCLUSIVITY marker — which agentic-loop engine governs a
// consultation. Written by `workflow-dispatch` at open, read by `loop` before every signal.
export * from './governing-engine';
export * from './governing-run-watch';

// consultation-open dispatch of a tenant-authored `consultation`-palette workflow.
// The first production caller of the WorkflowAssignment cascade, and the only thing that stamps
// `WorkflowRun.trigger = 'consultation open'`.
export * from './workflow-dispatch';
// The ONE NER usage-ledger builder, shared by the
// consultation-scoped call sites (ner.processor.ts, summary.service.ts) and
// the standalone `/ai/nlp/entities` playground proxy in apps/api. Exported
// directly (not a `./shared` wildcard barrel) so the other internal helpers
// in `consultation/shared/` stay unexported.
export * from './shared/nerUsageEvent';
export * from './attachment';
export * from './feedback';
export * from './fact-ledger';
export * from './history';
export * from './key-findings';
export * from './encounter';
export * from './lifecycle';
export * from './live';
export * from './capture-lock';
// TASK-1101 — the summary-trigger resolver (`consultation.summaryTrigger`), OD-4 refusal and release store.
export * from './summary-trigger';
// TASK-1103 — EMR-sync status of note versions (OD-5 a: a Tag per version and target).
export * from './external-sync';
export * from './transcript-record';
export * from './note-composition';

// TASK-1050 W2e — the guardrail outcome plane the consultation surfaces enforce: the evaluation
// ingest + admin read, and the notices / hold resume. Re-exported here (not from the services
// barrel, which this lane does not own) so `@arcaai/applications` carries them.
export * from '../guardrail-evaluation';
export * from '../guardrail-notice';
