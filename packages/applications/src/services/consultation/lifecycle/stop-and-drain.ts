/** What a stop carries beyond the transition itself. */
export interface StopAndDrainRequest {
  persistSnapshot?: boolean;
  acceptedProposals?: unknown[];
}

export interface StopAndDrainDeps {
  live: {
    markHandoffPending(consultationId: string): Promise<unknown>;
    stop(consultationId: string, options: { persistSnapshot?: boolean }): Promise<unknown>;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the signal payload's proposal type belongs to the harness client; this function only forwards it
  loop: { signalConsultationEnding(consultationId: string, payload: any): Promise<void> };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ClsService's generics do not narrow to this two-method view
  cls: { run(options: { ifNested: 'inherit' }, work: () => Promise<void>): any; get(key: 'tenantId'): unknown };
  logger: { error(message: unknown): void; warn(message: unknown): void };
}

/**
 * The ONE way a consultation stops, for the clinician's routes and the sweep alike (BUG-103), so a
 * repair produces what a Stop produces. The handoff is marked pending first, so the durable run
 * keeps waiting for the drain. `drained` never rejects: each failure is logged.
 *
 * The slow half runs in a COPY of the caller's CLS context (`ifNested: 'inherit'`, taken
 * synchronously here), so tenant-scoped work keeps its tenant and user after a response is sent.
 */
export async function stopAndDrain<T>(
  deps: StopAndDrainDeps,
  consultationId: string,
  request: StopAndDrainRequest,
  transition: () => Promise<T>,
): Promise<{ result: T; drained: Promise<void> }> {
  await deps.live.markHandoffPending(consultationId);
  let result: T;
  try {
    result = await transition();
  } catch (error) {
    // The live session still stops, as it did when the drain ran first; the loop is not told.
    void drain(deps, consultationId, request, false);
    throw error;
  }
  return { result, drained: drain(deps, consultationId, request, true) };
}

function drain(deps: StopAndDrainDeps, id: string, request: StopAndDrainRequest, signalEnding: boolean): Promise<void> {
  const tenantId = deps.cls.get('tenantId');
  const work = async (): Promise<void> => {
    try {
      await deps.live.stop(id, { persistSnapshot: request.persistSnapshot });
    } catch (error) {
      deps.logger.error({
        message: 'recording/stop: the live-note drain failed after the response — the consultation is DRAINING without its final live note',
        consultationId: id,
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!signalEnding) return;
    try {
      // Best-effort (a no-op when the tenant is not entitled to the loop or the platform
      // emergency stop is engaged). Accepted corrections ride along so `feedback.capture` has
      // something to promote; omitted, not empty, when the clinician accepted nothing.
      await deps.loop.signalConsultationEnding(id, {
        reason: 'recording_stopped',
        persistSnapshot: request.persistSnapshot ?? true,
        ...(request.acceptedProposals?.length ? { acceptedProposals: request.acceptedProposals } : {}),
      });
    } catch (error) {
      deps.logger.warn({
        message: 'recording/stop: the loop consultation-ending signal failed after the response',
        consultationId: id,
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return Promise.resolve(deps.cls.run({ ifNested: 'inherit' }, work)).catch(() => undefined);
}
