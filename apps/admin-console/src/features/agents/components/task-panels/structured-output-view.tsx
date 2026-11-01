'use client';

/**
 * TASK-1114 W2 — the text task's structured output. A settled output is parsed and, when the agent
 * authored an output schema, validated against it (the same `@arcaai/json-schema-subset` validator
 * the gateway uses), with every problem listed. While streaming, the partial text is shown as text:
 * half a JSON document is not an error, so it is never parsed.
 */
import { useId, useMemo } from 'react';
import { IconAlertTriangle, IconCircleCheck } from '@tabler/icons-react';
import { jsonSchemaValueProblems } from '@arcaai/json-schema-subset';
import type { StructuredOutputViewProps } from './types';

type Verdict = { kind: 'text'; text: string } | { kind: 'json'; value: unknown; problems: string[] | null } | { kind: 'not-json'; text: string };

function hasSchema(schema: unknown): schema is Record<string, unknown> {
  return typeof schema === 'object' && schema !== null && !Array.isArray(schema) && Object.keys(schema).length > 0;
}

function judge(output: unknown, outputSchema: unknown): Verdict {
  const schema = hasSchema(outputSchema) ? outputSchema : null;
  let value: unknown = output;
  if (typeof output === 'string') {
    try {
      value = JSON.parse(output) as unknown;
    } catch {
      return schema ? { kind: 'not-json', text: output } : { kind: 'text', text: output };
    }
    if (!schema && (typeof value !== 'object' || value === null)) return { kind: 'text', text: output };
  }
  return { kind: 'json', value, problems: schema ? jsonSchemaValueProblems(schema, value) : null };
}

const PRE = 'bg-muted max-h-96 overflow-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap';

export function StructuredOutputView({ output, outputSchema, streaming = false }: StructuredOutputViewProps) {
  const ids = useId();
  const verdict = useMemo(() => (streaming ? null : judge(output, outputSchema)), [output, outputSchema, streaming]);

  if (streaming || !verdict) {
    const text = typeof output === 'string' ? output : output == null ? '' : JSON.stringify(output, null, 2);
    return (
      <div className="flex flex-col gap-1.5" aria-busy="true">
        <pre tabIndex={0} aria-label="Partial output" className={PRE}>
          {text}
        </pre>
        {hasSchema(outputSchema) ? <p className="text-muted-foreground text-xs">Streaming — validated when the output settles.</p> : null}
      </div>
    );
  }

  if (verdict.kind === 'text') {
    return (
      <pre tabIndex={0} aria-label="Output" className={PRE}>
        {verdict.text}
      </pre>
    );
  }

  if (verdict.kind === 'not-json') {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-destructive flex items-center gap-1.5 text-sm font-medium">
          <IconAlertTriangle aria-hidden className="size-4" />
          The output is not valid JSON, so it cannot match the output schema.
        </p>
        <pre tabIndex={0} aria-label="Output" className={PRE}>
          {verdict.text}
        </pre>
      </div>
    );
  }

  const problems = verdict.problems;
  return (
    <div className="flex flex-col gap-1.5">
      {problems && problems.length === 0 ? (
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <IconCircleCheck aria-hidden className="size-4" />
          Matches the output schema
        </p>
      ) : null}
      {problems && problems.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p id={`${ids}-problems`} className="text-destructive flex items-center gap-1.5 text-sm font-medium">
            <IconAlertTriangle aria-hidden className="size-4" />
            Does not match the output schema ({problems.length} {problems.length === 1 ? 'problem' : 'problems'})
          </p>
          <ul aria-label="Schema problems" className="text-destructive list-disc pl-5 font-mono text-xs">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <pre tabIndex={0} aria-label="Output" className={PRE}>
        {JSON.stringify(verdict.value, null, 2)}
      </pre>
    </div>
  );
}
