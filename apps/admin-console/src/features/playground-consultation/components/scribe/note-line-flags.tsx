'use client';

/**
 * TASK-1124 — critical-term flags on the case note.
 *
 * A flag says a value looks wrong; it does not prove it, and it changes nothing: the note text renders
 * as stored and a marker sits after the line it concerns. Each one reads in words with an icon beside
 * them, so no state rests on colour. Advisory: nothing here blocks signing.
 */

import { Fragment } from 'react';
import { IconAlertTriangle } from '@tabler/icons-react';
import type { NoteCriticalTermFlag, NoteFlaggedLine } from '../../api/note-critical-term-flags';

const FLAG_WORDS: Readonly<Record<string, string>> = {
  quantity_out_of_band: 'Number outside the expected range',
  fragmented_number: 'Number looks split',
  repeated_number: 'Number repeated',
  dose_missing_unit: 'Dose has no unit',
  script_run: 'Text in another script',
  laterality_conflict: 'Side differs from the cited transcript',
};

function FlagText({ flag }: { flag: NoteCriticalTermFlag }) {
  return (
    <span>
      <span className="font-medium">Check “{flag.text}”</span>: {FLAG_WORDS[flag.kind] ?? 'Value looks wrong'} ({flag.label})
    </span>
  );
}

function NoteLineFlags({ flags }: { flags: readonly NoteCriticalTermFlag[] }) {
  return (
    <span
      data-slot="note-line-flags"
      role="note"
      className="text-muted-foreground my-0.5 flex items-start gap-1.5 text-xs whitespace-normal select-none"
    >
      <IconAlertTriangle aria-hidden className="text-warning mt-0.5 size-3.5 shrink-0" />
      <span className="flex flex-col gap-0.5">
        {flags.map((flag, index) => (
          <FlagText key={`${flag.kind}-${flag.label}-${index}`} flag={flag} />
        ))}
      </span>
    </span>
  );
}

/**
 * `text` as it stands, with a marker after each flagged line. A line the unsaved text has changed
 * loses its marker: the flag was raised on the stored words.
 */
export function FlaggedNoteText({ text, lines }: { text: string; lines: readonly NoteFlaggedLine[] }) {
  const textLines = text.split('\n');
  const placed = new Map(
    lines.filter((flagged) => textLines[flagged.lineIndex] === flagged.line).map((flagged) => [flagged.lineIndex, flagged.flags]),
  );
  if (placed.size === 0) return text;
  return textLines.map((line, index) => {
    const flags = placed.get(index);
    const content = index < textLines.length - 1 ? `${line}\n` : line;
    return (
      <Fragment key={index}>
        <span>{content}</span>
        {flags ? <NoteLineFlags flags={flags} /> : null}
      </Fragment>
    );
  });
}

/** While editing nothing can sit beside a line of a text box, so each line is quoted with its flags. */
export function FlaggedNoteLineList({ lines }: { lines: readonly NoteFlaggedLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Note lines to check" className="bg-muted/40 flex max-h-40 flex-col gap-2 overflow-y-auto rounded-md border p-2 text-xs">
      {lines.map((flagged) => (
        <li key={flagged.lineIndex} className="flex flex-col gap-0.5">
          <span>{flagged.line}</span>
          <NoteLineFlags flags={flagged.flags} />
        </li>
      ))}
    </ul>
  );
}
