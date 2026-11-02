import { BadRequestException } from '@nestjs/common';

/** The `code` of the 400 `POST :id/summary/async` answers when the body carries `transcription`. */
export const SUMMARY_TRANSCRIPTION_NOT_ACCEPTED = 'SUMMARY_TRANSCRIPTION_NOT_ACCEPTED';

/**
 * `GenerateSummaryRequest.transcription` was accepted and never read: the note is built from what
 * the consultation already holds (segments, TRANSCRIPT context items), so a caller's text vanished
 * behind a 201. Refusing is the honest answer, and the message names the route that works.
 */
export function summaryTranscriptionNotAccepted(): BadRequestException {
  return new BadRequestException({
    code: SUMMARY_TRANSCRIPTION_NOT_ACCEPTED,
    message:
      'summary/async does not read `transcription`. Add the encounter text first with POST consultations/:id/context ' +
      '({ "type": "TRANSCRIPT", "kindKey": "transcript", "content": "<text>" }), then request the note.',
  });
}
