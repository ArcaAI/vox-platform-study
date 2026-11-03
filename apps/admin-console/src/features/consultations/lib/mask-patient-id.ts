/**
 * Frame 40 masks the patient identifier ("pt_44s1x9… (masked)"): a short prefix, never the full id.
 * An oversight surface has no clinical need for it.
 */
export function maskPatientId(patientId: string): string {
  return patientId.length <= 7 ? patientId : `${patientId.slice(0, 7)}…`;
}
