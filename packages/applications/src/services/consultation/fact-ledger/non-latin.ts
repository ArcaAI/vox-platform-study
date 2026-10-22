/**
 * More than half of the text's letters are outside the Latin script. The one rule for "this statement is
 * not English" — shared by the encounter recap and the note's Recorded Facts block, so neither prints a
 * fact the other would leave out (TASK-1092 N-R19-1). Content words alone cannot tell: `metformin ഫിവ്
 * ഹൺഡ്രഡ് …` has one English word and thirty Malayalam letters.
 */
export function isMostlyNonLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return (letters.length - latin) / letters.length > 0.5;
}
