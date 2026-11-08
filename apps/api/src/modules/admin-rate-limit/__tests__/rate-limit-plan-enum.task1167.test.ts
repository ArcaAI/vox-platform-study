/**
 * TASK-1167 — plans are STARTER / PRO / ENTERPRISE. The rate-limit admin
 * surface documents the plan as a literal enum (route param + response DTO);
 * both must name exactly the domain's `TenantPlan` members, so a TRIAL left
 * behind (or a plan added later) shows up here.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { TenantPlan } from '@arcaai/domains';
import { RateLimitPlanResponse } from '../dto/rate-limit.dto';
import { RateLimitAdminController } from '../rate-limit-admin.controller';

const PLANS = Object.values(TenantPlan).sort();

describe('rate-limit admin — plan enum (TASK-1167)', () => {
  it('the domain offers exactly STARTER, PRO and ENTERPRISE', () => {
    expect(PLANS).toEqual(['ENTERPRISE', 'PRO', 'STARTER']);
  });

  it('RateLimitPlanResponse.plan documents exactly the domain plans', () => {
    const meta = Reflect.getMetadata('swagger/apiModelProperties', RateLimitPlanResponse.prototype, 'plan') as { enum: string[] };
    expect([...meta.enum].sort()).toEqual(PLANS);
  });

  it('PATCH plans/:plan documents exactly the domain plans', () => {
    const params = Reflect.getMetadata('swagger/apiParameters', RateLimitAdminController.prototype.setPlan) as Array<{
      name: string;
      schema?: { enum?: string[] };
    }>;
    const plan = params.find((p) => p.name === 'plan');
    expect([...(plan?.schema?.enum ?? [])].sort()).toEqual(PLANS);
  });
});
