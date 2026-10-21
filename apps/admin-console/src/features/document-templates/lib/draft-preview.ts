/**
 * TASK-1082 — the client-side preview of an UNPUBLISHED draft shape. There is no backend write (or call)
 * for a draft: the section outline and the placeholder example are derived here from the shape alone,
 * mirroring `buildDocumentTemplatePreview` on the server (`<string>`, `0`, `false`, the first enum value).
 * The compiled schema is produced by the publish compiler, so it exists only for published versions.
 */

import type { DocumentTemplatePreviewField, DocumentTemplatePreviewSection, DocumentTemplateShape } from '../api/types';

export interface DraftPreview {
  sections: DocumentTemplatePreviewSection[];
  example: Record<string, unknown>;
}

const MAX_DEPTH = 12;
const PLACEHOLDER = '<string>';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function branchesOf(schema: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : []).filter(isObject);
}

function schemaType(schema: Record<string, unknown>): string {
  const declared = schema.type;
  const types = (Array.isArray(declared) ? declared : declared === undefined ? [] : [declared]).filter((t): t is string => typeof t === 'string' && t !== 'null');
  if (types.length > 0) return types[0];
  for (const branch of branchesOf(schema)) {
    const type = schemaType(branch);
    if (type !== 'unknown') return type;
  }
  if (isObject(schema.properties)) return 'object';
  if (schema.items !== undefined) return 'array';
  return 'unknown';
}

function collect(schema: unknown, path: string, required: boolean, out: DocumentTemplatePreviewField[], depth: number): void {
  if (!isObject(schema) || depth > MAX_DEPTH) return;
  const type = schemaType(schema);
  const description = typeof schema.description === 'string' && schema.description.trim() ? schema.description.trim() : undefined;
  if (type === 'object' && isObject(schema.properties)) {
    const requiredKeys = Array.isArray(schema.required) ? schema.required : [];
    for (const [key, sub] of Object.entries(schema.properties)) collect(sub, `${path}.${key}`, requiredKeys.includes(key), out, depth + 1);
    return;
  }
  if (type === 'array' && isObject(schema.items) && schemaType(schema.items) === 'object' && isObject(schema.items.properties)) {
    collect(schema.items, `${path}[]`, required, out, depth + 1);
    return;
  }
  out.push({ path, type: type === 'array' && isObject(schema.items) ? `${schemaType(schema.items)}[]` : type, required, ...(description ? { description } : {}) });
}

function placeholder(schema: unknown, depth = 0): unknown {
  if (!isObject(schema) || depth > MAX_DEPTH) return PLACEHOLDER;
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
      if (isObject(schema.properties)) for (const [key, sub] of Object.entries(schema.properties)) out[key] = placeholder(sub, depth + 1);
      return out;
    }
    default: {
      const branch = branchesOf(schema)[0];
      return branch ? placeholder(branch, depth + 1) : PLACEHOLDER;
    }
  }
}

export function buildDraftPreview(shape: DocumentTemplateShape): DraftPreview {
  const sections: DocumentTemplatePreviewSection[] = [];
  const example: Record<string, unknown> = {};
  for (const section of Array.isArray(shape?.sections) ? shape.sections : []) {
    if (!section || typeof section.key !== 'string' || !section.key) continue;
    const required = section.required === true;
    const fields: DocumentTemplatePreviewField[] = [];
    if (section.form === 'STRUCTURED') {
      collect(section.fields ?? { type: 'object' }, section.key, true, fields, 0);
      example[section.key] = placeholder(section.fields ?? { type: 'object' });
    } else {
      fields.push({ path: section.key, type: 'string', required });
      example[section.key] = section.form === 'BULLETS' ? `- ${PLACEHOLDER}\n- ${PLACEHOLDER}` : PLACEHOLDER;
    }
    sections.push({ key: section.key, title: section.title || section.key, required, fields });
  }
  return { sections, example };
}
