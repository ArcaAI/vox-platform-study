export * from './constants';
export * from './dto';
export * from './IAiModelService';
export * from './aiModel.dto.mapper';
export * from './model-catalogue.mapper';
// TASK-996 — the serving-profile cascade. Exported (unlike `asr-profile.util`,
// whose only callers are the two projections beside it) because the gateway's
// serving-control routes resolve the profile before they load a model.
export * from './serving-profile.util';
export * from './aiModel.service';
export * from './aiModel.service.module';
export * from './publish';
export * from './inventory';
export * from './lifecycle';
// TASK-1023 — the caller's registry access (`GET admin/ai-models/access`) and its toggle.
export * from './access';
// TASK-1021 — the engine-build contract `apps/vllm` resolves per model slug (C-1 / C-2).
export * from './serving-spec';
// TASK-1166 — the one model-availability decision (plan limit, tenant switch-offs, suspended connections).
export * from './model-availability';
// TASK-1188 C-5 — the platform-task mode of the gate (engine registration and health only).
export * from './platform-task-gate';
// TASK-1166 — the plan limit on a built-in model (`PATCH admin/ai-models/:id/availability`).
export * from './availability';
