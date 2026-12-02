/**
 * TASK-1188 B1/B2 — `POST admin/ai-models/discovery/register` takes no `engineSlug`: it has answered
 * `410 Gone` for every body since TASK-860 (discovery is read-only), so there is no registration on
 * this route for an engine to bind or a format to refuse. Pinned so the engine work never revives it;
 * the three live registration routes carry `engineSlug` (tested in applications).
 */
import 'reflect-metadata';
import { GoneException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AiModelDiscoveryController } from '../ai-model-discovery.controller';

describe('discovery/register stays 410 Gone (TASK-1188)', () => {
  it('refuses with 410 whatever it is sent, and never reaches the service', async () => {
    const discover = vi.fn();
    const ctrl = new AiModelDiscoveryController({ discover } as never);
    await expect(ctrl.register({ provider: 'lm-studio', modelName: 'qwen3-4b', engineSlug: 'lm-studio' } as never)).rejects.toBeInstanceOf(
      GoneException,
    );
    expect(discover).not.toHaveBeenCalled();
  });
});
