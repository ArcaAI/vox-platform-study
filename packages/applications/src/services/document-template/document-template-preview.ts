import { compileDocumentTemplate } from './document-template-compiler';
import type { DocumentTemplateShape } from './document-template-shape';

/**
 * TASK-1082 — the DRY-RUN projection of a document-template shape.
 *
 * Pure and deterministic: the same shape always yields the same outline, schema and example, and
 * nothing here writes, resolves a model or touches a repository (template STRUCTURE is frozen — a
 * preview may only look). The schema is the publish compiler's own output; the `example` is a
 * placeholder document built from the shape (`"<string>"`, `0`, `false`, the first enum value), so
 * an admin sees what a conforming document looks like without any model call.
 */

export interface PreviewField {
  /** Dotted path from the section key; `[]` marks an array element. */
  path: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface PreviewSection {
  key: string;
  title: string;
  required: boolean;
  fields: PreviewField[];
}

export interface DocumentTemplatePreviewContent {
  compiledSchema: Record<string, unknown>;
  sections: PreviewSection[];
  example: Record<string, unknown>;
}

const MAX_DEPTH = 12;
const PLACEHOLDER_STRING = '<string>';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first non-null declared type; falls back through `anyOf`/`oneOf`, then structure. */
function schemaType(schema: Record<string, unknown>): string {
  const declared = schema.type;
  const types = (Array.isArray(declared) ? declared : declared === undefined ? [] : [declared]).filter((t): t is string => typeof t === 'string' && t !== 'null');
  if (types.length > 0) return types[0];
  const branches = (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : []).filter(isObject);
  for (const branch of branches) {
    const type = schemaType(branch);
    if (type !== 'unknown') return type;
  }
  if (isObject(schema.properties)) return 'object';
  if (schema.items !== undefined) return 'array';
  return 'unknown';
}

function collectFields(schema: unknown, path: string, required: boolean, out: PreviewField[], depth: number): void {
  if (!isObject(schema) || depth > MAX_DEPTH) return;
  const type = schemaType(schema);
  const description = typeof schema.description === 'string' && schema.description.trim() ? schema.description.trim() : undefined;

  if (type === 'object' && isObject(schema.properties)) {
    const requiredKeys = Array.isArray(schema.required) ? schema.required : [];
    for (const [key, sub] of Object.entries(schema.properties)) {
      collectFields(sub, `${path}.${key}`, requiredKeys.includes(key), out, depth + 1);
    }
    return;
  }
  if (type === 'array' && isObject(schema.items) && schemaType(schema.items) === 'object' && isObject(schema.items.properties)) {
    collectFields(schema.items, `${path}[]`, required, out, depth + 1);
    return;
  }
  out.push({ path, type: type === 'array' && isObject(schema.items) ? `${schemaType(schema.items)}[]` : type, required, ...(description ? { description } : {}) });
}

function placeholder(schema: unknown, depth = 0): unknown {
  if (!isObject(schema) || depth > MAX_DEPTH) return PLACEHOLDER_STRING;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  switch (schemaType(schema)) {
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [placeholder(schema.items, depth + 1)];
    case 'object': {
      const out: Record<string, unknown> = {};
      if (isObject(schema.properties)) {
        for (const [key, sub] of Object.entries(schema.properties)) out[key] = placeholder(sub, depth + 1);
      }
      return out;
    }
    default: {
      const branch = (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : []).find(isObject);
      return branch ? placeholder(branch, depth + 1) : PLACEHOLDER_STRING;
    }
  }
}

export function buildDocumentTemplatePreview(shape: DocumentTemplateShape): DocumentTemplatePreviewContent {
  const sections: PreviewSection[] = [];
  const example: Record<string, unknown> = {};

  for (const section of shape.sections) {
    const required = section.required === true;
    const fields: PreviewField[] = [];
    if (section.form === 'STRUCTURED') {
      collectFields(section.fields ?? { type: 'object' }, section.key, true, fields, 0);
      example[section.key] = placeholder(section.fields ?? { type: 'object' });
    } else {
      fields.push({ path: section.key, type: 'string', required });
      example[section.key] = section.form === 'BULLETS' ? `- ${PLACEHOLDER_STRING}\n- ${PLACEHOLDER_STRING}` : PLACEHOLDER_STRING;
    }
    sections.push({ key: section.key, title: section.title, required, fields });
  }

  return {
    compiledSchema: compileDocumentTemplate(shape).responseFormat.json_schema,
    sections,
    example,
  };
}
