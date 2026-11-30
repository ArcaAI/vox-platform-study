// Settings registry barrel.
export * from './registry.types';
export * from './scope-cascade';
export * from './settings-registry';
export * from './effective-settings.service';
export * from './effective-settings.module';
export * from './registry';
export * from './descriptors/entitlements.descriptors';
export * from './descriptors/agentic-context.descriptors';
// TASK-891 B1 — the realtime TEXT budget; the live-documentation consumer reads
// `CONSULTATION_REALTIME_DEFAULTS` as its code default.
export * from './descriptors/consultation-realtime.descriptors';
export * from './descriptors/agentic-eval.descriptors';
export * from './descriptors/agentic-fewshot.descriptors';
// Batch upload ceilings — the gateway reads `BATCH_TRANSCRIPTION_DEFAULTS` as
// its fallback when the settings module is not wired.
export * from './descriptors/batch-transcription.descriptors';
export * from './descriptors/governed-prompt-backfill.descriptors';
export * from './descriptors/platform-ops.descriptors';
// `service-runtime.descriptors` is exported from the package root via a
// dedicated path (its `SERVICE_RUNTIME_DEFAULTS` is shared with the
// effective-config service) and is intentionally not re-exported here.
export * from './descriptors/platform-secrets.descriptors';
export * from './descriptors/bootstrap-env.descriptors';
export * from './descriptors/redis-topology.descriptors';
// TASK-1184 W10b (F-E6-3) — the gateway readiness grace for the stream-ticket store.
export * from './descriptors/gateway-readiness.descriptors';
export * from './descriptors/stt-streaming-teardown.descriptors';
export * from './descriptors/platform-knobs.descriptors';
// TASK-932 — the feature-availability catalog: the matrix screen and its
// endpoints select on `FEATURE_AVAILABILITY_CATEGORY`, and Lane N's console
// gates read the keys.
export * from './descriptors/feature-availability.descriptors';
// A NAMED re-export, not a `export *`: `service-runtime.descriptors` stays off
// the barrel (its `SERVICE_RUNTIME_DEFAULTS` travels a dedicated path), but the
// gateway's boot-time env schema is built from descriptors and this is the one
// env-tier key left in that file -- it used to reach `env.schema.ts` inside
// `FEATURE_FLAG_SETTINGS`, which TASK-932 deleted. The model-publisher staging
// pair joined it when TASK-1027 moved it out of the bootstrap floor.
export { HARNESS_CLAIM_CHECK_ENABLED, MODEL_PUBLISHER_STAGING_SETTINGS } from './descriptors/service-runtime.descriptors';
// TASK-950 — the three `identity.autoProvision.*` keys. `ContextUserIdentityService`
// resolves them by KEY through `EffectiveSettingsService`, and the seed writes the SYSTEM
// role row by the same constant, so both sides name one exported symbol.
export * from './descriptors/user-identity.descriptors';
// TASK-959 — `metering.compute.deviceByProvider`. The gateway's compute emitters resolve it by
// KEY through the tenant cascade and fall back to `COMPUTE_DEVICE_BY_PROVIDER_DEFAULT` when the
// cascade is unreachable, so both sides must name ONE exported symbol — the same reason the
// `identity.autoProvision.*` keys above are on this barrel. W0 registered the descriptor in
// `registry.ts` but nothing consumed it yet; this lane is the first consumer.
export * from './descriptors/metering-compute.descriptors';
// TASK-1184 W8 F6 — the text SSE relay's idle-read budget, read by the gateway by KEY with the
// default as its fallback. NAMED, not `export *`: the pulled generation profile in the same file
// stays off the barrel.
export {
  TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_DEFAULT,
  TEXT_STREAMING_UPSTREAM_IDLE_TIMEOUT_MS_KEY,
} from './descriptors/text-generation.descriptors';
export * from './settings-registry-write.service';
// TASK-932 R-6/D-6 -- the derived lock (bootstrap / credential / data-plane are
// un-editable for everyone) and the tenant-visibility predicate behind R-1/D-5.
export * from './setting-lock';
export * from './catalog-visibility';
export * from './feature-availability.service';
export * from './descriptors/action-confirmation.descriptors';
export * from './descriptors/auth-impersonation.descriptors';
export * from './action-confirmation.service';
export * from './tenant-clamp';
export * from './tenant-settings.service';
export * from './descriptors/dna-regeneration.descriptors';
// TASK-1038 — run event/result retention and delivery-plane knobs.
export * from './descriptors/workflow-runs.descriptors';
export * from './descriptors/media-upload.descriptors';
export * from './descriptors/workflow-definitions.descriptors';
export * from './descriptors/console-public-url.descriptors';
// TASK-1101 — the `consultation.summaryTrigger` key constant (L3 routes write it).
export * from './descriptors/consultation-summary-trigger.descriptors';
// TASK-1100 — the capture-group keys, defaults and open-to-default resolvers (L2/L4/L7a read them by KEY).
export * from './descriptors/stt-capture-group.descriptors';
