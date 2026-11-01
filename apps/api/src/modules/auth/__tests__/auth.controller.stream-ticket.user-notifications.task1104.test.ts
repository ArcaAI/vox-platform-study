/**
 * TASK-1104 AC-9 — `user_notifications:<userId>` stream tickets.
 *
 * The ticket restores the minting user, and `GET notifications/stream/:userId` checks
 * `scope === user_notifications:<param>` — so the only thing keeping a ticket from opening a
 * colleague's stream is the mint. It succeeds only for the caller's OWN id; every other suffix
 * (including the `me` alias, which the consume path could not resolve) is a 404.
 */
import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthController } from '../auth.controller';

const TENANT = 'tenant-1';

function build() {
  const cls = { get: (key: string) => ({ user: { id: 'doctor-1', tenantId: TENANT } })[key as 'user'] ?? null };
  const issueTicket = vi.fn(async (input: { scope: string }) => ({ ticket: 'tkt', expiresAt: 1, scope: input.scope }));
  const stub = () => ({}) as never;
  const controller = new AuthController(
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    cls as never,
    { issueTicket, consumeTicket: vi.fn() } as never,
    stub(),
    stub(),
    stub(),
    stub(),
    stub(),
    { findById: vi.fn() } as never,
    { lookupBinding: vi.fn() } as never,
    { getRun: vi.fn() } as never,
    { getJob: vi.fn() } as never,
    { buildAbility: vi.fn() } as never,
    undefined as never,
  );
  return { controller, issueTicket };
}

describe('POST /auth/stream-ticket — user_notifications:<userId>', () => {
  it("mints for the caller's own id", async () => {
    const { controller, issueTicket } = build();
    const issued = await controller.issueStreamTicket({ scope: 'user_notifications:doctor-1' });
    expect(issueTicket).toHaveBeenCalledWith(expect.objectContaining({ userId: 'doctor-1', scope: 'user_notifications:doctor-1', tenantId: TENANT }));
    expect(issued.scope).toBe('user_notifications:doctor-1');
  });

  it("404s for a colleague's id and mints nothing", async () => {
    const { controller, issueTicket } = build();
    await expect(controller.issueStreamTicket({ scope: 'user_notifications:doctor-2' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('404s for the `me` alias (a ticket scope must name the id)', async () => {
    const { controller, issueTicket } = build();
    await expect(controller.issueStreamTicket({ scope: 'user_notifications:me' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
  });
});
