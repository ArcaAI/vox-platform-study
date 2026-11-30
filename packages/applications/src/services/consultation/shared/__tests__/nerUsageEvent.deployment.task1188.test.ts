/**
 * TASK-1188 J6 — a `ner.extract` row states the deployment of the model that served it.
 *
 * The caller passes the elected `AiModel.deploymentKind`; nothing passed keeps `SELF_HOSTED` (the
 * platform's in-process weights), byte-identical to every row written before.
 */
import { AiDeploymentKind } from '@arcaai/domains';
import { describe, expect, it } from 'vitest';
import { buildNerUsageEvent } from '../nerUsageEvent';

const base = { tenantId: 'tenant-1', requestId: 'req-1', charCount: 250, model: 'org/medical-ner' };

describe('buildNerUsageEvent — deployment (TASK-1188 J6)', () => {
  it('stamps the deployment the caller resolved from the model row', () => {
    expect(buildNerUsageEvent({ ...base, deployment: AiDeploymentKind.CLOUD }).common.deployment).toBe(AiDeploymentKind.CLOUD);
  });

  it('keeps SELF_HOSTED when the caller states none', () => {
    expect(buildNerUsageEvent(base).common.deployment).toBe(AiDeploymentKind.SELF_HOSTED);
    expect(buildNerUsageEvent({ ...base, deployment: null }).common.deployment).toBe(AiDeploymentKind.SELF_HOSTED);
  });
});
