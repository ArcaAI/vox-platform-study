import type { UserRepository } from '@arcaai/domains';
import type { NoteIdentity, NoteSnapshotResult } from '../note-composition/note-input-composer.service';

/**
 * TASK-1092 w6c — what the harness hands the note composer beyond the transcript.
 */

interface ClinicianNoteRow {
  id: string;
  currentVersionNumber: number;
  content?: string | null;
  encounterSeq?: number | null;
}

/**
 * R20-5 — the clinician's own case and work notes as cited results. They are marked `clinicianNote` and
 * keep the encounter they were written in, so the composer can state the CURRENT encounter's as this
 * visit's facts (round 20: the encounter-2 case note reached no version of the AI note). A case note the
 * clinic materialised from its stated previous visits is already background and is left out.
 */
export function clinicianNoteResults(
  caseNotes: readonly ClinicianNoteRow[],
  workNotes: readonly ClinicianNoteRow[],
  materialised: ReadonlySet<string>,
): NoteSnapshotResult[] {
  const result =
    (label: 'Case note' | 'Work note') =>
    (note: ClinicianNoteRow): NoteSnapshotResult => ({
      itemId: note.id,
      versionNumber: note.currentVersionNumber,
      text: `${label}: ${note.content!.trim()}`,
      clinicianNote: true,
      encounterSeq: note.encounterSeq ?? null,
    });
  return [
    ...caseNotes.filter((note) => note.content?.trim() && !materialised.has(note.content.trim())).map(result('Case note')),
    ...workNotes.filter((note) => note.content?.trim()).map(result('Work note')),
  ];
}

/**
 * R20-8 — the encounter metadata the template's metadata sections are sourced from: the registration
 * number the client supplied at open (`consultation.metadata.patientRegNo`), the clinician's name, and
 * (TASK-1094 D4, owner) the consultant name the client sent for the encounter
 * (`context.encounter.consultant_name`) — the only name the note's "Prepared by" uses.
 * `null` when the consultation supplies none of them — nothing is constructed.
 */
export function noteIdentityOf(
  consultation: { metadata?: unknown },
  clinicianName: string | null,
  encounter?: Record<string, unknown> | null,
): (NoteIdentity & { consultantName?: string | null }) | null {
  const metadata = consultation.metadata;
  const raw =
    metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>).patientRegNo : undefined;
  const patientRegNo = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  const name = clinicianName?.trim() || null;
  const sent = encounter?.consultant_name;
  const consultantName = typeof sent === 'string' && sent.trim() ? sent.trim() : null;
  if (!patientRegNo && !name && !consultantName) return null;
  return {
    ...(patientRegNo ? { patientRegNo } : {}),
    ...(name ? { clinicianName: name } : {}),
    ...(consultantName ? { consultantName } : {}),
  };
}

/** The consultation's clinician: the profile's first and last name, else the username. Never throws. */
export async function clinicianNameOf(
  users: Pick<UserRepository, 'findById'> | undefined,
  doctorId: string | null | undefined,
): Promise<string | null> {
  if (!users || !doctorId) return null;
  try {
    const user = await users.findById(doctorId);
    if (!user) return null;
    const profile = user.UserProfile;
    const full = [profile?.firstName, profile?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ');
    return full || user.username?.trim() || null;
  } catch {
    // swallow-ok: the clinician's name is metadata for one note section; an unreadable user leaves it out
    return null;
  }
}
